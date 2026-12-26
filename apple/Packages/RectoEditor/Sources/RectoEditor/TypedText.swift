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
            let typed = TextEdit.words(from: shown, to: edited)
            let mine = TextEdit.applying(
                known.filter { change in !typed.contains { $0.overlaps(change) } } + typed, to: shown)
            guard !theirs.isEmpty else { return mine }
            return TextEdit.merging(TextEdit.words(from: base, to: mine), theirs, over: base as NSString, into: current)
        }
    }
}

extension NSRange {
    public func carried(from old: String, to new: String) -> NSRange? {
        let source = old as NSString
        let target = new as NSString
        guard location >= 0, upperBound <= source.length else { return nil }
        let selected = source.substring(with: self)
        let words = selected.words
        let leading = words.prefix { $0.isSpace }.utf16Count
        let trailing = leading == length ? 0 : words.reversed().prefix { $0.isSpace }.utf16Count
        let core = NSRange(location: location + leading, length: length - leading - trailing)
        let firstWord = NSRange(location: core.location, length: words.first { !$0.isSpace }?.utf16.count ?? 0)
        let lastLength = words.last { !$0.isSpace }?.utf16.count ?? 0
        let lastWord = NSRange(location: core.upperBound - lastLength, length: lastLength)

        var moved = self
        for edit in TextEdit.words(from: old, to: new) {
            if edit.range.location >= core.upperBound {
                guard !edit.couldBe(beyond: lastWord, in: source) else { return nil }
                break
            }
            guard edit.range.upperBound <= core.location, !edit.couldBe(beyond: firstWord, in: source) else { return nil }
            moved.location += edit.growth
        }
        guard moved.location >= 0, moved.upperBound <= target.length,
              RectoTextStorage.hasSameUTF16(target.substring(with: moved), selected),
              zip([location, upperBound], [moved.location, moved.upperBound]).allSatisfy({ before, after in
                  let index = String.Index(utf16Offset: after, in: new)
                  return new[...].isWhole(at: index) && (new[...].isBetweenTokens(index)
                      || !old[...].isBetweenTokens(String.Index(utf16Offset: before, in: old)))
              })
        else { return nil }
        return moved
    }
}

private struct TextEdit: Equatable {
    var range: NSRange
    var insert: String

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.range == rhs.range && RectoTextStorage.hasSameUTF16(lhs.insert, rhs.insert)
    }

    var growth: Int { insert.utf16.count - range.length }

    func overlaps(_ other: Self) -> Bool {
        range.location < other.range.upperBound && range.upperBound > other.range.location
    }

    func couldBe(beyond word: NSRange, in source: NSString) -> Bool {
        guard word.length > 0, range.length == 0 || insert.isEmpty else { return false }
        let moving = (range.length == 0 ? insert : source.substring(with: range)) as NSString
        let isBefore = range.location <= word.location
        let passed = isBefore ? NSRange(range.upperBound..<word.upperBound) : NSRange(word.location..<range.location)
        let length = min(moving.length, passed.length)
        guard RectoTextStorage.hasSameUTF16(
            isBefore ? moving.substring(to: length) : moving.substring(from: moving.length - length),
            source.substring(with: NSRange(location: isBefore ? passed.location : passed.upperBound - length, length: length)))
        else { return false }
        let words = source.substring(with: passed).words
        let moved = (moving as String).words
        return isBefore ? (moved + words).starts(with: words) : (words + moved).reversed().starts(with: words.reversed())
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
}

extension TextEdit {
    private struct Region {
        var range: NSRange
        var mine: [TextEdit] = []
        var theirs: [TextEdit] = []

        init(_ edit: TextEdit, isMine: Bool) {
            range = edit.range
            add(edit, isMine: isMine)
        }

        mutating func add(_ edit: TextEdit, isMine: Bool) {
            range = NSUnionRange(range, edit.range)
            if isMine { mine.append(edit) } else { theirs.append(edit) }
        }

        func collides(with edit: TextEdit, isMine: Bool, over base: NSString) -> Bool {
            if edit.range.location < range.upperBound || edit.range == range { return true }
            let others = (isMine ? theirs : mine).map(\.insert)
            guard (others + [edit.insert]).reduce(0, { $0 + $1.utf8.count }) < longestShared,
                  base.substring(with: NSRange(range.upperBound..<edit.range.location)).allSatisfy(\.isBetweenWords)
            else { return false }
            let added = Set(others.flatMap(\.words).filter(\.isWord))
            return edit.insert.words.contains(where: added.contains)
        }
    }

    static func merging(_ mine: [Self], _ theirs: [Self], over base: NSString, into current: String) -> String {
        guard let first = mine.first, let last = mine.last else { return current }
        let start = max(0, theirs.prefix { $0.range.upperBound < first.range.location }.count - 1)
        let end = min(theirs.count, theirs.count - theirs.reversed().prefix { $0.range.location > last.range.upperBound }.count + 1)
        let near = theirs[start..<end]
        let edits = (near.map { ($0, false) } + mine.map { ($0, true) }).sorted {
            ($0.0.range.location, $0.0.range.length, $0.1 ? 1 : 0) < ($1.0.range.location, $1.0.range.length, $1.1 ? 1 : 0)
        }
        var regions: [Region] = []
        for (edit, isMine) in edits {
            if let last = regions.last, last.collides(with: edit, isMine: isMine, over: base) {
                regions[regions.count - 1].add(edit, isMine: isMine)
            } else {
                regions.append(Region(edit, isMine: isMine))
            }
        }
        let result = NSMutableString(string: current)
        var shift = theirs[..<end].reduce(0) { $0 + $1.growth }
        for region in regions.reversed() {
            let growth = region.theirs.reduce(0) { $0 + $1.growth }
            shift -= growth
            guard region.mine != region.theirs, !region.mine.isEmpty else { continue }
            let range = NSRange(location: region.range.location + shift, length: region.range.length + growth)
            var text = region.theirs.isEmpty ? region.mine[0].insert : both(
                written(region.theirs, besides: region.mine, in: region.range, of: base),
                written(region.mine, besides: region.theirs, in: region.range, of: base),
                areInserted: region.range.length == 0)
            let isBeside = !text.isEmpty && near.contains {
                $0.range.upperBound == region.range.location || $0.range.location == region.range.upperBound
            }
            if isBeside || !region.theirs.isEmpty {
                let before = result.substring(to: range.location).suffix(1)
                let after = result.substring(from: range.upperBound).prefix(1)
                text = String(joined(joined(String(before), text), String(after)).dropFirst(before.count).dropLast(after.count))
            }
            result.replaceCharacters(in: range, with: text)
        }
        return result as String
    }

    private static func written(_ edits: [Self], besides others: [Self], in range: NSRange, of base: NSString) -> String {
        var written = ""
        var separators = ""
        func pass(_ part: Range<Int>, isRemoved: Bool) {
            let text = base.substring(with: NSRange(part))
            guard isRemoved else { return separators += text }
            let ending = String(text.reversed().prefix(while: \.isBetweenWords).reversed())
            if ending.utf16.count < part.count {
                separators = ""
                while written.last?.isWhitespace == true { written.removeLast() }
            }
            if written.last?.isBetweenWords == false { separators += ending }
        }
        var at = range.location
        for edit in edits + [Self(range: NSRange(location: range.upperBound, length: 0), insert: "")] {
            for other in others where other.range.length > 0 && other.range.upperBound > at && other.range.location < edit.range.location {
                if other.range.location > at { pass(at..<other.range.location, isRemoved: false) }
                let end = min(other.range.upperBound, edit.range.location)
                pass(max(at, other.range.location)..<end, isRemoved: true)
                at = end
            }
            if at < edit.range.location { pass(at..<edit.range.location, isRemoved: false) }
            if !edit.insert.isEmpty {
                written += separators + edit.insert
                separators = ""
            }
            at = max(at, edit.range.upperBound)
        }
        return written + separators
    }

    private static func both(_ theirs: String, _ mine: String, areInserted: Bool) -> String {
        func inOrder(_ theirs: String, _ mine: String) -> String {
            let isMineFirst = (mine.first.spacing, -mine.last.spacing) < (theirs.first.spacing, -theirs.last.spacing)
            return isMineFirst ? joined(mine, theirs) : joined(theirs, mine)
        }
        guard theirs.utf8.count + mine.utf8.count < longestShared else { return inOrder(theirs, mine) }
        let edits = words(from: theirs, to: mine)
        let source = theirs as NSString
        let removed = edits.flatMap { source.substring(with: $0.range).words.filter(\.isWord) }
        let theirCount = theirs.words.count(where: \.isWord)
        let shared = theirCount - removed.count
        if areInserted, shared * 3 < min(theirCount, mine.words.count(where: \.isWord)) { return inOrder(theirs, mine) }

        var there = Dictionary(removed.map { ($0, 1) }, uniquingKeysWith: +)
        return applying(edits.map { edit in
            var added = ""
            for word in edit.insert.words {
                guard word.isWord, let count = there[word], count > 0 else { added += word; continue }
                there[word] = count - 1
                while added.last?.isWhitespace == true { added.removeLast() }
            }
            return Self(range: edit.range, insert: inOrder(source.substring(with: edit.range), added))
        }, to: theirs)
    }

    private static func joined(_ first: String, _ second: String) -> String {
        first + (first.last?.takesSpaces == true && second.first?.takesSpaces == true ? " " : "") + second
    }
}

extension TextEdit {
    private typealias Point = (old: Int, new: Int)
    private typealias Texts = (old: Substring, new: Substring)
    private static let passageSpacing = 4_000
    private static let passageLength = 120
    private static let longestShared = 10_000
    private static let mostWords = 1_000

    static func words(from old: String, to new: String) -> [Self] {
        var (old, new) = (old, new)
        old.makeContiguousUTF8()
        new.makeContiguousUTF8()
        return betweenSharedPassages(changedMiddle(of: old[...], and: new[...])).flatMap { piece in
            let middle = changedMiddle(of: piece.old, and: piece.new)
            return edits(from: middle.old.words, to: middle.new.words, at: middle.old.startIndex.utf16Offset(in: old))
        }
    }

    private static func edits(from old: [String], to new: [String], at start: Int) -> [Self] {
        guard !old.isEmpty || !new.isEmpty else { return [] }
        let offsets = old.reduce(into: [start]) { $0.append($0[$0.count - 1] + $1.utf16.count) }
        let oldWords = old.indices.filter { old[$0].isWord }
        let newWords = new.indices.filter { new[$0].isWord }
        var known: [NSString: Int] = [:]
        func identifier(_ word: String) -> Int {
            let next = known.count
            guard let identifier = known.updateValue(next, forKey: word as NSString) else { return next }
            known[word as NSString] = identifier
            return identifier
        }
        let kept = matches(oldWords.map { identifier(old[$0]) }, newWords.map { identifier(new[$0]) })
        var edits: [Self] = []
        var from: Point = (0, 0)
        for next in kept.map({ (oldWords[$0.old], newWords[$0.new]) }) + [(old.count, new.count)] {
            var removed = from.old..<next.0
            var added = from.new..<next.1
            while let first = removed.first, let other = added.first, old[first].isExactly(new[other]) {
                (removed, added) = (removed.dropFirst(), added.dropFirst())
            }
            while let last = removed.last, let other = added.last, old[last].isExactly(new[other]) {
                (removed, added) = (removed.dropLast(), added.dropLast())
            }
            from = (next.0 + 1, next.1 + 1)
            if added.count == 1, new[added.lowerBound].isWord, removed.count > 1,
               new[added.lowerBound].isExactly(old[removed].filter(\.isWord).joined()) {
                edits += removed.filter { !old[$0].isWord }.map {
                    Self(range: NSRange(offsets[$0]..<offsets[$0 + 1]), insert: "")
                }
            } else if !removed.isEmpty || !added.isEmpty {
                edits.append(Self(
                    range: NSRange(offsets[removed.lowerBound]..<offsets[removed.upperBound]), insert: new[added].joined()))
            }
        }
        return edits
    }

    private static func matches(_ old: [Int], _ new: [Int]) -> [Point] {
        var next: Point = (0, 0)
        return matches(old[...], new[...], splits: 3).map { match in
            var match = match
            if match.new == next.new, old[next.old] == old[match.old] { match.old = next.old }
            if match.old == next.old, new[next.new] == new[match.new] { match.new = next.new }
            next = (match.old + 1, match.new + 1)
            return match
        }
    }

    private static func matches(_ old: ArraySlice<Int>, _ new: ArraySlice<Int>, splits: Int) -> [Point] {
        var (old, new) = (old, new)
        var before: [Point] = []
        while let first = old.first, first == new.first {
            before.append((old.startIndex, new.startIndex))
            (old, new) = (old.dropFirst(), new.dropFirst())
        }
        var after: [Point] = []
        while let last = old.last, last == new.last {
            (old, new) = (old.dropLast(), new.dropLast())
            after.append((old.endIndex, new.endIndex))
        }
        guard !old.isEmpty, !new.isEmpty else { return before + after.reversed() }
        if old.count + new.count <= mostWords {
            var removed: Set<Int> = []
            var added: Set<Int> = []
            for change in Array(new).difference(from: Array(old)) {
                switch change {
                case .remove(let offset, _, _): removed.insert(old.startIndex + offset)
                case .insert(let offset, _, _): added.insert(new.startIndex + offset)
                }
            }
            return before + zip(old.indices.filter { !removed.contains($0) }, new.indices.filter { !added.contains($0) })
                .map { ($0, $1) } + after.reversed()
        }
        guard splits > 0, let anchors = [8, 4, 1].lazy.map({ sharedOnce(old, new, length: $0) }).first(where: { !$0.isEmpty })
        else { return before + after.reversed() }
        var found = before
        var from: Point = (old.startIndex, new.startIndex)
        for anchor in anchors {
            found += matches(old[from.old..<anchor.old], new[from.new..<anchor.new], splits: splits - 1) + [anchor]
            from = (anchor.old + 1, anchor.new + 1)
        }
        return found + matches(old[from.old...], new[from.new...], splits: splits - 1) + after.reversed()
    }

    private static func sharedOnce(_ old: ArraySlice<Int>, _ new: ArraySlice<Int>, length: Int) -> [Point] {
        func places(_ words: ArraySlice<Int>) -> [ArraySlice<Int>: Int?] {
            Dictionary(words.indices.dropLast(length - 1).map { (words[$0..<$0 + length], $0) }, uniquingKeysWith: { _, _ in nil })
        }
        let newPlaces = places(new)
        let pairs = places(old).compactMap { run, place -> Point? in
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

    private static func changedMiddle(of old: Substring, and new: Substring) -> Texts {
        var start = shared(old, new, isPrefix: true)
        while !old.isBetweenTokens(old.utf8Index(start)) || !new.isBetweenTokens(new.utf8Index(start)) { start -= 1 }
        let (old, new) = (old[old.utf8Index(start)...], new[new.utf8Index(start)...])
        var end = shared(old, new, isPrefix: false)
        while !old.isBetweenTokens(old.utf8Index(old.utf8.count - end))
            || !new.isBetweenTokens(new.utf8Index(new.utf8.count - end)) { end -= 1 }
        return (old[..<old.utf8Index(old.utf8.count - end)], new[..<new.utf8Index(new.utf8.count - end)])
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

    private static func betweenSharedPassages(_ texts: Texts) -> [Texts] {
        var (old, new) = texts
        let passages = stride(from: passageSpacing, to: old.utf8.count - passageLength, by: passageSpacing)
            .compactMap { offset -> (old: Range<String.Index>, new: Range<String.Index>)? in
                let sample = (offset..<offset + passageLength).map(old.utf8Index)
                guard let start = sample.first(where: old.isBetweenTokens),
                      let end = sample.last(where: old.isBetweenTokens), start < end else { return nil }
                let passage = Array(old.utf8[start..<end])
                guard old.onlyPlace(of: passage) != nil, let place = new.onlyPlace(of: passage),
                      new.isBetweenTokens(place.lowerBound), new.isBetweenTokens(place.upperBound) else { return nil }
                return (start..<end, place)
            }
        var pieces: [Texts] = []
        for index in longestRise(passages.map { $0.new.lowerBound.utf16Offset(in: new.base) }) {
            let passage = passages[index]
            guard new.startIndex <= passage.new.lowerBound else { continue }
            pieces.append((old[..<passage.old.lowerBound], new[..<passage.new.lowerBound]))
            old = old[passage.old.upperBound...]
            new = new[passage.new.upperBound...]
        }
        return pieces + [(old, new)]
    }
}

private extension StringProtocol {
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

private extension String {
    var isWord: Bool { first?.isBetweenWords == false }
    var isSpace: Bool { first?.isWhitespace == true }

    func isExactly(_ other: String) -> Bool { utf8.elementsEqual(other.utf8) }
}

private extension Sequence<String> {
    var utf16Count: Int { reduce(0) { $0 + $1.utf16.count } }
}

private extension Substring {
    func utf8Index(_ offset: Int) -> Index { utf8.index(startIndex, offsetBy: offset) }

    func isWhole(at index: Index) -> Bool {
        index == endIndex || self.index(before: self.index(after: index)) == index
    }

    func isBetweenTokens(_ index: Index) -> Bool {
        guard index > startIndex, index < endIndex else { return true }
        guard isWhole(at: index) else { return false }
        let before = self[..<index].suffix(2)
        let after = self[index...].prefix(2)
        guard let last = before.last, let next = after.first else { return true }
        if last.isInWord, next.isInWord { return false }
        if last.isInWord, "'’".contains(next) { return after.count < 2 || after.last?.isInWord == false }
        if next.isInWord, "'’".contains(last) { return before.count < 2 || before.first?.isInWord == false }
        return true
    }

    func onlyPlace(of passage: [UInt8]) -> Range<Index>? {
        let first = utf8.withContiguousStorageIfAvailable { text -> Int? in
            guard let start = text.baseAddress, let found = memmem(start, text.count, passage, passage.count) else { return nil }
            let first = UnsafeRawPointer(start).distance(to: found)
            return memmem(start + first + 1, text.count - first - 1, passage, passage.count) == nil ? first : nil
        }
        return first.flatMap(\.self).map { utf8Index($0)..<utf8Index($0 + passage.count) }
    }
}

private extension Character {
    var isBetweenWords: Bool { isWhitespace || isPunctuation && self != "_" || isASCII && !isInWord }

    var isInWord: Bool { (isLetter || isNumber || self == "_") && !isWrittenWithoutSpaces }

    var takesSpaces: Bool { !isBetweenWords && !isWrittenWithoutSpaces }

    private var isWrittenWithoutSpaces: Bool {
        unicodeScalars.first.map { scalar in Self.writtenWithoutSpaces.contains { $0.contains(scalar.value) } } ?? false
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
