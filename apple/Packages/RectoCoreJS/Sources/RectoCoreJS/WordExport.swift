import Foundation
import JavaScriptCore

public enum WordExport {
    private struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    @concurrent
    public static func render(markdown: String, title: String) async throws -> Data {
        guard let url = Bundle.module.url(forResource: "recto-word", withExtension: "js", subdirectory: "JS"),
              let context = JSContext() else {
            throw Failure(message: "Recto could not load the Word exporter.")
        }
        context.evaluateScript(try String(contentsOf: url, encoding: .utf8), withSourceURL: url)
        if let exception = context.exception {
            throw Failure(message: exception.toString())
        }
        let result = context.objectForKeyedSubscript("exportWord")?.call(withArguments: [markdown, title])
        if let exception = context.exception {
            throw Failure(message: exception.toString())
        }
        if let error = result?.forProperty("error"), error.isString {
            throw Failure(message: error.toString())
        }
        guard let value = result?.forProperty("data"), value.isString,
              let data = Data(base64Encoded: value.toString()), !data.isEmpty else {
            throw Failure(message: "Recto could not finish creating the Word document.")
        }
        return data
    }
}
