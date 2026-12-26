import Foundation

/// Title derivation for local editor writes.
public enum MarkdownTitle {
    public static func derive(_ markdown: String) -> String {
        let frontmatter = leadingFrontmatter(markdown)
        if let title = frontmatter.title, !title.isEmpty { return title }

        let body: String
        if frontmatter.bodyOffset > 0 {
            body = (markdown as NSString).substring(from: frontmatter.bodyOffset)
        } else {
            let trimmed = trimJSWhitespaceStart(markdown)
            let reparsed = leadingFrontmatter(trimmed)
            body = reparsed.bodyOffset > 0
                ? (trimmed as NSString).substring(from: reparsed.bodyOffset)
                : trimmed
        }
        if let heading = Outline.parse(body).first(where: { !$0.text.isEmpty }) {
            return heading.text
        }

        if let paragraph = MarkdownProse.firstParagraph(in: body) {
            let text = normalizedParagraph(paragraph)
            if !text.isEmpty { return text }
        }
        return "Untitled"
    }

    private static func normalizedParagraph(_ value: String) -> String {
        trimJSWhitespace(value.replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        )
    }

    private static func leadingFrontmatter(_ markdown: String) -> (title: String?, bodyOffset: Int) {
        let ns = markdown as NSString
        guard ns.length >= 4 else { return (nil, 0) }
        let firstLine = ns.lineRange(for: NSRange(location: 0, length: 0))
        var opening = lineContent(ns, firstLine)
        if opening.first == "\u{FEFF}" { opening.removeFirst() }
        guard isDelimiter(opening) else { return (nil, 0) }

        var cursor = NSMaxRange(firstLine)
        while cursor < ns.length {
            let lineRange = ns.lineRange(for: NSRange(location: cursor, length: 0))
            if isDelimiter(lineContent(ns, lineRange)) {
                let yamlRange = NSRange(
                    location: NSMaxRange(firstLine),
                    length: lineRange.location - NSMaxRange(firstLine))
                let header = MarkdownHeader.read(ns.substring(with: yamlRange))
                guard header.kind != .passage else { return (nil, 0) }
                return (header.title.map(trimJSWhitespace), NSMaxRange(lineRange))
            }
            let next = NSMaxRange(lineRange)
            guard next > cursor else { break }
            cursor = next
        }
        return (nil, 0)
    }

    private static func lineContent(_ value: NSString, _ range: NSRange) -> String {
        value.substring(with: range).trimmingCharacters(in: .newlines)
    }

    private static func isDelimiter(_ line: String) -> Bool {
        guard line.hasPrefix("---") else { return false }
        return line.dropFirst(3).allSatisfy { $0 == " " || $0 == "\t" }
    }

    private static func trimJSWhitespaceStart(_ value: String) -> String {
        let start = value.unicodeScalars.drop(while: MarkdownProse.isJSWhitespace).startIndex
        return String(value.unicodeScalars[start...])
    }

}
