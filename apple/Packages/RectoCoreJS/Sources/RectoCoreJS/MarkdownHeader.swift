import Foundation
import JavaScriptCore

/// What the text between a document's first `---` and the next one is. The rule
/// is `parseHeader` in `lib/markdown/frontmatter.ts`, over the same YAML parser.
enum MarkdownHeader {
    enum Kind: String {
        case header
        /// Text that starts under a blank line: a passage between two rules.
        case passage
        /// Text right under the `---` that is not a YAML mapping. It is shown and
        /// counted, but a document is never named after it.
        case broken
    }

    private static let parser = JavaScriptHeaderParser()

    static func read(_ yaml: String) -> (kind: Kind, title: String?) {
        parser.read(yaml)
    }
}

/// `JSContext` is not Sendable; every access is serialized by `lock`.
private final class JavaScriptHeaderParser: @unchecked Sendable {
    private let lock = NSLock()
    private let parse: JSValue

    init() {
        guard let url = Bundle.module.url(
            forResource: "js-yaml.min", withExtension: "js", subdirectory: "JS"),
            let source = try? String(contentsOf: url, encoding: .utf8),
            let context = JSContext()
        else {
            preconditionFailure("the bundled js-yaml parser must be readable")
        }
        context.evaluateScript(source, withSourceURL: url)
        guard context.exception == nil,
              let parse = context.evaluateScript(
                #"""
                yaml => {
                  if (yaml.trim() === "") return ["header", ""];
                  const startsBlank = /^[^\S\r\n]*[\r\n]/.test(yaml);
                  const text = [startsBlank ? "passage" : "broken", null];
                  try {
                    const document = jsyaml.load(yaml);
                    if (Object.prototype.toString.call(document) !== "[object Object]") return text;
                    const isOurs = key => Object.prototype.hasOwnProperty.call(document, key);
                    if (startsBlank && !["title", "subtitle", "subject", "preview", "lang"].some(isOurs)) return text;
                    const activeArrays = new WeakSet();
                    const stringify = value => {
                      if (typeof value === "string") return value;
                      if (value == null) return "";
                      if (value instanceof Date) return value.toISOString();
                      if (!Array.isArray(value)) return typeof value === "object"
                        ? Object.prototype.toString.call(value) : String(value);
                      if (activeArrays.has(value)) return "";
                      activeArrays.add(value);
                      try { return value.map(stringify).join(","); }
                      finally { activeArrays.delete(value); }
                    };
                    return ["header", stringify(document.title)];
                  } catch { return text; }
                }
                """#), context.exception == nil
        else {
            preconditionFailure("the bundled js-yaml parser must expose jsyaml.load")
        }
        self.parse = parse
    }

    func read(_ yaml: String) -> (kind: MarkdownHeader.Kind, title: String?) {
        lock.withLock {
            guard let result = parse.call(withArguments: [yaml])?.toArray(),
                  let kind = (result.first as? String).flatMap(MarkdownHeader.Kind.init)
            else { return (.broken, nil) }
            return (kind, result.last as? String)
        }
    }
}
