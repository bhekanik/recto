import Foundation

extension RectoTextStorage {
    public static func replaying(
        _ edited: String, typedOver shown: String, changing known: [(range: NSRange, text: String)] = [],
        onto current: String
    ) -> String {
        let typed = TextEdit.joiningNeighbours(TextEdit.words(from: shown, to: edited), in: shown)
        let known = known.map { TextEdit(range: $0.range, insert: $0.text) }
        let base = TextEdit.applying(known, to: shown)
        let mine = TextEdit.applying(known.filter { change in !typed.contains { $0.overlaps(change) } } + typed, to: shown)
        guard !hasSameUTF16(base, current) else { return mine }
        return TextEdit.merging(
            TextEdit.joiningNeighbours(TextEdit.words(from: base, to: mine), in: base),
            TextEdit.words(from: base, to: current), over: base)
    }
}

private struct TextEdit: Equatable {
    var range: NSRange
    var insert: String

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.range == rhs.range && RectoTextStorage.hasSameUTF16(lhs.insert, rhs.insert)
    }

    func overlaps(_ other: Self) -> Bool {
        range.location < other.range.upperBound && range.upperBound > other.range.location
    }

    static func applying(_ edits: [Self], to text: String) -> String {
        let result = NSMutableString(string: text)
        let ordered = edits.enumerated().sorted {
            ($0.element.range.location, $0.element.range.length, $0.offset)
                < ($1.element.range.location, $1.element.range.length, $1.offset)
        }
        for (_, edit) in ordered.reversed() { result.replaceCharacters(in: edit.range, with: edit.insert) }
        return result as String
    }

    static func joiningNeighbours(_ edits: [Self], in text: String) -> [Self] {
        let source = text as NSString
        return edits.reduce(into: []) { joined, edit in
            guard let last = joined.last else { return joined.append(edit) }
            let between = source.substring(
                with: NSRange(location: last.range.upperBound, length: edit.range.location - last.range.upperBound))
            guard between.allSatisfy({ $0.isWhitespace && !$0.isNewline }) else { return joined.append(edit) }
            joined[joined.count - 1] = Self(
                range: NSUnionRange(last.range, edit.range), insert: last.insert + between + edit.insert)
        }
    }

    static func merging(_ mine: [Self], _ theirs: [Self], over text: String) -> String {
        let source = text as NSString
        let theirs = theirs.filter { !mine.contains($0) }
        let mineAt = Dictionary(mine.map { ($0.range.location, $0) }, uniquingKeysWith: { first, _ in first })
        let theirsAt = Dictionary(theirs.map { ($0.range.location, $0) }, uniquingKeysWith: { first, _ in first })
        let bounds = Set((mine + theirs).flatMap { [$0.range.location, $0.range.upperBound] } + [0, source.length]).sorted()
        var result = ""
        var removedUpTo = 0
        func append(_ piece: String) {
            if let last = result.last, let first = piece.first, last.isInWord, first.isInWord { result += " " }
            result += piece
        }
        for (start, end) in zip(bounds, bounds.dropFirst() + [source.length]) {
            let pair = (mine: mineAt[start], theirs: theirsAt[start])
            if let typed = pair.mine, let other = pair.theirs {
                let pieces = typed.comes(before: other) ? [typed, other] : [other, typed]
                pieces.forEach { append($0.insert) }
            } else if let only = pair.mine ?? pair.theirs {
                append(only.insert)
            }
            removedUpTo = max(removedUpTo, pair.mine?.range.upperBound ?? 0, pair.theirs?.range.upperBound ?? 0)
            if start >= removedUpTo, end > start {
                append(source.substring(with: NSRange(location: start, length: end - start)))
            }
        }
        return result
    }

    private func comes(before other: Self) -> Bool {
        let isInsertion = range.length == 0
        guard isInsertion == (other.range.length == 0) else { return isInsertion }
        return insert.first.spacing < other.insert.first.spacing || insert.last.spacing > other.insert.last.spacing
    }

    static func words(from old: String, to new: String) -> [Self] {
        let oldLines = (old as NSString).lines
        let newLines = (new as NSString).lines
        let changed = changedMiddle(of: oldLines, and: newLines)
        func edits(_ lines: Span) -> [Self]? {
            let oldWords = oldLines[lines.old].flatMap(\.words)
            let newWords = newLines[lines.new].flatMap(\.words)
            guard let changes = changes(from: oldWords, to: newWords) else { return nil }
            var word = 0
            var location = oldLines[..<lines.old.lowerBound].reduce(0) { $0 + $1.utf16.count }
            return changes.map { words in
                location += oldWords[word..<words.old.lowerBound].reduce(0) { $0 + $1.utf16.count }
                let length = oldWords[words.old].reduce(0) { $0 + $1.utf16.count }
                defer {
                    location += length
                    word = words.old.upperBound
                }
                return Self(range: NSRange(location: location, length: length), insert: newWords[words.new].joined())
            }
        }
        if let edits = edits(changed) { return edits }
        return (changes(from: oldLines, to: newLines) ?? [changed]).flatMap { lines in
            if let edits = edits(lines) { return edits }
            let start = oldLines[..<lines.old.lowerBound].reduce(0) { $0 + $1.utf16.count }
            let length = oldLines[lines.old].reduce(0) { $0 + $1.utf16.count }
            return [Self(range: NSRange(location: start, length: length), insert: newLines[lines.new].joined())]
        }
    }

    private typealias Span = (old: Range<Int>, new: Range<Int>)
    private static let longestComparison = 4_000

    private static func changedMiddle(of old: [String], and new: [String]) -> Span {
        var start = 0
        while start < min(old.count, new.count), RectoTextStorage.hasSameUTF16(old[start], new[start]) { start += 1 }
        var ends = (old: old.count, new: new.count)
        while ends.old > start, ends.new > start,
              RectoTextStorage.hasSameUTF16(old[ends.old - 1], new[ends.new - 1])
        {
            ends.old -= 1
            ends.new -= 1
        }
        return (start..<ends.old, start..<ends.new)
    }

    private static func changes(from old: [String], to new: [String]) -> [Span]? {
        let middle = changedMiddle(of: old, and: new)
        guard !middle.old.isEmpty || !middle.new.isEmpty else { return [] }
        guard !middle.old.isEmpty, !middle.new.isEmpty else { return [middle] }
        guard middle.old.count + middle.new.count <= longestComparison else { return nil }
        let start = middle.old.lowerBound
        var removed: Set<Int> = []
        var inserted: Set<Int> = []
        for step in Array(new[middle.new]).difference(from: Array(old[middle.old]), by: RectoTextStorage.hasSameUTF16) {
            switch step {
            case .remove(let offset, _, _): removed.insert(start + offset)
            case .insert(let offset, _, _): inserted.insert(start + offset)
            }
        }
        var found: [Span] = []
        var at = (old: start, new: start)
        while at.old < middle.old.upperBound || at.new < middle.new.upperBound {
            let from = at
            while removed.contains(at.old) { at.old += 1 }
            while inserted.contains(at.new) { at.new += 1 }
            if at == from {
                at.old += 1
                at.new += 1
            } else {
                found.append((from.old..<at.old, from.new..<at.new))
            }
        }
        return found
    }
}

private extension NSString {
    var lines: [String] {
        var lines: [String] = []
        var start = 0
        while start < length {
            let newline = range(of: "\n", options: .literal, range: NSRange(location: start, length: length - start))
            let end = newline.location == NSNotFound ? length : newline.upperBound
            lines.append(substring(with: NSRange(location: start, length: end - start)))
            start = end
        }
        return lines
    }
}

private extension String {
    var words: [String] {
        let characters = Array(self)
        var words: [String] = []
        var continuesWord = false
        for (index, character) in characters.enumerated() {
            let isApostrophe = continuesWord && "'’".contains(character)
                && index + 1 < characters.count && characters[index + 1].isInWord
            let isInWord = character.isInWord || isApostrophe
            if isInWord, continuesWord { words[words.count - 1].append(character) } else { words.append(String(character)) }
            continuesWord = isInWord
        }
        return words
    }
}

private extension Character {
    var isInWord: Bool {
        guard isLetter || isNumber || self == "_", let scalar = unicodeScalars.first else { return false }
        return !Self.writtenWithoutSpaces.contains { $0.contains(scalar.value) }
    }

    private static let writtenWithoutSpaces: [ClosedRange<UInt32>] = [
        0x0E00...0x0EFF, 0x1000...0x109F, 0x1780...0x17FF, 0x2E80...0x9FFF, 0xF900...0xFAFF, 0xFF66...0xFF9D,
        0x20000...0x3FFFF,
    ]
}

private extension Character? {
    var spacing: Int {
        guard let self else { return 0 }
        return self.isNewline ? 2 : self.isWhitespace ? 1 : 0
    }
}
