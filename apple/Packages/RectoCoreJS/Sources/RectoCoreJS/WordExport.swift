import Foundation
import JavaScriptCore

public enum WordExport {
    private struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    private actor Runtime {
        static let shared = Runtime()

        private var context: JSContext?
        private var idleEviction: Task<Void, Never>?
        private let idleDuration: Duration

        init(idleDuration: Duration = .seconds(60)) {
            self.idleDuration = idleDuration
        }

        func render(markdown: String, title: String) throws -> Data {
            idleEviction?.cancel()
            defer { scheduleEviction() }
            let context = try loadContext()
            context.exception = nil
            let result = context.objectForKeyedSubscript("exportWord")?.call(withArguments: [markdown, title])
            if let exception = context.exception {
                context.exception = nil
                self.context = nil
                throw Failure(message: exception.toString())
            }
            if let error = result?.forProperty("error"), error.isString {
                throw Failure(message: error.toString())
            }
            guard let value = result?.forProperty("data"), value.isString,
                  let data = Data(base64Encoded: value.toString()), !data.isEmpty else {
                self.context = nil
                throw Failure(message: "Recto could not finish creating the Word document.")
            }
            return data
        }

        private func loadContext() throws -> JSContext {
            if let context { return context }
            guard let url = Bundle.module.url(forResource: "recto-word", withExtension: "js", subdirectory: "JS"),
                  let created = JSContext() else {
                throw Failure(message: "Recto could not load the Word exporter.")
            }
            created.evaluateScript(try String(contentsOf: url, encoding: .utf8), withSourceURL: url)
            if let exception = created.exception {
                throw Failure(message: exception.toString())
            }
            context = created
            return created
        }

        private func scheduleEviction() {
            idleEviction?.cancel()
            let duration = idleDuration
            idleEviction = Task {
                try? await Task.sleep(for: duration)
                guard !Task.isCancelled else { return }
                evict()
            }
        }

        private func evict() {
            context = nil
            idleEviction = nil
        }
    }

    public static func render(markdown: String, title: String) async throws -> Data {
        try await Runtime.shared.render(markdown: markdown, title: title)
    }
}
