import Foundation

extension RectoTextStorage {
    public static func replaying(
        _ edited: [String], typedOver shown: String, changing known: [(range: NSRange, text: String)] = [],
        onto current: String
    ) -> [String] {
        let base = Draft(shown)
        let known = known.compactMap { change in
            Range(change.range, in: base.text).map { TextEdit(range: base.offsets(of: $0), insert: Array(change.text.utf8)) }
        }
        let current = Draft(current)
        let changed = known.isEmpty ? current : Draft(String(decoding: base.applying(known), as: UTF8.self))
        let theirs = known.isEmpty ? base.edits(to: current) : known
        let merged = edited.map { edited in
            let typed = base.edits(to: Draft(edited))
            let kept = theirs.filter { change in !typed.contains { $0.overlaps(change) } }
            return String(decoding: base.applying(kept, typed), as: UTF8.self)
        }
        return changed.bytes == current.bytes ? merged : replaying(merged, typedOver: changed.text, onto: current.text)
    }
}

extension NSRange {
    public func carried(from old: String, to new: String) -> NSRange? {
        guard location >= 0, length >= 0, upperBound <= old.utf16.count, let selected = Range(self, in: old),
              selected.lowerBound.samePosition(in: old) != nil, selected.upperBound.samePosition(in: old) != nil
        else { return nil }
        let (source, target) = (Draft(old), Draft(new))
        let words = source.offsets(of: selected)
        var shift = 0
        for edit in source.edits(to: target) {
            let reach = source.reach(of: edit)
            guard reach.upperBound < words.lowerBound || reach.lowerBound > words.upperBound else { return nil }
            if edit.range.upperBound < words.lowerBound { shift += edit.insert.count - edit.range.count }
        }
        guard let start = target.index(words.lowerBound + shift).samePosition(in: target.text),
              target.index(words.upperBound + shift).samePosition(in: target.text) != nil else { return nil }
        return NSRange(location: start.utf16Offset(in: target.text), length: length)
    }
}

private struct TextEdit {
    var range: Range<Int>
    var insert: [UInt8]

    func overlaps(_ other: Self) -> Bool {
        range.lowerBound < other.range.upperBound && range.upperBound > other.range.lowerBound
    }
}

private struct Draft {
    static let mostChangedLines = 500
    static let longestCharacter = 64
    static let newline = UInt8(ascii: "\n")

    let text: String
    let bytes: [UInt8]
    let lines: [Int]

    init(_ text: String) {
        var text = text
        text.makeContiguousUTF8()
        self.text = text
        bytes = Array(text.utf8)
        var lines = [0]
        var start = 0
        for (index, byte) in bytes.enumerated() {
            if byte == Self.newline {
                start = index + 1
            } else if start > lines[lines.count - 1], byte.isInWord || byte >= 0x80 {
                lines.append(start)
            }
        }
        self.lines = lines + [bytes.count]
    }

    func index(_ offset: Int) -> String.Index { text.utf8.index(text.startIndex, offsetBy: offset) }

    func offsets(of range: Range<String.Index>) -> Range<Int> {
        let start = text.utf8.distance(from: text.startIndex, to: range.lowerBound)
        return start..<start + text.utf8.distance(from: range.lowerBound, to: range.upperBound)
    }

    func applying(_ theirs: [TextEdit], _ typed: [TextEdit] = []) -> [UInt8] {
        var result: [UInt8] = []
        result.reserveCapacity(bytes.count)
        var at = 0
        var touching = 0
        func add(_ next: ArraySlice<UInt8>) {
            guard !next.isEmpty else { return }
            if touching > 1, String(decoding: result.suffix(Self.longestCharacter), as: UTF8.self).last?.isInWord == true,
               String(decoding: next.prefix(Self.longestCharacter), as: UTF8.self).first?.isInWord == true { result.append(UInt8(ascii: " ")) }
            result += next
            touching = 0
        }
        for edit in (theirs.map { ($0, 0) } + typed.map { ($0, 1) }).sorted(by: {
            ($0.0.range.lowerBound, $0.0.range.upperBound, $0.1) < ($1.0.range.lowerBound, $1.0.range.upperBound, $1.1)
        }).map(\.0) {
            add(bytes[at..<edit.range.lowerBound])
            touching += 1
            if !edit.insert.isEmpty {
                add(edit.insert[...])
                touching = 1
            }
            at = edit.range.upperBound
        }
        add(bytes[at...])
        return result
    }

    func edits(to new: Draft) -> [TextEdit] {
        Self.changes(from: lines.count - 1, to: new.lines.count - 1) { old, changed in
            bytes[lines[old]..<lines[old + 1]] == new.bytes[new.lines[changed]..<new.lines[changed + 1]]
        }.map { edit(lines[$0.lowerBound]..<lines[$0.upperBound], to: new.lines[$1.lowerBound]..<new.lines[$1.upperBound], of: new) }
    }

    private func edit(_ old: Range<Int>, to range: Range<Int>, of new: Draft) -> TextEdit {
        var start = Self.shared(bytes[old], new.bytes[range], fromStart: true)
        while !isBetweenWords(old.lowerBound + start) || !new.isBetweenWords(range.lowerBound + start) { start -= 1 }
        let (old, range) = (old.dropFirst(start), range.dropFirst(start))
        var end = Self.shared(bytes[old], new.bytes[range], fromStart: false)
        while !isBetweenWords(old.upperBound - end) || !new.isBetweenWords(range.upperBound - end) { end -= 1 }
        return TextEdit(range: old.dropLast(end), insert: Array(new.bytes[range.dropLast(end)]))
    }

    private func isBetweenWords(_ offset: Int) -> Bool {
        guard offset > 0, offset < bytes.count else { return true }
        let (last, next) = (bytes[offset - 1], bytes[offset])
        if last < 0x80, next < 0x80 { return !(last.isInWord && next.isInWord) && !(last == UInt8(ascii: "\r") && next == Self.newline) }
        guard next & 0xC0 != 0x80, let index = index(offset).samePosition(in: text) else { return false }
        return !(text[text.index(before: index)].isInWord && text[index].isInWord)
    }

    private static func shared(_ old: ArraySlice<UInt8>, _ new: ArraySlice<UInt8>, fromStart: Bool) -> Int {
        old.withUnsafeBytes { old in
            new.withUnsafeBytes { new in
                var same = 0
                var most = min(old.count, new.count)
                while same < most {
                    let next = (same + most + 1) / 2
                    let (first, second) = fromStart ? (same, same) : (old.count - next, new.count - next)
                    if memcmp(old.baseAddress! + first, new.baseAddress! + second, next - same) == 0 { same = next } else { most = next - 1 }
                }
                return same
            }
        }
    }

    private static func changes(
        from old: Int, to new: Int, isSame: (Int, Int) -> Bool
    ) -> [(Range<Int>, Range<Int>)] {
        let most = min(old + new, mostChangedLines)
        var reached = [Int](repeating: 0, count: 2 * most + 3)
        var steps: [[Int]] = []
        func goesDown(_ line: Int, _ step: Int, _ reached: (Int) -> Int) -> Bool {
            line == -step || line != step && reached(line - 1) < reached(line + 1)
        }
        for step in 0...most {
            steps.append(Array(reached[(most - step)...(most + step + 2)]))
            for line in stride(from: -step, through: step, by: 2) {
                let isDown = goesDown(line, step) { reached[most + 1 + $0] }
                var place = isDown ? reached[most + 2 + line] : reached[most + line] + 1
                while place < old, place - line < new, isSame(place, place - line) { place += 1 }
                reached[most + 1 + line] = place
                guard place >= old, place - line >= new else { continue }

                var changes: [(Range<Int>, Range<Int>)] = []
                var (first, second) = (old, new)
                for step in stride(from: step, to: 0, by: -1) {
                    let line = first - second
                    let before = { steps[step][step + 1 + $0] }
                    let isDown = goesDown(line, step, before)
                    let from = before(isDown ? line + 1 : line - 1)
                    let (start, end) = (from - (isDown ? line + 1 : line - 1), isDown ? from : from + 1)
                    if let last = changes.last, last.0.lowerBound == end, last.1.lowerBound == end - line {
                        changes[changes.count - 1] = (from..<last.0.upperBound, start..<last.1.upperBound)
                    } else {
                        changes.append((from..<end, start..<end - line))
                    }
                    (first, second) = (from, start)
                }
                return changes.reversed()
            }
        }
        return [(0..<old, 0..<new)]
    }

    func reach(of edit: TextEdit) -> Range<Int> {
        let (before, after) = (Array(bytes[..<edit.range.lowerBound].reversed()), Array(bytes[edit.range.upperBound...]))
        let (removed, added) = (Array(bytes[edit.range]), edit.insert)
        return edit.range.lowerBound - max(Self.slide(of: removed.reversed(), over: before), Self.slide(of: added.reversed(), over: before))
            ..< edit.range.upperBound + max(Self.slide(of: removed, over: after), Self.slide(of: added, over: after))
    }

    private static func slide(of moving: [UInt8], over next: [UInt8]) -> Int {
        guard var length = stride(from: min(moving.count, next.count), to: 0, by: -1).first(where: {
            shared(moving.suffix($0), next.prefix($0), fromStart: true) == $0
        }) else { return 0 }
        while length >= moving.count, length < next.count, next[length] == next[length - moving.count] { length += 1 }
        return length
    }
}

private extension UInt8 {
    var isInWord: Bool {
        switch self {
        case UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "0")...UInt8(ascii: "9"),
             UInt8(ascii: "_"), UInt8(ascii: "'"): true
        default: false
        }
    }
}

private extension Character {
    var isInWord: Bool {
        "_'’".contains(self)
            || (isLetter || isNumber) && !Self.writtenWithoutSpaces.contains { $0.contains(unicodeScalars.first!.value) }
    }

    private static let writtenWithoutSpaces: [ClosedRange<UInt32>] = [
        0x0E00...0x0EFF, 0x1000...0x109F, 0x1780...0x17FF, 0x2E80...0x9FFF, 0xF900...0xFAFF, 0xFF66...0xFF9D,
        0x20000...0x3FFFF,
    ]
}
