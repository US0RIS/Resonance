import UIKit
import AVFoundation

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    static let port = 8661

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        startEngine()
        NowPlaying.shared.setupCommands()
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, policy: .longFormAudio)
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: "Default", sessionRole: session.role)
        c.delegateClass = SceneDelegate.self
        return c
    }

    /// Resonance's Python server runs inside the app: data in Application Support, the JS
    /// challenge solver handed over as a function pointer, then the interpreter on its own thread.
    private func startEngine() {
        let fm = FileManager.default
        let support = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Resonance", isDirectory: true)
        for sub in ["", "full", "video", "cache", "pylib"] {
            var u = support.appendingPathComponent(sub, isDirectory: true)
            try? fm.createDirectory(at: u, withIntermediateDirectories: true)
            if !sub.isEmpty {                                  // re-downloadable: keep it out of iCloud backups
                var v = URLResourceValues(); v.isExcludedFromBackup = true
                try? u.setResourceValues(v)
            }
        }
        setenv("RESONANCE_DATA", support.path, 1)
        setenv("RESONANCE_PORT", String(Self.port), 1)
        setenv("RESONANCE_IOS", "1", 1)
        JSCBridge.export()
        let app = Bundle.main.resourceURL!.appendingPathComponent("app", isDirectory: true)
        ResonanceStartPython(app.appendingPathComponent("ios_main.py").path, app.path)
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var vc: ResonanceViewController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let ws = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: ws)
        let vc = ResonanceViewController(port: AppDelegate.port)
        w.rootViewController = vc
        w.overrideUserInterfaceStyle = .dark
        w.makeKeyAndVisible()
        window = w; self.vc = vc
    }
    func sceneDidBecomeActive(_ scene: UIScene) { vc?.appBecameActive() }
    func sceneWillResignActive(_ scene: UIScene) { vc?.appResigned() }
}
