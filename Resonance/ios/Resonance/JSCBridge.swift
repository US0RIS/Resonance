import Foundation
import JavaScriptCore

/// yt-dlp needs a JavaScript engine to solve YouTube's stream challenges. iOS apps can't launch
/// Deno or Node, but JavaScriptCore is built in. This hands Python a plain C function
/// (via ctypes, see resonance_jsc.py) that runs a script in a fresh JSContext and returns
/// what it printed, as a malloc'd UTF-8 string the caller frees with `freeString`.
enum JSCBridge {
    static let evaluate: @convention(c) (UnsafePointer<CChar>?) -> UnsafeMutablePointer<CChar>? = { src in
        guard let src = src else { return strdup(JSCBridge.errorJSON("no script")) }
        let script = String(cString: src)
        var out = ""
        autoreleasepool {
            let vm: JSVirtualMachine? = JSVirtualMachine()
            let made: JSContext? = vm.flatMap { JSContext(virtualMachine: $0) }
            guard let ctx = made else {
                out = JSCBridge.errorJSON("couldn't create a JavaScript context")
                return
            }
            var failure: String?
            ctx.exceptionHandler = { _, exc in failure = exc?.toString() ?? "unknown exception" }
            let result = ctx.evaluateScript(script)
            if let f = failure { out = JSCBridge.errorJSON("JSC exception: " + f) }
            else { out = result?.toString() ?? "" }
        }
        return strdup(out)
    }

    static let freeString: @convention(c) (UnsafeMutableRawPointer?) -> Void = { p in free(p) }

    static func errorJSON(_ message: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: ["type": "error", "error": message])) ?? Data()
        return String(data: data, encoding: .utf8) ?? "{\"type\":\"error\",\"error\":\"?\"}"
    }

    /// Publish the function pointers to Python through the environment (read by resonance_jsc.py).
    static func export() {
        let e = unsafeBitCast(evaluate, to: UInt.self)
        let f = unsafeBitCast(freeString, to: UInt.self)
        setenv("RESONANCE_JSEVAL_PTR", String(e), 1)
        setenv("RESONANCE_FREE_PTR", String(f), 1)
    }
}
