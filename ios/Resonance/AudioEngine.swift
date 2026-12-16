import AVFoundation
import Accelerate
import UIKit

/// Native playback for the page's engine `E` (see web/native.js).
///
/// Why native: inside WKWebView, Web Audio is suspended when the app goes to the background,
/// so music would stop the moment the screen locks. AVAudioEngine keeps playing, appears on the
/// Lock Screen / Control Center, and handles calls, Siri and unplugged headphones properly.
///
/// The page still makes every decision (what plays next, preview→full alignment, crossfades);
/// this class just executes them on the engine's sample clock. The one exception is the
/// autopilot: if a song ends while the page is asleep (screen locked), it plays the next song
/// from the plan the page keeps sending, and catches the page up when it wakes.
final class AudioEngine: NSObject {
    static let shared = AudioEngine()

    var port = 8661
    var emit: (String, [String: Any]) -> Void = { _, _ in }
    var spectrumEnabled = true

    private let engine = AVAudioEngine()
    private var current: Layer?
    private var fading: [Layer] = []
    private var fileCache: [String: URL] = [:]          // page URL → local file
    private var cacheOrder: [String] = []
    private var stateTimer: Timer?
    private var fadeTimer: DispatchSourceTimer?
    private var wasPlayingBeforeInterruption = false
    private var masterVolume: Float = 1

    // autopilot
    private var plan: [PlanItem] = []
    private var lastPageMessage = Date()
    private var pendingAutopilot: DispatchWorkItem?
    private var autopilotTask: Task<Void, Never>?
    private var autoPlayed: [String] = []
    private var autoNow: (item: PlanItem, id: Int, url: String, kind: String, rev: String)?
    private var nextAutoId = 1_000_000
    private var needsResync = false
    private var lastMeta: [String: Any] = [:]               // the song the page last said was playing

    final class Layer {
        let id: Int, url: String, kind: String, file: AVAudioFile
        let node = AVAudioPlayerNode()
        var base: Float
        var startOffset: Double = 0
        var pausedAt: Double = 0
        var playing = false
        var gen = 0
        var duration: Double { Double(file.length) / file.processingFormat.sampleRate }
        init(id: Int, url: String, kind: String, file: AVAudioFile, gain: Float) {
            self.id = id; self.url = url; self.kind = kind; self.file = file; self.base = gain
        }
    }

    struct PlanItem {
        let key, title, titleShort, artist, album, art, preview: String
        let duration: Double
        let raw: [String: Any]
        init(_ d: [String: Any]) {
            raw = d
            key = d["key"] as? String ?? ""; title = d["title"] as? String ?? ""
            titleShort = d["titleShort"] as? String ?? title; artist = d["artist"] as? String ?? ""
            album = d["album"] as? String ?? ""; art = d["art"] as? String ?? ""
            preview = d["preview"] as? String ?? ""; duration = (d["duration"] as? NSNumber)?.doubleValue ?? 0
        }
    }

    private override init() {
        super.init()
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        nc.addObserver(self, selector: #selector(routeChanged(_:)), name: AVAudioSession.routeChangeNotification, object: nil)
        nc.addObserver(self, selector: #selector(configChanged(_:)), name: .AVAudioEngineConfigurationChange, object: engine)
        nc.addObserver(self, selector: #selector(mediaReset(_:)), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
    }

    var base: String { "http://127.0.0.1:\(port)" }

    // MARK: - session / engine

    private func ensureRunning() {
        let s = AVAudioSession.sharedInstance()
        do {
            try s.setCategory(.playback, mode: .default, policy: .longFormAudio)
            try s.setActive(true)
        } catch { NSLog("[Resonance] audio session: \(error)") }
        if !engine.isRunning {
            _ = engine.mainMixerNode
            installTap()
            engine.prepare()
            do { try engine.start() } catch { NSLog("[Resonance] engine start: \(error)") }
        }
        if stateTimer == nil {
            stateTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.reportState() }
        }
    }

    private var latency: Double {
        let s = AVAudioSession.sharedInstance()
        return s.outputLatency + s.ioBufferDuration
    }

    // MARK: - files

    /// Download a page URL (served by the in-app Python server) to a local file AVAudioFile can open.
    func localFile(for pageURL: String) async throws -> URL {
        if let u = fileCache[pageURL], FileManager.default.fileExists(atPath: u.path) { return u }
        guard let url = URL(string: pageURL) else { throw URLError(.badURL) }
        let (tmp, resp) = try await URLSession.shared.download(from: url)
        if let h = resp as? HTTPURLResponse, h.statusCode != 200 { throw URLError(.badServerResponse) }
        let mime = (resp.mimeType ?? "").lowercased()
        let ext = mime.contains("mpeg") || mime.contains("mp3") ? "mp3"
            : mime.contains("webm") ? "webm" : mime.contains("ogg") ? "ogg" : mime.contains("wav") ? "wav" : "m4a"
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("np", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dest = dir.appendingPathComponent(UUID().uuidString + "." + ext)
        try FileManager.default.moveItem(at: tmp, to: dest)
        fileCache[pageURL] = dest
        cacheOrder.append(pageURL)
        while cacheOrder.count > 10 {                       // keep the last few songs around for instant replays
            let old = cacheOrder.removeFirst()
            if old == current?.url { cacheOrder.append(old); continue }
            if let u = fileCache.removeValue(forKey: old) { try? FileManager.default.removeItem(at: u) }
        }
        return dest
    }

    /// Page asks "can you play this, and how long is it?" before loading it.
    func probe(_ pageURL: String) async -> [String: Any] {
        do {
            let local = try await localFile(for: pageURL)
            let f = try AVAudioFile(forReading: local)
            return ["dur": Double(f.length) / f.processingFormat.sampleRate]
        } catch {
            return ["error": "can't open audio: \(error.localizedDescription)"]
        }
    }

    private func makeLayer(id: Int, url: String, kind: String, gain: Float) -> Layer? {
        guard let local = fileCache[url], let f = try? AVAudioFile(forReading: local) else { return nil }
        let L = Layer(id: id, url: url, kind: kind, file: f, gain: gain)
        engine.attach(L.node)
        engine.connect(L.node, to: engine.mainMixerNode, format: f.processingFormat)
        L.node.volume = gain
        return L
    }

    private func dispose(_ L: Layer) {
        L.gen += 1
        L.node.stop()
        L.playing = false
        if L.node.engine != nil { engine.detach(L.node) }
    }

    // MARK: - transport

    private func start(_ L: Layer, at offset: Double, when: AVAudioTime? = nil) {
        L.gen += 1
        L.node.stop()
        let sr = L.file.processingFormat.sampleRate
        let startFrame = AVAudioFramePosition(max(0, offset) * sr)
        guard startFrame < L.file.length - 64 else { L.playing = false; ended(L, gen: L.gen); return }
        L.startOffset = Double(startFrame) / sr
        let g = L.gen
        L.node.scheduleSegment(L.file, startingFrame: startFrame, frameCount: AVAudioFrameCount(L.file.length - startFrame),
                               at: nil, completionCallbackType: .dataPlayedBack) { [weak self, weak L] _ in
            DispatchQueue.main.async { if let self = self, let L = L { self.ended(L, gen: g) } }
        }
        ensureRunning()
        L.node.play(at: when)
        L.playing = true
    }

    private func rawPosition(_ L: Layer) -> Double {
        guard L.playing else { return L.pausedAt }
        guard let nt = L.node.lastRenderTime, let pt = L.node.playerTime(forNodeTime: nt) else { return L.startOffset }
        return min(max(0, L.startOffset + Double(pt.sampleTime) / pt.sampleRate), L.duration)
    }

    /// What you hear right now (the output path adds latency, Bluetooth a lot of it).
    private func heardPosition(_ L: Layer) -> Double { L.playing ? max(0, rawPosition(L) - latency) : L.pausedAt }

    private func ended(_ L: Layer, gen: Int) {
        guard L.gen == gen, L === current, L.playing else { return }
        L.playing = false
        L.pausedAt = L.duration
        emit("ended", ["id": L.id])
        NowPlaying.shared.update(elapsed: L.duration, rate: 0, duration: L.duration)
        armAutopilot()
    }

    func load(id: Int, url: String, off: Double, autoplay: Bool, gain: Float, kind: String) {
        cancelAutopilot()
        stopFades()
        if let old = current { dispose(old) }
        current = nil
        guard let L = makeLayer(id: id, url: url, kind: kind, gain: gain) else {
            // not probed yet (shouldn't happen): fetch, then load
            Task { @MainActor in
                if (try? await self.localFile(for: url)) != nil { self.load(id: id, url: url, off: off, autoplay: autoplay, gain: gain, kind: kind) }
            }
            return
        }
        current = L
        L.pausedAt = off
        if autoplay { start(L, at: off) }
        NowPlaying.shared.update(elapsed: off, rate: autoplay ? 1 : 0, duration: L.duration)
    }

    /// Start `url` at `pos`, `delay` seconds from now on the engine clock, crossfading out the old one.
    func handoff(id: Int, url: String, pos: Double, delay: Double, fade: Double, linear: Bool, gain: Float, kind: String) {
        guard let old = current, old.playing else { load(id: id, url: url, off: pos, autoplay: true, gain: gain, kind: kind); return }
        guard let L = makeLayer(id: id, url: url, kind: kind, gain: gain) else { load(id: id, url: url, off: pos, autoplay: true, gain: gain, kind: kind); return }
        stopFades()
        L.node.volume = 0
        let when = AVAudioTime(hostTime: mach_absolute_time() + AVAudioTime.hostTime(forSeconds: delay))
        start(L, at: pos, when: when)
        current = L
        fading.append(old)
        let t0 = Date().addingTimeInterval(delay), oldBase = old.base
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now(), repeating: .milliseconds(5))
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            let x = Float(min(1, max(0, Date().timeIntervalSince(t0) / max(0.01, fade))))
            let fin = linear ? x : sin(x * .pi / 2), fout = linear ? 1 - x : cos(x * .pi / 2)
            L.node.volume = gain * fin
            old.node.volume = oldBase * fout
            if x >= 1 { self.stopFades() }
        }
        fadeTimer = timer
        timer.resume()
        NowPlaying.shared.update(elapsed: pos, rate: 1, duration: L.duration)
    }

    private func stopFades() {
        fadeTimer?.cancel(); fadeTimer = nil
        if let c = current { c.node.volume = c.base }
        fading.forEach { dispose($0) }
        fading.removeAll()
    }

    func play(id: Int, at: Double) {
        guard let L = current, L.id == id else { return }
        start(L, at: at)
        NowPlaying.shared.update(elapsed: at, rate: 1, duration: L.duration)
    }

    func pause(id: Int) {
        guard let L = current, L.id == id, L.playing else { return }
        L.pausedAt = rawPosition(L)
        L.gen += 1; L.node.stop(); L.playing = false
        stopFades()
        NowPlaying.shared.update(elapsed: L.pausedAt, rate: 0, duration: L.duration)
    }

    func seek(id: Int, t: Double) {
        guard let L = current, L.id == id else { return }
        if L.playing { stopFades(); start(L, at: t) } else { L.pausedAt = t }
        NowPlaying.shared.update(elapsed: t, rate: L.playing ? 1 : 0, duration: L.duration)
    }

    func stop() {
        cancelAutopilot(); stopFades()
        if let L = current { dispose(L) }
        current = nil
        NowPlaying.shared.clear()
    }

    func setVolume(_ v: Float) { masterVolume = v; engine.mainMixerNode.outputVolume = v }

    // MARK: - remote / system control (Lock Screen, Control Center, AirPods, CarPlay)

    func remotePlay() {
        guard let L = current, !L.playing else { return }
        let at = L.pausedAt >= L.duration - 0.05 ? 0 : L.pausedAt
        start(L, at: at)
        emit("state", ["id": L.id, "t": at, "playing": true, "why": "remote"])
        NowPlaying.shared.update(elapsed: at, rate: 1, duration: L.duration)
    }
    func remotePause(why: String = "remote") {
        guard let L = current, L.playing else { return }
        pause(id: L.id)
        emit("state", ["id": L.id, "t": L.pausedAt, "playing": false, "why": why])
    }
    func remoteToggle() { if current?.playing == true { remotePause() } else { remotePlay() } }
    func remoteSeek(_ t: Double) {
        guard let L = current else { return }
        seek(id: L.id, t: t)
        emit("state", ["id": L.id, "t": t, "playing": L.playing, "why": "seek"])
    }
    func remoteNext() {
        emit("cmd", ["c": "next"])
        armAutopilot(skipCurrent: true)
    }
    func remotePrevious() {
        if UIApplication.shared.applicationState == .active { emit("cmd", ["c": "prev"]); return }
        remoteSeek(0)                                         // page asleep: "previous" restarts the song
    }

    // MARK: - state + spectrum to the page

    private func reportState() {
        guard let L = current, L.playing else { return }
        let t = heardPosition(L)
        emit("state", ["id": L.id, "t": t, "playing": true])
        NowPlaying.shared.tick(elapsed: t)
    }

    private let fftN = 2048
    private lazy var fftSetup = vDSP_create_fftsetup(11, FFTRadix(kFFTRadix2))
    private lazy var window: [Float] = {
        var w = [Float](repeating: 0, count: 2048)
        vDSP_blkman_window(&w, vDSP_Length(2048), 0)          // Web Audio's AnalyserNode uses Blackman too
        return w
    }()
    private var smooth = [Float](repeating: 0, count: 1024)
    private var lastSpec = Date.distantPast

    private func installTap() {
        let mixer = engine.mainMixerNode
        mixer.removeTap(onBus: 0)
        mixer.installTap(onBus: 0, bufferSize: 2048, format: nil) { [weak self] buf, _ in self?.analyse(buf) }
    }

    /// Mirror of AnalyserNode.getByteFrequencyData/getByteTimeDomainData (fftSize 2048,
    /// smoothing 0.8, −100…−30 dB), so the visualizers look the same as on the desktop.
    private func analyse(_ buf: AVAudioPCMBuffer) {
        guard spectrumEnabled, let ch = buf.floatChannelData?[0], let setup = fftSetup else { return }
        let n = Int(buf.frameLength)
        guard n > 0 else { return }
        var input = [Float](repeating: 0, count: fftN)
        let take = min(n, fftN)
        for i in 0..<take { input[fftN - take + i] = ch[n - take + i] }
        var wave = [UInt8](repeating: 128, count: 256)
        for i in 0..<256 { let s = input[min(fftN - 1, i * 8)]; wave[i] = UInt8(max(0, min(255, 128 + s * 127))) }
        var windowed = [Float](repeating: 0, count: fftN)
        vDSP_vmul(input, 1, window, 1, &windowed, 1, vDSP_Length(fftN))
        var real = [Float](repeating: 0, count: fftN / 2), imag = [Float](repeating: 0, count: fftN / 2)
        var mags = [Float](repeating: 0, count: fftN / 2)
        real.withUnsafeMutableBufferPointer { rp in
            imag.withUnsafeMutableBufferPointer { ip in
                var split = DSPSplitComplex(realp: rp.baseAddress!, imagp: ip.baseAddress!)
                windowed.withUnsafeBufferPointer { inp in
                    inp.baseAddress!.withMemoryRebound(to: DSPComplex.self, capacity: fftN / 2) { cp in
                        vDSP_ctoz(cp, 2, &split, 1, vDSP_Length(fftN / 2))
                    }
                }
                vDSP_fft_zrip(setup, &split, 1, 11, FFTDirection(FFT_FORWARD))
                vDSP_zvabs(&split, 1, &mags, 1, vDSP_Length(fftN / 2))
            }
        }
        var bytes = [UInt8](repeating: 0, count: 512)
        for k in 0..<(fftN / 2) {
            let m = mags[k] / Float(fftN)                     // zrip's ×2 roughly cancels the window's loss
            smooth[k] = 0.8 * smooth[k] + 0.2 * m
            if k < 512 {
                let db = 20 * log10(max(1e-12, smooth[k]))
                bytes[k] = UInt8(max(0, min(255, (db + 100) / 70 * 255)))
            }
        }
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.current?.playing == true else { return }
            let now = Date()
            if now.timeIntervalSince(self.lastSpec) < 1.0 / 30 { return }
            self.lastSpec = now
            self.emit("spec", ["f": Data(bytes).base64EncodedString(), "w": Data(wave).base64EncodedString()])
        }
    }

    // MARK: - system events

    @objc private func interrupted(_ n: Notification) {
        guard let info = n.userInfo, let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        DispatchQueue.main.async {
            if type == .began {
                self.wasPlayingBeforeInterruption = self.current?.playing == true
                self.remotePause(why: "interrupt")
            } else {
                let opts = AVAudioSession.InterruptionOptions(rawValue: info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0)
                if opts.contains(.shouldResume) && self.wasPlayingBeforeInterruption {
                    self.ensureRunning()
                    if let L = self.current, !L.playing {
                        self.start(L, at: L.pausedAt)
                        self.emit("state", ["id": L.id, "t": L.pausedAt, "playing": true, "why": "resume"])
                    }
                }
                self.wasPlayingBeforeInterruption = false
            }
        }
    }

    @objc private func routeChanged(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable else { return }
        DispatchQueue.main.async { self.remotePause(why: "route") }   // headphones out → pause, like every player
    }

    @objc private func configChanged(_ n: Notification) {
        DispatchQueue.main.async {
            guard let L = self.current else { return }
            let pos = self.rawPosition(L), was = L.playing
            self.stopFades()
            L.gen += 1; L.node.stop(); L.playing = false
            self.ensureRunning()
            if was { self.start(L, at: pos) } else { L.pausedAt = pos }
        }
    }

    @objc private func mediaReset(_ n: Notification) {
        DispatchQueue.main.async {
            self.engine.stop()
            self.configChanged(n)
        }
    }

    // MARK: - autopilot (screen locked, page asleep)

    func setPlan(_ items: [[String: Any]]) { plan = items.map(PlanItem.init).filter { !$0.key.isEmpty } }

    /// Any message from the page proves it's awake and in charge.
    func pageSpoke() {
        lastPageMessage = Date()
        cancelAutopilot()
        if needsResync { sendResync() }
    }

    private func cancelAutopilot() {
        pendingAutopilot?.cancel(); pendingAutopilot = nil
        autopilotTask?.cancel(); autopilotTask = nil
    }

    /// Give the page a moment to react (it acks every event at once); if it doesn't, take over.
    private func armAutopilot(skipCurrent: Bool = false) {
        guard UIApplication.shared.applicationState != .active else { return }
        pendingAutopilot?.cancel()
        let asked = Date()
        let w = DispatchWorkItem { [weak self] in
            guard let self = self, self.lastPageMessage < asked else { return }
            if skipCurrent, let L = self.current { self.dispose(L); self.current = nil }
            self.advance()
        }
        pendingAutopilot = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: w)
    }

    private func advance() {
        guard !plan.isEmpty else { NowPlaying.shared.update(elapsed: 0, rate: 0, duration: 0); return }
        let item = plan.removeFirst()
        autopilotTask = Task { @MainActor [weak self] in await self?.playPlanItem(item) }
    }

    private func getJSON(_ path: String) async -> [String: Any]? {
        guard let u = URL(string: base + path), let res = try? await URLSession.shared.data(from: u) else { return nil }
        return (try? JSONSerialization.jsonObject(with: res.0)) as? [String: Any]
    }
    private func postJSON(_ path: String, _ body: [String: Any]) async -> [String: Any]? {
        guard let u = URL(string: base + path) else { return nil }
        var r = URLRequest(url: u); r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.httpBody = try? JSONSerialization.data(withJSONObject: body)
        guard let res = try? await URLSession.shared.data(for: r) else { return nil }
        return (try? JSONSerialization.jsonObject(with: res.0)) as? [String: Any]
    }
    private func enc(_ s: String) -> String { s.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? s }

    @MainActor private func playPlanItem(_ item: PlanItem) async {
        NowPlaying.shared.setMeta(title: item.title, artist: item.artist, album: item.album, artURL: item.art)
        ensureRunning()                                         // keeps the audio session (and the app) alive while we fetch
        var url: String?, kind = "full", rev = ""
        if let st = await getJSON("/api/full/status?key=\(enc(item.key))"), st["state"] as? String == "ready", let r = st["rev"] as? String {
            rev = r; url = base + "/api/full/file?key=\(enc(item.key))&v=\(enc(r))"
        } else {
            _ = await postJSON("/api/full/start", ["key": item.key, "artist": item.artist, "title": item.titleShort, "duration": item.duration])
            for _ in 0..<30 {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if Task.isCancelled { return }
                guard let st = await getJSON("/api/full/status?key=\(enc(item.key))") else { continue }
                let s = st["state"] as? String ?? ""
                if s == "ready", let r = st["rev"] as? String { rev = r; url = base + "/api/full/file?key=\(enc(item.key))&v=\(enc(r))"; break }
                if s == "error" || s == "unavailable" { break }
            }
        }
        if Task.isCancelled { return }
        if url == nil, !item.preview.isEmpty { url = item.preview; kind = "preview" }
        guard let u = url, (try? await localFile(for: u)) != nil, !Task.isCancelled else { advance(); return }
        let id = nextAutoId; nextAutoId += 1
        stopFades()
        if let old = current { dispose(old) }
        guard let L = makeLayer(id: id, url: u, kind: kind, gain: 1) else { advance(); return }
        current = L
        start(L, at: 0)
        NowPlaying.shared.update(elapsed: 0, rate: 1, duration: L.duration)
        autoPlayed.append(item.key)
        autoNow = (item, id, u, kind, rev)
        needsResync = true
        if let n = plan.first {                                 // get the one after this ready in the meantime
            _ = await postJSON("/api/full/start", ["key": n.key, "artist": n.artist, "title": n.titleShort, "duration": n.duration, "background": true])
        }
    }

    func setMeta(_ m: [String: Any]) { lastMeta = m }

    /// A freshly loaded page (first launch, or iOS reclaimed it while music kept playing).
    func pageLoaded() {
        if needsResync { sendResync(); return }
        guard let L = current, let key = lastMeta["key"] as? String, !key.isEmpty else { return }
        var cur = lastMeta; cur.removeValue(forKey: "op")
        emit("resync", ["played": [] as [String], "cur": cur, "id": L.id, "url": L.url, "dur": L.duration,
                        "t": heardPosition(L), "playing": L.playing, "kind": L.kind, "rev": ""])
    }

    /// The page is awake again: tell it what played meanwhile so it can adopt the current song.
    func sendResync() {
        guard needsResync, let a = autoNow, let L = current, L.id == a.id else { needsResync = false; autoPlayed.removeAll(); return }
        let i = a.item
        var cur: [String: Any] = i.raw
        cur["key"] = i.key
        emit("resync", ["played": autoPlayed,
                        "cur": cur,
                        "id": L.id, "url": L.url, "dur": L.duration, "t": heardPosition(L), "playing": L.playing, "kind": L.kind, "rev": a.rev])
        needsResync = false
        autoPlayed.removeAll()
    }
}
