// Resonance for macOS — a native shell around the same Resonance UI.
// The app runs Resonance's engine (server.py) in a private Python environment, shows the UI in a
// WKWebView, and adds what a browser tab can't: media keys + Control Center, real full screen,
// traffic lights inside the header, menus, file panels, and playback that keeps going with the
// window closed.
import AppKit
import WebKit
import MediaPlayer

let kPreferredPort = 8652
let kBG = NSColor(srgbRed: 0x16 / 255.0, green: 0x14 / 255.0, blue: 0x12 / 255.0, alpha: 1)

// MARK: - Engine (Python server) ------------------------------------------------------------------

final class Engine {
    let support: URL
    let dataDir: URL
    let logURL: URL
    let pidURL: URL
    var process: Process?
    var python: String?
    var certFile: String?
    var port = kPreferredPort
    var restarts = 0
    var quitting = false
    var onStatus: ((String) -> Void)?
    var onReady: ((URL) -> Void)?
    var onFail: ((String) -> Void)?

    init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        support = base.appendingPathComponent("Resonance", isDirectory: true)
        dataDir = support.appendingPathComponent("data", isDirectory: true)
        logURL = support.appendingPathComponent("engine.log")
        pidURL = support.appendingPathComponent("engine.pid")
        try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
    }

    var resources: URL { Bundle.main.resourceURL! }

    func baseEnv() -> [String: String] {
        var env = ProcessInfo.processInfo.environment
        let extra = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin",
                     support.appendingPathComponent("bin").path]
        env["PATH"] = (extra + [env["PATH"] ?? ""]).joined(separator: ":")
        env["LANG"] = env["LANG"] ?? "en_US.UTF-8"
        return env
    }

    func start() {
        DispatchQueue.global(qos: .userInitiated).async { self.bootstrap() }
    }

    /// Runs bootstrap.sh (creates the private Python env on first launch) and reads its status lines.
    private func bootstrap() {
        killStaleEngine()
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/bash")
        p.arguments = [resources.appendingPathComponent("bootstrap.sh").path, support.path]
        p.environment = baseEnv()
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        var buffer = Data()
        var errorLine: String?
        let lock = NSLock()
        pipe.fileHandleForReading.readabilityHandler = { h in
            let d = h.availableData
            if d.isEmpty { return }
            lock.lock(); defer { lock.unlock() }
            buffer.append(d)
            while let nl = buffer.firstIndex(of: 0x0A) {
                let line = String(data: buffer.subdata(in: buffer.startIndex..<nl), encoding: .utf8) ?? ""
                buffer.removeSubrange(buffer.startIndex...nl)
                if line.hasPrefix("STATUS: ") { self.onStatus?(String(line.dropFirst(8))) }
                else if line.hasPrefix("PYTHON: ") { self.python = String(line.dropFirst(8)) }
                else if line.hasPrefix("CERT: ") { let c = String(line.dropFirst(6)); if !c.isEmpty { self.certFile = c } }
                else if line.hasPrefix("ERROR: ") { errorLine = String(line.dropFirst(7)) }
            }
        }
        do { try p.run() } catch {
            onFail?("Couldn't run the setup script: \(error.localizedDescription)")
            return
        }
        p.waitUntilExit()
        pipe.fileHandleForReading.readabilityHandler = nil
        if p.terminationStatus != 0 || python == nil {
            onFail?(errorLine ?? "Setting up Python failed (exit \(p.terminationStatus)).")
            return
        }
        onStatus?("Starting…")
        launch()
    }

    private func killStaleEngine() {
        // an engine left behind by a crash would hold the port
        guard let s = try? String(contentsOf: pidURL, encoding: .utf8), let pid = Int32(s.trimmingCharacters(in: .whitespacesAndNewlines)) else { return }
        let ps = Process()
        ps.executableURL = URL(fileURLWithPath: "/bin/ps")
        ps.arguments = ["-p", String(pid), "-o", "command="]
        let out = Pipe(); ps.standardOutput = out
        try? ps.run(); ps.waitUntilExit()
        let cmd = String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        if cmd.contains("server.py") && cmd.contains("Resonance") {
            kill(pid, SIGTERM)
            usleep(400_000)
        }
        try? FileManager.default.removeItem(at: pidURL)
    }

    static func portFree(_ p: Int) -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        if fd < 0 { return false }
        defer { close(fd) }
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(UInt16(p).bigEndian)
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")
        let r = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
        }
        return r == 0
    }

    func launch() {
        guard let py = python else { return }
        // a stable port keeps the page's saved settings (they're stored per address)
        port = kPreferredPort
        while !Engine.portFree(port) && port < kPreferredPort + 20 { port += 1 }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: py)
        p.arguments = [resources.appendingPathComponent("server.py").path, "--port", String(port), "--no-browser"]
        var env = baseEnv()
        env["RESONANCE_DATA"] = dataDir.path
        env["PYTHONUNBUFFERED"] = "1"
        if let c = certFile { env["SSL_CERT_FILE"] = c; env["REQUESTS_CA_BUNDLE"] = c }
        p.environment = env
        p.currentDirectoryURL = support
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
        if let h = try? FileHandle(forWritingTo: logURL) { p.standardOutput = h; p.standardError = h }
        p.terminationHandler = { [weak self] _ in
            guard let self = self, !self.quitting else { return }
            if self.restarts < 3 {
                self.restarts += 1
                DispatchQueue.global().asyncAfter(deadline: .now() + 1) { self.launch() }
            } else {
                self.onFail?("The Resonance engine keeps stopping. The engine log has the details.")
            }
        }
        do { try p.run() } catch {
            onFail?("Couldn't start the engine: \(error.localizedDescription)")
            return
        }
        process = p
        try? String(p.processIdentifier).write(to: pidURL, atomically: true, encoding: .utf8)
        waitUntilReady()
    }

    private func waitUntilReady() {
        let root = URL(string: "http://127.0.0.1:\(port)/")!
        let probe = URL(string: "http://127.0.0.1:\(port)/api/yt")!
        var tries = 0
        func poll() {
            tries += 1
            var req = URLRequest(url: probe)
            req.timeoutInterval = 1
            URLSession.shared.dataTask(with: req) { _, resp, _ in
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    DispatchQueue.main.async { self.onReady?(root) }
                } else if tries < 200 && !self.quitting {
                    DispatchQueue.global().asyncAfter(deadline: .now() + 0.15) { poll() }
                } else if !self.quitting {
                    self.onFail?("The engine didn't start. The engine log has the details.")
                }
            }.resume()
        }
        poll()
    }

    func stop() {
        quitting = true
        guard let p = process, p.isRunning else { return }
        kill(p.processIdentifier, SIGINT)          // lets the engine save its caches
        let deadline = Date().addingTimeInterval(1.5)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning { p.terminate() }
        try? FileManager.default.removeItem(at: pidURL)
    }
}

// MARK: - Web view that can drag the window from the header -----------------------------------------

final class ResonanceWebView: WKWebView {
    /// Set by the page while the pointer is over an empty part of the header / cinema top bar.
    var inDragZone = false

    override func mouseDown(with event: NSEvent) {
        if inDragZone, let w = window {
            if event.clickCount == 2 {
                let action = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize"
                if action == "Minimize" { w.performMiniaturize(nil) } else if action != "None" { w.performZoom(nil) }
                return
            }
            w.performDrag(with: event)
            return
        }
        super.mouseDown(with: event)
    }

    override var mouseDownCanMoveWindow: Bool { false }
}

func arrowKey(_ k: Int) -> String { String(Character(UnicodeScalar(UInt32(k))!)) }

// MARK: - App ------------------------------------------------------------------------------------

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate,
                         WKScriptMessageHandler, WKDownloadDelegate {
    var window: NSWindow!
    var web: ResonanceWebView!
    let engine = Engine()
    var appURL: URL?
    var activity: NSObjectProtocol?
    var artworkURL: String?
    var artwork: MPMediaItemArtwork?
    var lastNP: [String: Any] = [:]
    var splashShown = false

    // MARK: launch

    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        buildWindow()
        setupRemoteCommands()
        showSplash()
        engine.onStatus = { [weak self] s in DispatchQueue.main.async { self?.splash("setStatus", s) } }
        engine.onFail = { [weak self] s in DispatchQueue.main.async { self?.splash("setError", s) } }
        engine.onReady = { [weak self] url in self?.loadApp(url) }
        engine.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { window.makeKeyAndOrderFront(nil) }
        return true
    }

    func applicationWillTerminate(_ note: Notification) {
        engine.stop()
    }

    func buildWindow() {
        let frame = NSRect(x: 0, y: 0, width: 1440, height: 900)
        window = NSWindow(contentRect: frame,
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.title = "Resonance"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        window.backgroundColor = kBG
        window.minSize = NSSize(width: 960, height: 620)
        window.isReleasedWhenClosed = false
        window.collectionBehavior = [.fullScreenPrimary]
        window.tabbingMode = .disallowed
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("ResonanceMain")

        let cfg = WKWebViewConfiguration()
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.suppressesIncrementalRendering = false
        let ucc = WKUserContentController()
        ucc.add(self, name: "native")
        ucc.addUserScript(WKUserScript(source: bridgeJS(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        cfg.userContentController = ucc
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")

        web = ResonanceWebView(frame: frame, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.allowsBackForwardNavigationGestures = false
        web.allowsMagnification = false
        if #available(macOS 13.3, *) { web.isInspectable = true }
        web.autoresizingMask = [.width, .height]
        window.contentView = web
        window.makeKeyAndOrderFront(nil)
        positionTrafficLights()
    }

    // MARK: traffic lights, centered in the 60 px header

    func positionTrafficLights() {
        guard !window.styleMask.contains(.fullScreen),
              let close = window.standardWindowButton(.closeButton),
              let mini = window.standardWindowButton(.miniaturizeButton),
              let zoom = window.standardWindowButton(.zoomButton),
              let bar = close.superview?.superview else { return }
        let header: CGFloat = 60
        var f = bar.frame
        f.size.height = header
        f.origin.y = window.frame.height - header
        bar.frame = f
        var x: CGFloat = 22
        for b in [close, mini, zoom] {
            b.setFrameOrigin(NSPoint(x: x, y: (header - b.frame.height) / 2))
            x += b.frame.width + 8
        }
    }

    func windowDidResize(_ n: Notification) { positionTrafficLights() }
    func windowDidBecomeKey(_ n: Notification) { positionTrafficLights() }
    func windowDidEnterFullScreen(_ n: Notification) { js("document.documentElement.classList.add('native-fs')") }
    func windowDidExitFullScreen(_ n: Notification) {
        js("document.documentElement.classList.remove('native-fs')")
        positionTrafficLights()
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // closing the window keeps the music playing; the Dock icon brings it back
        window.orderOut(nil)
        return false
    }

    func setChromeHidden(_ hidden: Bool) {
        NSAnimationContext.runAnimationGroup { ctx in
            ctx.duration = 0.35
            for t in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                window.standardWindowButton(t)?.animator().alphaValue = hidden ? 0 : 1
            }
        }
    }

    // MARK: splash → app

    func showSplash() {
        let url = engine.resources.appendingPathComponent("splash.html")
        web.loadFileURL(url, allowingReadAccessTo: engine.resources)
        splashShown = true
    }

    func splash(_ fn: String, _ s: String) {
        guard splashShown else { return }
        let arg = (try? String(data: JSONSerialization.data(withJSONObject: [s]), encoding: .utf8)) ?? "[\"\"]"
        web.evaluateJavaScript("window.\(fn) && window.\(fn)(...\(arg))", completionHandler: nil)
    }

    func loadApp(_ url: URL) {
        let first = appURL == nil
        appURL = url
        if first || web.url?.host != "127.0.0.1" {
            splash("fadeOut", "")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                self.splashShown = false
                self.web.load(URLRequest(url: url))
            }
        } else {
            web.load(URLRequest(url: url))     // the engine restarted
        }
    }

    // MARK: JS bridge

    func js(_ code: String) {
        web.evaluateJavaScript("try{void(\(code))}catch(e){}", completionHandler: nil)
    }

    func bridgeJS() -> String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        return """
        (() => {
          window.RESONANCE_NATIVE = { platform: "mac", version: "\(version)" };
          const mark = () => document.documentElement && document.documentElement.classList.add("native-mac");
          mark(); document.addEventListener("DOMContentLoaded", mark);
          const post = m => { try { webkit.messageHandlers.native.postMessage(m); } catch (e) {} };
          // real macOS full screen instead of element full screen
          Element.prototype.requestFullscreen = function () { post({ type: "fullscreen" }); return Promise.resolve(); };
          Document.prototype.exitFullscreen = function () { post({ type: "exitFullscreen" }); return Promise.resolve(); };
          if (location.protocol === "file:") return;
          // window dragging from empty header space
          const SOLID = "button,a,input,textarea,select,label,canvas,[data-magnet],[role=slider],[contenteditable],.mpill,.sel-row,.vwhy,.vmodes,#motion,.motion";
          let zone = false;
          addEventListener("mousemove", e => {
            const bar = e.target.closest && e.target.closest("header, .vtop");
            const z = !!bar && !e.target.closest(SOLID);
            if (z !== zone) { zone = z; post({ type: "dragzone", on: z }); }
          }, { passive: true, capture: true });
          addEventListener("mouseleave", () => { if (zone) { zone = false; post({ type: "dragzone", on: false }); } });
          // now playing, theme color, cinema chrome
          let lastNP = "", lastBG = "", lastChrome = null;
          const abs = u => u ? new URL(u, location.href).href : "";
          setInterval(() => {
            try {
              if (typeof S !== "undefined" && typeof E !== "undefined") {
                const t = S.cur;
                const np = t ? { type: "np", title: t.title || "", artist: t.artist || "", album: t.album || "",
                  dur: E.dur || t.duration || 0, pos: E.pos ? E.pos() : 0, playing: !!S.playing,
                  art: abs(typeof img === "function" ? img(t.coverXL || t.cover) : "") } : { type: "np", none: true };
                const k = JSON.stringify({ ...np, pos: Math.round(np.pos || 0) });
                if (k !== lastNP) { lastNP = k; post(np); }
              }
              const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
              if (bg && bg !== lastBG) { lastBG = bg; post({ type: "theme", bg }); }
              const b = document.body.classList;
              const hide = b.contains("v-idle") && (b.contains("vm-cinema") || b.contains("vm-performance"));
              if (hide !== lastChrome) { lastChrome = hide; post({ type: "chrome", hidden: hide }); }
            } catch (e) {}
          }, 500);
        })();
        """
    }

    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let d = message.body as? [String: Any], let type = d["type"] as? String else { return }
        switch type {
        case "dragzone": web.inDragZone = (d["on"] as? Bool) ?? false
        case "fullscreen": window.toggleFullScreen(nil)
        case "exitFullscreen": if window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }   // only if it is: leaving Cinema mustn't *enter* full screen
        case "chrome": setChromeHidden((d["hidden"] as? Bool) ?? false)
        case "theme": if let s = d["bg"] as? String, let c = parseColor(s) { window.backgroundColor = c }
        case "np": updateNowPlaying(d)
        case "openLog": NSWorkspace.shared.open(engine.logURL)
        case "retry": engine.restarts = 0; showSplash(); engine.start()
        default: break
        }
    }

    func parseColor(_ s: String) -> NSColor? {
        var r = 0.0, g = 0.0, b = 0.0
        if s.hasPrefix("#"), s.count >= 7 {
            let hex = String(s.dropFirst().prefix(6))
            guard let v = UInt32(hex, radix: 16) else { return nil }
            r = Double((v >> 16) & 0xFF); g = Double((v >> 8) & 0xFF); b = Double(v & 0xFF)
        } else if s.hasPrefix("rgb") {
            let nums = s.components(separatedBy: CharacterSet(charactersIn: "0123456789.").inverted).compactMap { Double($0) }
            guard nums.count >= 3 else { return nil }
            r = nums[0]; g = nums[1]; b = nums[2]
        } else { return nil }
        return NSColor(srgbRed: r / 255, green: g / 255, blue: b / 255, alpha: 1)
    }

    // MARK: Now Playing + media keys

    func setupRemoteCommands() {
        let cc = MPRemoteCommandCenter.shared()
        cc.togglePlayPauseCommand.addTarget { [weak self] _ in self?.js("togglePlay()"); return .success }
        cc.playCommand.addTarget { [weak self] _ in self?.js("S.playing||togglePlay()"); return .success }
        cc.pauseCommand.addTarget { [weak self] _ in self?.js("S.playing&&togglePlay()"); return .success }
        cc.nextTrackCommand.addTarget { [weak self] _ in self?.js("next()"); return .success }
        cc.previousTrackCommand.addTarget { [weak self] _ in self?.js("prev()"); return .success }
        cc.changePlaybackPositionCommand.addTarget { [weak self] e in
            if let e = e as? MPChangePlaybackPositionCommandEvent { self?.js("E.seek(\(e.positionTime))") }
            return .success
        }
    }

    func updateNowPlaying(_ d: [String: Any]) {
        let center = MPNowPlayingInfoCenter.default()
        if d["none"] as? Bool == true {
            center.nowPlayingInfo = nil
            center.playbackState = .stopped
            setPlayingActivity(false)
            return
        }
        let playing = (d["playing"] as? Bool) ?? false
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: d["title"] as? String ?? "",
            MPMediaItemPropertyArtist: d["artist"] as? String ?? "",
            MPMediaItemPropertyAlbumTitle: d["album"] as? String ?? "",
            MPMediaItemPropertyPlaybackDuration: d["dur"] as? Double ?? 0,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: d["pos"] as? Double ?? 0,
            MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
        ]
        let art = d["art"] as? String ?? ""
        if art != artworkURL {
            artworkURL = art
            artwork = nil
            if let u = URL(string: art), !art.isEmpty {
                URLSession.shared.dataTask(with: u) { [weak self] data, _, _ in
                    guard let self = self, let data = data, let image = NSImage(data: data) else { return }
                    DispatchQueue.main.async {
                        guard self.artworkURL == art else { return }
                        self.artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
                        var i = center.nowPlayingInfo ?? [:]
                        i[MPMediaItemPropertyArtwork] = self.artwork
                        center.nowPlayingInfo = i
                    }
                }.resume()
            }
        }
        if let a = artwork { info[MPMediaItemPropertyArtwork] = a }
        center.nowPlayingInfo = info
        center.playbackState = playing ? .playing : .paused
        setPlayingActivity(playing)
    }

    func setPlayingActivity(_ on: Bool) {
        // keeps App Nap from throttling the page while music plays in the background
        if on && activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep], reason: "Playing music")
        } else if !on, let a = activity {
            ProcessInfo.processInfo.endActivity(a)
            activity = nil
        }
    }

    // MARK: navigation, links, file panels, downloads

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { decisionHandler(.download); return }
        guard let url = action.request.url else { decisionHandler(.allow); return }
        let local = url.isFileURL || url.host == "127.0.0.1" || url.scheme == "about" || url.scheme == "blob" || url.scheme == "data"
        if !local {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.beginSheetModal(for: window) { r in
            guard r == .OK, let u = panel.url else { completionHandler(nil); return }
            try? FileManager.default.removeItem(at: u)
            completionHandler(u)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { NSWorkspace.shared.open(url) }   // target=_blank → default browser
        return nil
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.beginSheetModal(for: window) { r in completionHandler(r == .OK ? panel.urls : nil) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = NSAlert(); a.messageText = message
        a.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = message
        a.addButton(withTitle: "OK"); a.addButton(withTitle: "Cancel")
        a.beginSheetModal(for: window) { r in completionHandler(r == .alertFirstButtonReturn) }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let u = appURL { webView.load(URLRequest(url: u)) }
    }

    // MARK: menus

    func item(_ title: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command], _ action: Selector?) -> NSMenuItem {
        let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
        i.keyEquivalentModifierMask = mods
        return i
    }

    func buildMenu() {
        let main = NSMenu()
        func top(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let m = NSMenu(title: title)
            items.forEach { m.addItem($0) }
            let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            holder.submenu = m
            main.addItem(holder)
            return m
        }
        let appMenu = top("Resonance", [
            item("About Resonance", "", [], #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("Settings…", ",", [.command], #selector(openSettings)),
            .separator(),
            item("Hide Resonance", "h", [.command], #selector(NSApplication.hide(_:))),
            item("Hide Others", "h", [.command, .option], #selector(NSApplication.hideOtherApplications(_:))),
            item("Show All", "", [], #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("Quit Resonance", "q", [.command], #selector(NSApplication.terminate(_:))),
        ])
        _ = appMenu
        _ = top("Edit", [
            item("Undo", "z", [.command], Selector(("undo:"))),
            item("Redo", "z", [.command, .shift], Selector(("redo:"))),
            .separator(),
            item("Cut", "x", [.command], #selector(NSText.cut(_:))),
            item("Copy", "c", [.command], #selector(NSText.copy(_:))),
            item("Paste", "v", [.command], #selector(NSText.paste(_:))),
            item("Select All", "a", [.command], #selector(NSText.selectAll(_:))),
            .separator(),
            item("Search", "f", [.command], #selector(focusSearch)),
        ])
        _ = top("Playback", [
            item("Play / Pause", "", [], #selector(playPause)),
            item("Next", arrowKey(NSRightArrowFunctionKey), [.command], #selector(nextTrack)),
            item("Previous", arrowKey(NSLeftArrowFunctionKey), [.command], #selector(prevTrack)),
            .separator(),
            item("Volume Up", arrowKey(NSUpArrowFunctionKey), [.command], #selector(volUp)),
            item("Volume Down", arrowKey(NSDownArrowFunctionKey), [.command], #selector(volDown)),
            .separator(),
            item("Up Next", "u", [.command, .option], #selector(upNext)),
        ])
        _ = top("Library", [
            item("Open Library", "l", [.command], #selector(openLibrary)),
            item("Import from Spotify…", "i", [.command, .shift], #selector(importSpotify)),
            .separator(),
            item("Playlists Drawer", "b", [.command, .option], #selector(playlistsDrawer)),
        ])
        let modes = ["Artwork", "Inspector", "Ambient", "Cinema", "Performance"]
        var videoItems: [NSMenuItem] = modes.enumerated().map { (i, m) -> NSMenuItem in
            let it = item(m, String(i + 1), [.command], #selector(setVideoMode(_:)))
            it.tag = i
            return it
        }
        videoItems.append(.separator())
        videoItems.append(item("Music Video Options…", "m", [.command, .option], #selector(videoMenu)))
        _ = top("Video", videoItems)
        _ = top("View", [
            item("Enter Full Screen", "f", [.command, .control], #selector(NSWindow.toggleFullScreen(_:))),
            .separator(),
            item("Zoom In", "+", [.command], #selector(zoomIn)),
            item("Zoom Out", "-", [.command], #selector(zoomOut)),
            item("Actual Size", "0", [.command], #selector(zoomReset)),
            .separator(),
            item("Reload", "r", [.command], #selector(reloadPage)),
        ])
        let win = top("Window", [
            item("Minimize", "m", [.command], #selector(NSWindow.performMiniaturize(_:))),
            item("Zoom", "", [], #selector(NSWindow.performZoom(_:))),
            .separator(),
            item("Resonance", "1", [.command, .option], #selector(showMain)),
        ])
        NSApp.windowsMenu = win
        _ = top("Help", [
            item("Resonance Help", "?", [.command], #selector(showHelp)),
            .separator(),
            item("Open Data Folder", "", [], #selector(openData)),
            item("Open Engine Log", "", [], #selector(openLog)),
        ])
        NSApp.mainMenu = main
    }

    @objc func openSettings() { js("syncSwitches();refreshYt();openModal('settings')") }
    @objc func focusSearch() { js("document.querySelector('#prompt').focus()") }
    @objc func playPause() { js("togglePlay()") }
    // ⌘← / ⌘→ still move the caret while typing in the search box
    @objc func nextTrack() { js("(()=>{const a=document.activeElement;if(a&&/INPUT|TEXTAREA/.test(a.tagName)){const p=a.value.length;a.setSelectionRange(p,p);return}next()})()") }
    @objc func prevTrack() { js("(()=>{const a=document.activeElement;if(a&&/INPUT|TEXTAREA/.test(a.tagName)){a.setSelectionRange(0,0);return}prev()})()") }
    @objc func volUp() { js("(()=>{const v=document.querySelector('#vol');v.value=Math.min(1,+v.value+0.06);v.dispatchEvent(new Event('input'))})()") }
    @objc func volDown() { js("(()=>{const v=document.querySelector('#vol');v.value=Math.max(0,+v.value-0.06);v.dispatchEvent(new Event('input'))})()") }
    @objc func upNext() { js("document.querySelector('#bQueue').click()") }
    @objc func setVideoMode(_ sender: NSMenuItem) {
        let m = ["artwork", "inspector", "ambient", "cinema", "performance"][max(0, min(4, sender.tag))]
        js("VID.setMode('\(m)')")
    }
    @objc func videoMenu() { js("VID.toggleMenu(true)") }
    @objc func openLibrary() { js("LIB.open()") }
    @objc func importSpotify() { js("LIB.isOpen()||LIB.open();LIB.openImport()") }
    @objc func playlistsDrawer() { js("toggleLib()") }
    @objc func zoomIn() { web.pageZoom = min(2, web.pageZoom + 0.1) }
    @objc func zoomOut() { web.pageZoom = max(0.6, web.pageZoom - 0.1) }
    @objc func zoomReset() { web.pageZoom = 1 }
    @objc func reloadPage() { if let u = appURL { web.load(URLRequest(url: u)) } }
    @objc func showMain() { window.makeKeyAndOrderFront(nil) }
    @objc func showHelp() { js("openModal('help')") }
    @objc func openData() { NSWorkspace.shared.open(engine.dataDir) }
    @objc func openLog() { NSWorkspace.shared.open(engine.logURL) }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
app.run()
