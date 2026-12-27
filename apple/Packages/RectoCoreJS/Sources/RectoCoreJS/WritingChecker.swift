#if os(macOS)
import WebKit

@MainActor
public final class WritingChecker {
    public static let shared = WritingChecker()
    private var loading: Task<WKWebView, Error>?

    private func worker() async throws -> WKWebView {
        if let loading { return try await loading.value }
        let task = Task {
            let resources = try RectoCore.bundledScriptURL().deletingLastPathComponent()
            let (source, wasm) = try await Task.detached {
                let source = try String(contentsOf: resources.appendingPathComponent("proofing.js"), encoding: .utf8)
                let binary = try Data(contentsOf: resources.appendingPathComponent("harper.wasm"))
                return (source, binary.base64EncodedString())
            }.value
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .nonPersistent()
            let view = WKWebView(frame: .zero, configuration: configuration)
            let script = """
            const policy = document.createElement("meta");
            policy.httpEquiv = "Content-Security-Policy";
            policy.content = "default-src 'none'; connect-src data:; script-src 'wasm-unsafe-eval'";
            document.head.append(policy);
            \(source)
            return typeof globalThis.checkWriting === "function";
            """
            guard try await view.callAsyncJavaScript(
                script, arguments: ["wasm": wasm], in: nil, contentWorld: .page
            ) as? Bool == true else { throw RectoCoreError.missingGlobal }
            return view
        }
        loading = task
        return try await task.value
    }

    public func check(_ markdown: String, options: String) async throws -> String {
        do {
            let view = try await worker()
            try Task.checkCancellation()
            guard let result = try await view.callAsyncJavaScript(
                "return globalThis.checkWriting(markdown, JSON.parse(options))",
                arguments: ["markdown": markdown, "options": options], in: nil, contentWorld: .page
            ) as? String else {
                throw RectoCoreError.unexpectedResult(call: "checkWriting", detail: "Expected JSON")
            }
            return result
        } catch {
            if !Task.isCancelled { loading = nil }
            throw error
        }
    }
}
#endif
