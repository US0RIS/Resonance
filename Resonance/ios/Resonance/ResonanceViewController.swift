import UIKit
import WebKit

/// Hosts the Resonance web UI (served by the embedded Python server) full-screen, and bridges
/// it to native audio, haptics, the Lock Screen and the share sheet.
final class ResonanceViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
    let port: Int
    private var web: WKWebView!
    private let splash = SplashView()
    private var started = Date()
    private var downloadDest: URL?

    init(port: Int) { self.port = port; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override var prefersHomeIndicatorAutoHidden: Bool { false }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0x16/255, green: 0x14/255, blue: 0x12/255, alpha: 1)

        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true                       // the music video plays muted, in place
        cfg.mediaTypesRequiringUserActionForPlayback = []
        cfg.allowsAirPlayForMediaPlayback = true
        let ucc = cfg.userContentController
        let boot = "window.RN={native:true,platform:'ios',version:'\(Self.version)'};"
        ucc.addUserScript(WKUserScript(source: boot, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let bridge = Bridge(owner: self)
        ucc.add(bridge, name: "rn")
        ucc.addScriptMessageHandler(bridge, contentWorld: .page, name: "rnr")

        web = WKWebView(frame: view.bounds, configuration: cfg)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.isOpaque = false
        web.backgroundColor = view.backgroundColor
        web.scrollView.backgroundColor = view.backgroundColor
        web.scrollView.contentInsetAdjustmentBehavior = .never     // the page handles safe areas itself
        web.scrollView.isScrollEnabled = false
        web.scrollView.bounces = false
        web.allowsBackForwardNavigationGestures = false
        web.allowsLinkPreview = false
        web.navigationDelegate = self
        web.uiDelegate = self
        if #available(iOS 16.4, *) { web.isInspectable = true }   // Safari ▸ Develop ▸ your iPhone
        web.alpha = 0
        view.addSubview(web)

        splash.frame = view.bounds
        splash.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(splash)

        AudioEngine.shared.port = port
        AudioEngine.shared.emit = { [weak self] name, data in self?.emit(name, data) }
        waitForServer()
    }

    // MARK: - startup

    private func waitForServer() {
        guard let url = URL(string: "http://127.0.0.1:\(port)/api/yt") else { return }
        var req = URLRequest(url: url); req.timeoutInterval = 1.5
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    self.splash.status = "Opening…"
                    self.web.load(URLRequest(url: URL(string: "http://127.0.0.1:\(self.port)/")!))
                } else if Date().timeIntervalSince(self.started) > 45 {
                    self.splash.fail("The music engine didn't start.\nOpen Xcode's console for the Python log, or force-quit and reopen Resonance.")
                } else {
                    self.splash.status = Date().timeIntervalSince(self.started) > 4 ? "Starting the music engine… (first launch takes a moment)" : "Starting the music engine…"
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { self.waitForServer() }
                }
            }
        }.resume()
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        UIView.animate(withDuration: 0.45, delay: 0.1, options: .curveEaseOut) {
            self.web.alpha = 1; self.splash.alpha = 0
        } completion: { _ in self.splash.removeFromSuperview() }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // iOS reclaimed the page's memory (it can, in the background). Audio keeps playing natively;
        // reload the UI and let the autopilot state catch it up.
        webView.reload()
    }

    // MARK: - page ↔ native

    func emit(_ name: String, _ data: [String: Any]) {
        if (name == "state" || name == "spec"), UIApplication.shared.applicationState != .active { return }
        guard let d = try? JSONSerialization.data(withJSONObject: data), let json = String(data: d, encoding: .utf8) else { return }
        web?.evaluateJavaScript("window.RNB&&RNB.ev(\(jsString(name)),\(json))", completionHandler: nil)
    }

    private func jsString(_ s: String) -> String {
        let d = (try? JSONSerialization.data(withJSONObject: [s])) ?? Data()
        let a = String(data: d, encoding: .utf8) ?? "[\"\"]"
        return String(a.dropFirst().dropLast())
    }

    fileprivate func handle(_ m: [String: Any]) {
        let E = AudioEngine.shared
        let op = m["op"] as? String ?? ""
        func num(_ k: String) -> Double { (m[k] as? NSNumber)?.doubleValue ?? 0 }
        func int(_ k: String) -> Int { (m[k] as? NSNumber)?.intValue ?? 0 }
        func str(_ k: String) -> String { m[k] as? String ?? "" }
        if op != "plan" { E.pageSpoke() }
        switch op {
        case "load": E.load(id: int("id"), url: str("url"), off: num("off"), autoplay: (m["autoplay"] as? Bool) ?? true, gain: Float(num("gain") == 0 ? 1 : num("gain")), kind: str("kind"))
        case "handoff": E.handoff(id: int("id"), url: str("url"), pos: num("pos"), delay: num("delay"), fade: num("fade"), linear: (m["linear"] as? Bool) ?? true, gain: Float(num("gain") == 0 ? 1 : num("gain")), kind: str("kind"))
        case "play": E.play(id: int("id"), at: num("at"))
        case "pause": E.pause(id: int("id"))
        case "seek": E.seek(id: int("id"), t: num("t"))
        case "stop": E.stop()
        case "volume": E.setVolume(Float(num("v")))
        case "meta":
            E.setMeta(m)
            NowPlaying.shared.setMeta(title: str("title"), artist: str("artist"), album: str("album"), artURL: str("art"))
        case "plan": E.setPlan(m["items"] as? [[String: Any]] ?? [])
        case "haptic": haptic(str("kind"))
        case "ready": E.pageLoaded()
        default: break                                          // "waiting", "ack": just proof of life
        }
    }

    fileprivate func reply(_ m: [String: Any], _ done: @escaping (Any?, String?) -> Void) {
        AudioEngine.shared.pageSpoke()
        switch m["op"] as? String ?? "" {
        case "probe":
            let url = m["url"] as? String ?? ""
            Task { let r = await AudioEngine.shared.probe(url); await MainActor.run { done(r, nil) } }
        default: done([:], nil)
        }
    }

    private func haptic(_ kind: String) {
        switch kind {
        case "medium": UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "heavy": UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
        case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
        default: UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.7)
        }
    }

    func appBecameActive() {
        AudioEngine.shared.spectrumEnabled = true
        emit("foreground", [:])
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { AudioEngine.shared.sendResync() }
    }
    func appResigned() {
        AudioEngine.shared.spectrumEnabled = false
        emit("background", [:])
    }

    // MARK: - links, popups, downloads

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { decisionHandler(.download); return }
        if let u = action.request.url, let host = u.host, host != "127.0.0.1", ["http", "https"].contains(u.scheme ?? "") {
            UIApplication.shared.open(u); decisionHandler(.cancel); return          // Deezer / YouTube / Last.fm links → Safari or their apps
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { UIApplication.shared.open(u) }       // target=_blank
        return nil
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dest = FileManager.default.temporaryDirectory.appendingPathComponent(suggestedFilename)
        try? FileManager.default.removeItem(at: dest)
        downloadDest = dest
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let dest = downloadDest else { return }
        let share = UIActivityViewController(activityItems: [dest], applicationActivities: nil)
        share.popoverPresentationController?.sourceView = view
        present(share, animated: true)                                         // "Export all" → save to Files, AirDrop…
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        NSLog("[Resonance] download failed: \(error)")
    }
}

/// WKUserContentController retains its handlers; this keeps the view controller out of that cycle.
private final class Bridge: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    weak var owner: ResonanceViewController?
    init(owner: ResonanceViewController) { self.owner = owner }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        if let m = message.body as? [String: Any] { owner?.handle(m) }
    }
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let m = message.body as? [String: Any], let o = owner else { replyHandler(nil, "no handler"); return }
        o.reply(m, replyHandler)
    }
}

/// Native launch screen in Resonance's colors while Python boots: the ring mark breathes.
final class SplashView: UIView {
    private let ring = CAShapeLayer()
    private let title = UILabel()
    private let label = UILabel()
    var status: String { get { label.text ?? "" } set { label.text = newValue } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor(red: 0x16/255, green: 0x14/255, blue: 0x12/255, alpha: 1)
        ring.fillColor = UIColor.clear.cgColor
        ring.strokeColor = UIColor(red: 0xf0/255, green: 0x76/255, blue: 0x3c/255, alpha: 1).cgColor
        ring.lineWidth = 7
        layer.addSublayer(ring)
        let pulse = CABasicAnimation(keyPath: "transform.scale")
        pulse.fromValue = 0.86; pulse.toValue = 1.06; pulse.duration = 0.9
        pulse.autoreverses = true; pulse.repeatCount = .infinity
        pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        ring.add(pulse, forKey: "pulse")
        if #available(iOS 16.0, *) { title.font = UIFont.systemFont(ofSize: 34, weight: .heavy, width: .expanded) }
        else { title.font = UIFont.systemFont(ofSize: 34, weight: .heavy) }
        title.text = "Resonance"
        title.textColor = UIColor(red: 0xf3/255, green: 0xef/255, blue: 0xe8/255, alpha: 1)
        title.textAlignment = .center
        addSubview(title)
        label.font = UIFont.systemFont(ofSize: 14, weight: .medium)
        label.textColor = UIColor(white: 0.95, alpha: 0.5)
        label.textAlignment = .center
        label.numberOfLines = 0
        label.text = "Starting the music engine…"
        addSubview(label)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        let c = CGPoint(x: bounds.midX, y: bounds.midY - 60), r: CGFloat = 26
        ring.frame = CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r)
        ring.path = UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: 2 * r, height: 2 * r).insetBy(dx: 3.5, dy: 3.5)).cgPath
        title.frame = CGRect(x: 20, y: c.y + 44, width: bounds.width - 40, height: 44)
        label.frame = CGRect(x: 32, y: c.y + 94, width: bounds.width - 64, height: 60)
    }

    func fail(_ msg: String) {
        ring.removeAllAnimations()
        ring.strokeColor = UIColor(white: 0.5, alpha: 1).cgColor
        label.text = msg
    }
}
