//
//  Frontmatter.swift
//  RectoEditor
//

import Foundation

/// The leading `---` … `---` block, read as data for the document header.
///
/// In rich and preview the header view draws the title, subtitle and
/// newsletter fields; the YAML itself is suppressed from the body (the engine
/// does the suppressing — see `RectoEditor/README.md`). In raw the block is
/// just text, like everything else.
///
/// This reads the top-level scalar keys and nothing more. Full YAML is the
/// canonical parser's job (`lib/markdown` on the web, RectoCoreJS natively);
/// the header needs five strings and the block's range, and inventing a second
/// YAML implementation here would be a second thing to keep in agreement.
// Export callers can read this value without an editor or main-actor state.
nonisolated public struct Frontmatter: Sendable, Equatable {
    /// UTF-16 range of the whole block, opening `---` through the closing
    /// `---` and its newline. This is what the body suppresses.
    public let range: NSRange
    /// Top-level `key: value` pairs, in document order. Keys whose value is a
    /// nested mapping or a sequence are present with an empty value — the
    /// header does not render them, but their presence is visible to callers.
    public let fields: [Field]

    nonisolated public struct Field: Sendable, Equatable {
        public let key: String
        public let value: String
    }

    public var title: String? { self["title"] }
    public var subtitle: String? { self["subtitle"] }
    /// Newsletter subject line.
    public var subject: String? { self["subject"] }
    /// Newsletter inbox preview text.
    public var preview: String? { self["preview"] }
    public var lang: String? { self["lang"] }

    public subscript(key: String) -> String? {
        fields.first { $0.key == key }.map(\.value).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Parse the leading frontmatter block, or `nil` when the document does not
    /// open with one.
    ///
    /// A block must start at offset 0, or after a byte order mark, with a
    /// `---` line, and end at the next `---` or `...` line. Spaces and tabs may
    /// follow either line but not come before it. `...` stays an end here while
    /// the engine hides such a block: only the header view then shows its title
    /// (`docs/issues/mac-editor-hides-an-opening-passage.md`). An unterminated
    /// opener is not frontmatter — it is a thematic break followed by text,
    /// which is what a reader typing `---` at the top of an empty document has.
    ///
    /// A block that starts with a blank line and holds none of the header's own
    /// keys is a passage between two rules, as in `lib/markdown/frontmatter.ts`.
    public static func parse(_ markdown: String) -> Frontmatter? {
        let ns = markdown as NSString
        guard ns.length >= 4 else { return nil }
        let firstLine = ns.lineRange(for: NSRange(location: 0, length: 0))
        let mark = ns.hasPrefix("\u{FEFF}") ? 1 : 0
        let opening = NSRange(location: mark, length: firstLine.length - mark)
        guard fence(ns, opening) == "---" else { return nil }

        var cursor = NSMaxRange(firstLine)
        let startsBlank = cursor < ns.length
            && trimmed(ns, ns.lineRange(for: NSRange(location: cursor, length: 0))).isEmpty
        var isPassage = false
        var fields: [Field] = []
        while cursor < ns.length {
            let line = ns.lineRange(for: NSRange(location: cursor, length: 0))
            let text = trimmed(ns, line)
            if ["---", "..."].contains(fence(ns, line)) {
                if isPassage, !fields.contains(where: { headerKeys.contains($0.key) }) {
                    return nil
                }
                return Frontmatter(range: NSRange(location: 0, length: NSMaxRange(line)),
                                   fields: fields)
            }
            if !text.isEmpty, startsBlank { isPassage = true }
            // Indented lines belong to the value above (a sequence or a nested
            // mapping); the header shows neither, so they are skipped rather
            // than mis-read as top-level keys.
            let raw = ns.substring(with: line)
            if !raw.hasPrefix(" "), !raw.hasPrefix("\t"), !text.isEmpty, !text.hasPrefix("#"),
               let colon = text.firstIndex(of: ":") {
                let key = String(text[text.startIndex..<colon]).trimmingCharacters(in: .whitespaces)
                let value = String(text[text.index(after: colon)...])
                    .trimmingCharacters(in: .whitespaces)
                if !key.isEmpty { fields.append(Field(key: key, value: unquoted(value))) }
            }
            let next = NSMaxRange(line)
            guard next > cursor else { break }
            cursor = next
        }
        return nil
    }

    private static let headerKeys: Set = ["title", "subtitle", "subject", "preview", "lang"]

    private static func trimmed(_ ns: NSString, _ range: NSRange) -> String {
        ns.substring(with: range).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The line without the spaces and tabs after it. Spaces before it stay.
    private static func fence(_ ns: NSString, _ range: NSRange) -> String {
        let line = ns.substring(with: range)
        let text = line.trimmingCharacters(in: CharacterSet(charactersIn: " \t\r\n"))
        return line.hasPrefix(text) ? text : ""
    }

    private static func unquoted(_ value: String) -> String {
        guard value.count >= 2 else { return value }
        let first = value.first, last = value.last
        if (first == "\"" && last == "\"") || (first == "'" && last == "'") {
            return String(value.dropFirst().dropLast())
        }
        return value
    }
}
