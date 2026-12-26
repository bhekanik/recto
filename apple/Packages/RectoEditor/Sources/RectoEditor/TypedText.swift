import Foundation

extension RectoTextStorage {
    public static func replaying(
        _ edited: [String], typedOver shown: String, changing known: [(range: NSRange, text: String)] = [],
        onto current: String
    ) -> [String] {
        let known = known.map { TextEdit(range: $0.range, insert: $0.text) }
        let base = TextEdit.applying(known, to: shown)
        let theirs = TextEdit.words(from: base, to: current)
        return edited.map { edited in
            let typed = TextEdit.joiningNeighbours(TextEdit.words(from: shown, to: edited), in: shown)
            let mine = TextEdit.applying(
                known.filter { change in !typed.contains { $0.overlaps(change) } } + typed, to: shown)
            guard !theirs.isEmpty else { return mine }
            return TextEdit.merging(TextEdit.words(from: base, to: mine), theirs, over: base, into: current)
        }
    }
}

extension NSRange {
    public func carried(from old: String, to new: String) -> NSRange? {
        let source = old as NSString
        guard upperBound <= source.length else { return nil }
        var moved = self
        for edit in TextEdit.words(from: old, to: new) {
            if edit.range.location >= upperBound { break }
            guard edit.range.upperBound <= location || edit.slides(before: location, in: source) else {
                if edit.slides(after: upperBound, in: source) { break }
                return nil
            }
            moved.location += edit.growth
        }
        return moved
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

    func slides(before location: Int, in source: NSString) -> Bool {
        guard range.location > location, let moving = onlyText(in: source) else { return false }
        let passed = source.substring(with: NSRange(location: location, length: range.location - location))
        return (passed + moving).utf16.suffix(passed.utf16.count).elementsEqual(passed.utf16)
    }

    func slides(after location: Int, in source: NSString) -> Bool {
        guard range.upperBound < location, let moving = onlyText(in: source) else { return false }
        let passed = source.substring(with: NSRange(location: range.upperBound, length: location - range.upperBound))
        return (moving + passed).utf16.starts(with: passed.utf16)
    }

    private func onlyText(in source: NSString) -> String? {
        range.length == 0 ? insert : insert.isEmpty ? source.substring(with: range) : nil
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

    static func merging(_ mine: [Self], _ theirs: [Self], over base: String, into current: String) -> String {
        guard let first = mine.first, let last = mine.last else { return current }
        let start = theirs.prefix { $0.range.upperBound < first.range.location }.count
        let end = theirs.count - theirs.reversed().prefix { $0.range.location > last.range.upperBound }.count
        let from = start > 0 ? theirs[start - 1].range.upperBound : 0
        let to = end < theirs.count ? theirs[end].range.location : (base as NSString).length
        let merged = merging(
            mine.map { $0.moved(by: -from) }, theirs[start..<end].map { $0.moved(by: -from) },
            over: (base as NSString).substring(with: NSRange(from..<to)))
        let result = NSMutableString(string: current)
        let after = (base as NSString).length - to + theirs[end...].reduce(0) { $0 + $1.growth }
        let before = from + theirs[..<start].reduce(0) { $0 + $1.growth }
        result.replaceCharacters(in: NSRange(before..<result.length - after), with: merged)
        return result as String
    }

    var growth: Int { insert.utf16.count - range.length }

    private func moved(by distance: Int) -> Self {
        Self(range: NSRange(location: range.location + distance, length: range.length), insert: insert)
    }

    private static func merging(_ mine: [Self], _ theirs: [Self], over text: String) -> String {
        let source = text as NSString
        let shared = mine.filter(theirs.contains)
        let typed = joiningNeighbours(mine.filter { !shared.contains($0) }, in: text)
        let others = theirs.filter { !shared.contains($0) }
        let mine = typed.map { $0.narrowed(besides: others, in: source) } + shared
        let theirs = others.map { $0.narrowed(besides: typed, in: source) }
        let mineAt = Dictionary(mine.map { ($0.range.location, $0) }, uniquingKeysWith: { first, _ in first })
        let theirsAt = Dictionary(theirs.map { ($0.range.location, $0) }, uniquingKeysWith: { first, _ in first })
        let bounds = Set((mine + theirs).flatMap { [$0.range.location, $0.range.upperBound] } + [0, source.length]).sorted()
        var result = ""
        var removedUpTo = 0
        var lastEdit: Self?

        func removed(around edit: Self) -> NSRange {
            (mine + theirs).filter { $0.overlaps(edit) }.map(\.range).reduce(edit.range, NSUnionRange)
        }
        func separators(before edit: Self) -> String {
            let start = removed(around: edit).location
            let text = source.substring(with: NSRange(start..<edit.range.location))
            return String(text.reversed().prefix(while: \.isBetweenWords).reversed())
        }
        func separators(after edit: Self) -> String {
            let end = removed(around: edit).upperBound
            return String(source.substring(with: NSRange(edit.range.upperBound..<end)).prefix(while: \.isBetweenWords))
        }
        func append(_ piece: String, from edit: Self? = nil) {
            guard !piece.isEmpty else { return }
            if edit != nil || lastEdit != nil, let last = result.last, let first = piece.first, last.isInWord, first.isInWord {
                let removed = [edit.map(separators(before:)), lastEdit.map(separators(after:)), lastEdit.map(separators(before:))]
                result += removed.compactMap(\.self).first { !$0.isEmpty } ?? (edit != nil && lastEdit != nil ? " " : "")
            }
            result += piece
            lastEdit = edit
        }
        for (start, end) in zip(bounds, bounds.dropFirst() + [source.length]) {
            let pair = [mineAt[start], theirsAt[start]].compactMap(\.self)
            for edit in inOrder(pair) {
                append(start < removedUpTo ? edit.leadingWithItsSpace(after: result.last, in: source) : edit.insert, from: edit)
            }
            removedUpTo = pair.reduce(removedUpTo) { max($0, $1.range.upperBound) }
            if start >= removedUpTo, end > start {
                append(source.substring(with: NSRange(location: start, length: end - start)))
            }
        }
        return result
    }

    private static func inOrder(_ pair: [Self]) -> [Self] {
        guard pair.count == 2 else { return pair }
        if pair[0].repeats(pair[1]) { return [pair[0]] }
        if pair[1].repeats(pair[0]) { return [pair[1]] }
        return pair[0].comes(before: pair[1]) ? pair : pair.reversed()
    }

    private func repeats(_ other: Self) -> Bool {
        guard range == other.range, !other.insert.isEmpty else { return false }
        let words = insert.words
        let others = other.insert.words
        return words.starts(with: others, by: RectoTextStorage.hasSameUTF16)
            || words.reversed().starts(with: others.reversed(), by: RectoTextStorage.hasSameUTF16)
    }

    private func leadingWithItsSpace(after last: Character?, in source: NSString) -> String {
        guard range.length == 0, let space = insert.last, space.isWhitespace, last?.isWhitespace == false,
              source.substring(with: NSRange(location: range.location - 1, length: 1)) == String(space) else { return insert }
        return String(space) + insert.dropLast()
    }

    private func narrowed(besides others: [Self], in source: NSString) -> Self {
        guard others.contains(where: overlaps) else { return self }
        let old = Array(source.substring(with: range))
        let new = Array(insert)
        func isSame(_ lhs: Character, _ rhs: Character) -> Bool { RectoTextStorage.hasSameUTF16(String(lhs), String(rhs)) }
        let start = zip(old, new).prefix(while: isSame).count
        let end = min(
            zip(old.reversed(), new.reversed()).prefix(while: isSame).count, min(old.count, new.count) - start)
        let removed = old[start..<(old.count - end)]
        let added = new[start..<(new.count - end)]
        guard !(removed + added).contains(where: \.isInWord) else { return self }
        let narrow = Self(
            range: NSRange(location: range.location + String(old[..<start]).utf16.count, length: String(removed).utf16.count),
            insert: String(added))
        return others.contains(where: narrow.overlaps) ? self : narrow
    }

    private func comes(before other: Self) -> Bool {
        let isInsertion = range.length == 0
        guard isInsertion == (other.range.length == 0) else { return isInsertion }
        return insert.first.spacing < other.insert.first.spacing || insert.last.spacing > other.insert.last.spacing
    }

    static func words(from old: String, to new: String) -> [Self] {
        var (old, new) = (old, new)
        old.makeContiguousUTF8()
        new.makeContiguousUTF8()
        return betweenSharedPassages(old[...], new[...]).flatMap { piece in
            let middle = changedMiddle(of: piece.old, and: piece.new)
            let oldWords = String(middle.old).words
            let newWords = String(middle.new).words
            var word = 0
            var location = middle.old.startIndex.utf16Offset(in: old)
            return changes(from: oldWords, to: newWords).map { words in
                location += oldWords[word..<words.old.lowerBound].reduce(0) { $0 + $1.utf16.count }
                let length = oldWords[words.old].reduce(0) { $0 + $1.utf16.count }
                defer {
                    location += length
                    word = words.old.upperBound
                }
                return Self(range: NSRange(location: location, length: length), insert: newWords[words.new].joined())
            }
        }
    }

    private typealias Span = (old: Range<Int>, new: Range<Int>)
    private typealias Point = (old: Int, new: Int)
    private typealias Texts = (old: Substring, new: Substring)
    private static let passageSpacing = 4_000
    private static let passageLength = 120
    private static let longestPath = 400
    private static let sharedRun = 8

    private static func changedMiddle(of old: Substring, and new: Substring) -> Texts {
        var start = shared(old, new, isPrefix: true)
        while !old.endsWord(before: old.utf8Index(start)) || !new.endsWord(before: new.utf8Index(start)) { start -= 1 }
        let (old, new) = (old[old.utf8Index(start)...], new[new.utf8Index(start)...])
        var end = shared(old, new, isPrefix: false)
        while !old.startsWord(at: old.utf8Index(fromEnd: end)) || !new.startsWord(at: new.utf8Index(fromEnd: end)) { end -= 1 }
        return (old[..<old.utf8Index(fromEnd: end)], new[..<new.utf8Index(fromEnd: end)])
    }

    private static func shared(_ old: Substring, _ new: Substring, isPrefix: Bool) -> Int {
        old.utf8.withContiguousStorageIfAvailable { old in
            new.utf8.withContiguousStorageIfAvailable { new in
                var same = 0
                var most = min(old.count, new.count)
                while same < most {
                    let next = (same + most + 1) / 2
                    let start = isPrefix ? (same, same) : (old.count - next, new.count - next)
                    if memcmp(old.baseAddress! + start.0, new.baseAddress! + start.1, next - same) == 0 {
                        same = next
                    } else {
                        most = next - 1
                    }
                }
                return same
            }
        }.flatMap(\.self) ?? 0
    }

    private static func betweenSharedPassages(_ wholeOld: Substring, _ wholeNew: Substring) -> [Texts] {
        var (old, new) = changedMiddle(of: wholeOld, and: wholeNew)
        let passages = stride(from: passageSpacing, to: old.utf8.count - passageLength, by: passageSpacing)
            .compactMap { offset -> (old: Range<Int>, new: Range<Int>)? in
                let sample = String(old[old.utf8Index(offset)..<old.utf8Index(offset + passageLength)]).words
                let passage = sample.dropFirst().drop { $0.first?.isBetweenWords == true }.dropLast().joined()
                guard let oldPlace = old.onlyPlace(of: passage), let newPlace = new.onlyPlace(of: passage) else { return nil }
                return (oldPlace, newPlace)
            }
        let shared = longestRise(passages.map(\.new.lowerBound)).map { index in
            let passage = passages[index]
            return (
                old: old.utf8Index(passage.old.lowerBound)..<old.utf8Index(passage.old.upperBound),
                new: new.utf8Index(passage.new.lowerBound)..<new.utf8Index(passage.new.upperBound))
        }
        var pieces: [Texts] = []
        for passage in shared where old.startIndex <= passage.old.lowerBound && new.startIndex <= passage.new.lowerBound {
            pieces.append((old[..<passage.old.lowerBound], new[..<passage.new.lowerBound]))
            old = old[passage.old.upperBound...]
            new = new[passage.new.upperBound...]
        }
        return pieces + [(old, new)]
    }

    private static func identifiers(_ old: [String], _ new: [String]) -> (old: [Int], new: [Int]) {
        var known: [NSString: Int] = [:]
        func identifier(_ text: String) -> Int {
            let next = known.count
            guard let identifier = known.updateValue(next, forKey: text as NSString) else { return next }
            known[text as NSString] = identifier
            return identifier
        }
        return (old.map(identifier), new.map(identifier))
    }

    private static func changes(from oldWords: [String], to newWords: [String]) -> [Span] {
        let (old, new) = identifiers(oldWords, newWords)
        func followingWords(_ words: [String], _ ids: [Int]) -> [Int] {
            var word = 0
            return zip(words, ids).map { text, id in
                guard text.first?.isBetweenWords == true else {
                    word = id + 1
                    return id
                }
                return id + word * (old.count + new.count)
            }
        }
        return changes(from: followingWords(oldWords, old), to: followingWords(newWords, new)).flatMap { span in
            changes(from: Array(old[span.old]), to: Array(new[span.new])).map { inner in
                let start: Point = (span.old.lowerBound, span.new.lowerBound)
                return (
                    inner.old.lowerBound + start.old..<inner.old.upperBound + start.old,
                    inner.new.lowerBound + start.new..<inner.new.upperBound + start.new)
            }
        }
    }

    private static func changes(from old: [Int], to new: [Int]) -> [Span] {
        var partners = [Int?](repeating: nil, count: old.count)
        var pending: [(span: Span, mayShareRuns: Bool)] = [((old.indices, new.indices), true)]
        while let next = pending.popLast() {
            var span = next.span
            while let first = span.old.first, let other = span.new.first, old[first] == new[other] {
                partners[first] = other
                span = (span.old.dropFirst(), span.new.dropFirst())
            }
            while let last = span.old.last, let other = span.new.last, old[last] == new[other] {
                partners[last] = other
                span = (span.old.dropLast(), span.new.dropLast())
            }
            guard !span.old.isEmpty, !span.new.isEmpty else { continue }
            let path = shortestPath(old, new, in: span)
            let isWhole = path.end == (span.old.upperBound, span.new.upperBound)
            var anchors: [Point] = []
            if !isWhole, next.mayShareRuns {
                anchors = sharedOnce(old, new, in: span, length: sharedRun)
                if anchors.isEmpty { anchors = sharedOnce(old, new, in: span, length: 1) }
            }
            for pair in anchors.isEmpty ? path.shared : anchors { partners[pair.old] = pair.new }
            var from: Point = anchors.isEmpty ? path.end : (span.old.lowerBound, span.new.lowerBound)
            for next in anchors + [(span.old.upperBound, span.new.upperBound)] {
                pending.append(((from.old..<next.old, from.new..<next.new), !anchors.isEmpty))
                from = (next.old + 1, next.new + 1)
            }
        }

        var found: [Span] = []
        var at: Point = (0, 0)
        while at.old < old.count || at.new < new.count {
            let from = at
            while at.old < old.count, partners[at.old] == nil { at.old += 1 }
            at.new = at.old < old.count ? partners[at.old] ?? new.count : new.count
            if at != from { found.append((from.old..<at.old, from.new..<at.new)) }
            if at.old < old.count { at = (at.old + 1, at.new + 1) }
        }
        return found
    }

    private static func sharedOnce(_ old: [Int], _ new: [Int], in span: Span, length: Int) -> [Point] {
        func places(_ ids: [Int], _ range: Range<Int>) -> [ArraySlice<Int>: Int?] {
            Dictionary(range.dropLast(length - 1).map { (ids[$0..<$0 + length], $0) }, uniquingKeysWith: { _, _ in nil })
        }
        let newPlaces = places(new, span.new)
        let pairs = places(old, span.old).compactMap { run, place -> Point? in
            guard let place, let other = newPlaces[run] ?? nil else { return nil }
            return (place, other)
        }.sorted { $0.old < $1.old }
        return longestRise(pairs.map(\.new)).map { pairs[$0] }
    }

    private static func longestRise(_ values: [Int]) -> [Int] {
        var previous: [Int?] = []
        var ends: [Int] = []
        for (index, value) in values.enumerated() {
            var low = 0
            var high = ends.count
            while low < high {
                let middle = (low + high) / 2
                if values[ends[middle]] < value { low = middle + 1 } else { high = middle }
            }
            previous.append(low > 0 ? ends[low - 1] : nil)
            if low < ends.count { ends[low] = index } else { ends.append(index) }
        }
        var rise: [Int] = []
        var next = ends.last
        while let index = next {
            rise.append(index)
            next = previous[index]
        }
        return rise.reversed()
    }

    private static func shortestPath(_ old: [Int], _ new: [Int], in span: Span) -> (shared: [Point], end: Point) {
        let limit = min(span.old.count + span.new.count, longestPath)
        let zero = limit + 1
        var reached = [Int](repeating: 0, count: 2 * limit + 3)
        var steps: [[Int]] = []
        var end: Point = (0, 0)
        search: for step in 0...limit {
            steps.append(Array(reached[(zero - step - 1)...(zero + step + 1)]))
            for diagonal in stride(from: -step, through: step, by: 2) {
                let isInsertion = diagonal == -step
                    || diagonal != step && reached[zero + diagonal - 1] < reached[zero + diagonal + 1]
                var x = isInsertion ? reached[zero + diagonal + 1] : reached[zero + diagonal - 1] + 1
                while x < span.old.count, x - diagonal < span.new.count,
                      old[span.old.lowerBound + x] == new[span.new.lowerBound + x - diagonal] { x += 1 }
                reached[zero + diagonal] = x
                let y = x - diagonal
                guard x <= span.old.count, y <= span.new.count else { continue }
                if step == limit || (x, y) == (span.old.count, span.new.count), x + y > end.old + end.new { end = (x, y) }
                if end == (span.old.count, span.new.count) { break search }
            }
        }
        var shared: [Point] = []
        var at = end
        for step in steps.indices.reversed() {
            let diagonal = at.old - at.new
            func x(_ diagonal: Int) -> Int { steps[step][diagonal + step + 1] }
            let isInsertion = diagonal == -step || diagonal != step && x(diagonal - 1) < x(diagonal + 1)
            let from = isInsertion ? x(diagonal + 1) : x(diagonal - 1)
            let start = isInsertion ? from : from + 1
            while at.old > start {
                at = (at.old - 1, at.new - 1)
                shared.append((span.old.lowerBound + at.old, span.new.lowerBound + at.new))
            }
            at = isInsertion ? (from, at.new - 1) : (from, at.new)
        }
        return (shared, (span.old.lowerBound + end.old, span.new.lowerBound + end.new))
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

private extension Substring {
    func utf8Index(_ offset: Int) -> Index { utf8.index(startIndex, offsetBy: offset) }
    func utf8Index(fromEnd offset: Int) -> Index { utf8.index(endIndex, offsetBy: -offset) }

    func endsWord(before index: Index) -> Bool {
        guard index > startIndex else { return true }
        return isWhole(at: index) && !self[self.index(before: index)].continuesWord
    }

    func startsWord(at index: Index) -> Bool {
        guard index < endIndex else { return true }
        guard isWhole(at: index), !self[index].isBetweenWords else { return false }
        return !self[index].isInWord || endsWord(before: index)
    }

    private func isWhole(at index: Index) -> Bool {
        index == endIndex || self.index(before: self.index(after: index)) == index
    }

    func onlyPlace(of passage: String) -> Range<Int>? {
        let passage = Array(passage.utf8)
        guard !passage.isEmpty else { return nil }
        let first = utf8.withContiguousStorageIfAvailable { text -> Int? in
            guard let start = text.baseAddress, let found = memmem(start, text.count, passage, passage.count) else { return nil }
            let first = UnsafeRawPointer(start).distance(to: found)
            return memmem(start + first + 1, text.count - first - 1, passage, passage.count) == nil ? first : nil
        }
        return first.flatMap(\.self).map { $0..<$0 + passage.count }
    }
}

private extension Character {
    var isBetweenWords: Bool { isWhitespace || isPunctuation && self != "_" || isASCII && !isInWord }

    var continuesWord: Bool { isInWord || "'’".contains(self) }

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
