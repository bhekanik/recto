import Foundation
import Testing
@testable import RectoEditor

@Suite("Text typed over a draft that changed")
struct TypedTextTests {
    struct Merge: Sendable, CustomTestStringConvertible {
        let base: String
        let typed: String
        let web: String
        let expected: String
        var testDescription: String { "\(base.debugDescription) → \(expected.debugDescription)" }
    }

    @Test("a merge adds no character that nobody wrote and repeats no word", arguments: [
        Merge(base: "foo()bar", typed: "foo)bar", web: "foo(bar", expected: "foobar"),
        Merge(base: "foo->bar", typed: "foo>bar", web: "foo-bar", expected: "foobar"),
        Merge(base: "|a|b|", typed: "|x|b|", web: "|b|", expected: "|x|b|"),
        Merge(base: "foo-bar", typed: "bar", web: "baz-bar", expected: "baz-bar"),
        Merge(base: "foo.bar", typed: "bar", web: "baz.bar", expected: "baz.bar"),
        Merge(base: "foo*bar*baz", typed: "foobar*baz", web: "foo*barbaz", expected: "foobarbaz"),
        Merge(base: "foo-bar", typed: "foobar", web: "foo-baz", expected: "foobaz"),
        Merge(base: "one two three", typed: "one BIG three", web: "one three", expected: "one BIG three"),
        Merge(base: "A small plan.", typed: "A tiny plan.", web: "A little plan.", expected: "A little tiny plan."),
        Merge(base: "A small plan.", typed: "A tiny plan.", web: "A tiny plan.", expected: "A tiny plan."),
        Merge(
            base: "Keep. Very wordy sentence. End.", typed: "Keep. Very really wordy sentence. End.",
            web: "Keep. Brief. End.", expected: "Keep. Brief really. End."),
        Merge(
            base: "Keep. Very wordy. End.", typed: "Keep. Very wordy. End.\nNew line.",
            web: "Keep. Wordy. End.\n", expected: "Keep. Wordy. End.\nNew line."),
        Merge(base: "Hi 👋 there", typed: "Hi 👋🏽 there", web: "Hi 👋 here", expected: "Hi 👋🏽 here"),
        Merge(
            base: "A small plan here.", typed: "The tiny big plan here.", web: "A tiny plan here.",
            expected: "The tiny big plan here."),
        Merge(
            base: "A small plan here.", typed: "The tiny plan here.", web: "A tiny big plan here.",
            expected: "The tiny big plan here."),
        Merge(base: "A small plan.", typed: "A tiny big plan.", web: "A small big plan.", expected: "A tiny big plan."),
        Merge(base: "a  b", typed: "x mid y", web: "a mid b", expected: "x mid y"),
        Merge(base: "one   two", typed: "ONE mid TWO", web: "one mid two", expected: "ONE mid TWO"),
        Merge(base: "a \tb", typed: "x mid\ty", web: "a mid\tb", expected: "x mid\ty"),
        Merge(base: "We saw  cat.", typed: "We saw a huge dog.", web: "We saw huge cat.", expected: "We saw a huge dog."),
        Merge(base: "x a f-f f-f e", typed: "x a f-X Y-Z e", web: "b a f-f Y-f e", expected: "b a f-X Y-Z e"),
        Merge(base: "one two three", typed: "P Q R S", web: "P R S", expected: "P Q R S"),
        Merge(base: "a cat", typed: "a big cat", web: "a dog", expected: "a big dog"),
        Merge(base: "a cat", typed: "a dog", web: "a big cat", expected: "a big dog"),
        Merge(base: "one two", typed: "X, two", web: "one Y", expected: "X, Y"),
        Merge(base: "foo bar", typed: "foo, bar", web: "foo big bar", expected: "foo, big bar"),
        Merge(base: "red green", typed: "big new green", web: "new big green", expected: "new big green"),
        Merge(base: "Hello there", typed: "Hello there.", web: "Hello there More", expected: "Hello there. More"),
        Merge(
            base: "One.", typed: "One.\nThis is the start.", web: "One.\nThe end is near.",
            expected: "One.\nThe end is near.\nThis is the start."),
        Merge(base: "Hi 👋 there", typed: "Hi 🎉 there", web: "Hi bye", expected: "Hi bye 🎉"),
        Merge(base: "東京", typed: "x京", web: "東y", expected: "x y"),
        Merge(base: "one\r\ntwo", typed: "one\r\nMID\r\ntwo", web: "ONE\r\ntwo", expected: "ONE\r\nMID\r\ntwo"),
    ])
    func merges(example: Merge) {
        #expect(replay(example.typed, over: example.base, onto: example.web) == example.expected)
    }

    @Test("a word at the edge of a passage that both long drafts share stays whole", arguments: [
        ("👋", "👋🏽", "🎉"), ("cafe", "cafe\u{301}", "tea"), ("word", "wording", "plan"), ("word", "reword", "plan"),
    ])
    func passageEdges(old: String, web: String, typed: String) {
        func draft(_ first: String, _ word: String, _ last: String, padding: Int) -> String {
            let start = (0..<620).map { "p\($0) " }.joined()
            return "\(first) \(start)\(String(repeating: "x", count: padding)) \(word) tail \(last) " + (0..<200).map { "s\($0) " }.joined()
        }
        for padding in [1_003] + Array(1_100...1_123) {
            let shown = draft("START", old, "END", padding: padding)
            let current = draft("WEB", web, "WEBEND", padding: padding)
            #expect((shown as NSString).range(of: " \(old) ").carried(from: shown, to: current) == nil, "padding \(padding)")
            #expect(replay(draft("START", typed, "END", padding: padding), over: shown, onto: current)
                == draft("WEB", "\(web) \(typed)", "WEBEND", padding: padding), "padding \(padding)")
        }
    }

    @Test("a long draft without words does not hold up the writer", arguments: ["--- | --- | ---\n", ".", "   \n", "👋"])
    func noWords(pattern: String) {
        let base = String(repeating: pattern, count: 100_000 / pattern.utf8.count)
        let held = (1...20).map { String(repeating: "m", count: $0) + base }
        let start = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
        let merged = RectoTextStorage.replaying(held, typedOver: base, onto: "A" + base + "Z")
        let milliseconds = Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - start) / 1_000_000
        #expect(milliseconds < 500)
        #expect(merged.allSatisfy { $0.contains("m") && $0.contains("A") && $0.hasSuffix("Z") })
    }

    @Test("a selection is lost when nobody can know which words it covers", arguments: [
        ("The very very good plan.", "very very", "The very good plan."),
        ("cat cat dog", "cat cat", "cat dog"),
        ("hey cat cat", "cat cat", "hey cat"),
        ("hey cat cat dog", "cat cat", "hey cat dog"),
        ("hey cat cat bye", "cat cat ", "hey cat bye"),
        ("We met cat, cat today.", "We met cat, cat", "We met cat today."),
        ("前東京東京後", "東京東京", "前東京後"),
        ("hi 👋 👋 bye", "👋 👋", "hi 👋 bye"),
        ("the cat cat sat", "cat ", "the cat sat"),
        ("the cat sat", "cat", "the cat cat sat"),
    ])
    func unknownSelection(old: String, selected: String, new: String) {
        #expect((old as NSString).range(of: selected).carried(from: old, to: new) == nil)
    }

    @Test("text typed in a long draft stays in its place, and the draft is there one time", arguments: Script.allCases, [1, 2])
    func longDrafts(script: Script, places: Int) {
        let base = script.draft(ofBytes: 100_000)
        let ends = [3, base.count - 4]
        let typedAt = places == 1 ? [base.count / 2] : [10, base.count - 11]
        #expect(replay(
            text(changing(base, at: typedAt, to: "mine")), over: text(base),
            onto: text(changing(base, at: ends, to: "web")))
            == text(changing(changing(base, at: ends, to: "web"), at: typedAt, to: "mine")))
    }

    @Test("20 edits held over a 100 KB draft take less than 100 ms", arguments: Script.allCases)
    func heldEditsAreQuick(script: Script) {
        let base = script.draft(ofBytes: 100_000)
        let web = text(changing(base, at: [3, base.count - 4], to: "web"))
        let held = (1...20).map { text(changing(base, at: [base.count / 2], to: String(repeating: "m", count: $0))) }
        let shown = text(base)
        let start = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
        let merged = RectoTextStorage.replaying(held, typedOver: shown, onto: web)
        let milliseconds = Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - start) / 1_000_000
        #expect(milliseconds < 100)
        #expect(merged.count == 20)
    }

    @Test("random typing over random changes keeps each word one time between its neighbours", arguments: 1...60)
    func randomMerges(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 7919)
        let script = Script.allCases[seed % Script.allCases.count]
        let base = script.draft(ofBytes: [200, 2_000, 10_000, 100_000].randomElement(using: &numbers)!, using: &numbers)
        let share = [0.002, 0.05, 0.3].randomElement(using: &numbers)!
        var mine = base
        var web = base
        var both = base
        var index = Int.random(in: 0..<5, using: &numbers)
        var change = 0
        while index < base.count {
            let isMine = Int.random(in: 0..<4, using: &numbers) == 0
            change += 1
            let marker = "\(isMine ? "mine" : "web")\(change)"
            var piece = base[index]
            switch Int.random(in: 0..<5, using: &numbers) {
            case 0: piece.gap += marker + piece.gap
            case 1: piece.word = marker + "👩🏽‍🚀"
            case 2: piece = Piece(word: "", gap: "")
            default: piece.word = marker
            }
            if isMine { mine[index] = piece } else { web[index] = piece }
            both[index] = piece
            index += 4 + Int(Double.random(in: 0..<2, using: &numbers) / share)
        }
        let merged = replay(text(mine), over: text(base), onto: text(web))
        let expected = text(both)
        #expect(merged == expected, "seed \(seed): \(firstDifference(merged, expected))")
    }

    @Test("when both sides change the same words, each new word is there one time and no other word moves", arguments: 1...300)
    func randomConflicts(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 104_729)
        let gaps = [[" "], ["-"], [" | "], [" ", ". ", "\n\n", "(", ") "]].randomElement(using: &numbers)!
        let base = (0..<12).map { Piece(word: "w\($0)", gap: gaps.randomElement(using: &numbers)!) }

        func side(_ name: String) -> (text: String, new: [(word: String, at: Int)], touched: Set<Int>) {
            var pieces = base.map { [$0] }
            var new: [(word: String, at: Int)] = []
            var touched: Set<Int> = []
            var start = Int.random(in: 0..<4, using: &numbers)
            while start < base.count {
                let removed = start..<min(base.count, start + Int.random(in: 0..<4, using: &numbers))
                let words = (0..<Int.random(in: 0..<3, using: &numbers)).map { "\(name)\(start)x\($0)" }
                let gap = base[start].gap
                removed.forEach { pieces[$0] = [] }
                pieces[start].insert(contentsOf: words.map { Piece(word: $0, gap: gap) }, at: 0)
                new += words.map { ($0, start) }
                touched.formUnion(removed)
                start = removed.upperBound + Int.random(in: 1..<6, using: &numbers)
            }
            return (text(pieces.flatMap(\.self)), new, touched)
        }
        let mine = side("m")
        let web = side("b")
        let merged = replay(mine.text, over: text(base), onto: web.text)
        let found = merged.split { !$0.isLetter && !$0.isNumber }.map(String.init)
        let context = "seed \(seed): \(text(base).debugDescription), typed \(mine.text.debugDescription), web \(web.text.debugDescription), merged \(merged.debugDescription)"

        let untouched = base.indices.filter { !mine.touched.contains($0) && !web.touched.contains($0) }
        #expect(found.filter { $0.hasPrefix("w") } == untouched.map { "w\($0)" }, "\(context)")
        #expect(found.filter { !$0.hasPrefix("w") }.sorted() == (mine.new + web.new).map(\.word).sorted(), "\(context)")
        for (word, start) in mine.new + web.new {
            guard let place = found.firstIndex(of: word) else { continue }
            let before = found[..<place].last { $0.hasPrefix("w") }
            let after = found[place...].first { $0.hasPrefix("w") }
            #expect(before == untouched.last { $0 < start }.map { "w\($0)" }, "\(word) in \(context)")
            #expect(after == untouched.first { $0 >= start }.map { "w\($0)" }, "\(word) in \(context)")
        }
    }

    @Test("a selection carried through random changes covers the same whole words", arguments: 1...400)
    func randomSelections(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 15_485_863)
        let style = Style.allCases[seed % Style.allCases.count]
        let repeats = seed % 3 == 0
        let count = seed % 40 == 0 ? 900 : Int.random(in: 2...14, using: &numbers)
        let base = (0..<count).map { Piece(word: style.word(repeats ? Int.random(in: 0..<2, using: &numbers) : $0), gap: style.gaps.randomElement(using: &numbers)!) }
        let first = Int.random(in: 0..<count, using: &numbers)
        let selected = first..<Int.random(in: first..<min(count, first + 4), using: &numbers) + 1
        var changed = base.enumerated().map { (index: Int?.some($0.offset), piece: $0.element) }
        for change in 0..<Int.random(in: 1...3, using: &numbers) {
            let at = Int.random(in: 0...changed.count, using: &numbers)
            if Bool.random(using: &numbers), at < changed.count {
                changed.removeSubrange(at..<min(changed.count, at + Int.random(in: 1...2, using: &numbers)))
            }
            if Bool.random(using: &numbers) {
                let word = style.word(repeats ? change % 2 : 5_000 + change)
                changed.insert((nil, Piece(word: word, gap: style.gaps.randomElement(using: &numbers)!)), at: min(at, changed.count))
            }
        }
        let old = text(base)
        let new = text(changed.map(\.piece))
        func range(_ pieces: ArraySlice<Piece>, in all: [Piece]) -> NSRange {
            let start = text(Array(all[..<pieces.startIndex])).utf16.count
            return NSRange(location: start, length: text(Array(pieces)).utf16.count - pieces.last!.gap.utf16.count)
        }
        let selection = range(base[selected], in: base)
        let moved = selection.carried(from: old, to: new)
        let context = "seed \(seed): \(selection) of \(old.debugDescription) in \(new.debugDescription) is \(String(describing: moved))"
        if let moved {
            guard moved.location >= 0, moved.upperBound <= new.utf16.count else {
                Issue.record("\(context)")
                return
            }
            #expect(Array((new as NSString).substring(with: moved).utf16) == Array((old as NSString).substring(with: selection).utf16), "\(context)")
            for edge in [moved.location, moved.upperBound] where edge < new.utf16.count {
                #expect((new as NSString).rangeOfComposedCharacterSequence(at: edge).location == edge, "\(context)")
            }
        }
        guard !repeats else { return }
        let place = changed.firstIndex { $0.index == selected.lowerBound }
        let isWhole = place.map { changed[$0...].prefix(selected.count).map(\.index) == selected.map { $0 } } ?? false
        #expect(moved == (isWhole ? range(changed.map(\.piece)[place!..<place! + selected.count], in: changed.map(\.piece)) : nil), "\(context)")
    }

    @Test("a random merge loses no word, repeats none and splits none", arguments: 1...600)
    func randomSharedWords(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 32_452_843)
        let style = Style.allCases[seed % Style.allCases.count]
        let count = seed % 60 == 0 ? 900 : Int.random(in: 1...10, using: &numbers)
        let base = (0..<count).map { Piece(word: style.word($0), gap: style.gaps.randomElement(using: &numbers)!) }
        let shared = (0..<count).map { _ in Int.random(in: 0..<3, using: &numbers) == 0 }

        func side(_ name: Int) -> (pieces: [Piece], removed: Set<Int>, added: Set<String>) {
            var pieces: [Piece] = []
            var removed: Set<Int> = []
            var added: Set<String> = []
            for (index, piece) in base.enumerated() {
                let change = count > 20 && index % 97 > 2 ? 9 : Int.random(in: 0..<6, using: &numbers)
                guard change < 3 else { pieces.append(piece); continue }
                var words = (0..<Int.random(in: 0..<3, using: &numbers)).map { style.word(name + index * 3 + $0) }
                if shared[index] { words.insert(style.word(20_000 + index), at: Int.random(in: 0...words.count, using: &numbers)) }
                pieces += words.map { Piece(word: $0, gap: piece.gap) }
                added.formUnion(words)
                if change == 0 { pieces.append(piece) } else { removed.insert(index) }
            }
            return (pieces, removed, added)
        }
        let mine = side(5_000)
        let web = side(10_000)
        let merged = replay(text(mine.pieces), over: text(base), onto: text(web.pieces))
        let expected = base.indices.filter { !mine.removed.contains($0) && !web.removed.contains($0) }.map { base[$0].word }
            + mine.added.union(web.added)
        let context = "seed \(seed): \(text(base).debugDescription), typed \(text(mine.pieces).debugDescription), web \(text(web.pieces).debugDescription), merged \(merged.debugDescription)"
        #expect(style.words(in: merged).sorted() == expected.sorted(), "\(context.prefix(1_500))")
    }

    enum Style: CaseIterable {
        case prose, emoji, combining, chinese, windowsLines, mixed

        var gaps: [String] {
            switch self {
            case .prose: [" ", " ", ", ", ". ", "\n\n", " (", ") ", "  "]
            case .emoji: [" ", "", "\n"]
            case .combining: [" ", ". ", "-"]
            case .chinese: ["", "", "。", "\n"]
            case .windowsLines: [" ", "\r\n", "\r\n\r\n"]
            case .mixed: [" ", "\r\n", " | "]
            }
        }

        func word(_ number: Int) -> String {
            let style: Style = self == .mixed ? [.prose, .emoji, .combining][number % 3] : self
            return switch style {
            case .prose, .windowsLines, .mixed: "w\(number)"
            case .emoji: String(UnicodeScalar(0x1F400 + number % 60)!) + String(UnicodeScalar(0x1F3FB + number / 60 % 5)!)
                + String(repeating: "\u{200D}🚀", count: number / 300)
            case .combining: "e\u{301}\(number)a\u{308}"
            case .chinese: String(UnicodeScalar(0x4E00 + number)!)
            }
        }

        func words(in text: String) -> [String] {
            switch self {
            case .emoji, .chinese: text.filter { !$0.isWhitespace && !$0.isPunctuation }.map(String.init)
            default: text.split { $0.isWhitespace || $0.isPunctuation || $0 == "|" }.map(String.init)
            }
        }
    }

    struct Piece {
        var word: String
        var gap: String
    }

    enum Script: CaseIterable {
        case prose, onePassage, chinese, emoji, table, code

        func draft(ofBytes bytes: Int) -> [Piece] {
            var numbers = SeededNumbers(state: 7)
            return draft(ofBytes: bytes, using: &numbers)
        }

        func draft(ofBytes bytes: Int, using numbers: inout SeededNumbers) -> [Piece] {
            let words = ["the", "plan", "it's", "small", "of", "tension", "design", "writes", "and", "café", "cafe\u{301}", "true"]
            let faces = ["👋", "👋🏽", "👨‍👩‍👧", "🇿🇦", "❤️", "hello", "plan", "日本"]
            let marks = ["(", ").", "_x = ", " { ", "}\n", ";\n    "]
            var pieces: [Piece] = []
            var size = 0
            while size < bytes {
                let count = pieces.count + 1
                let piece = switch self {
                case .prose: Piece(word: words.randomElement(using: &numbers)!, gap: count % 17 == 0 ? ".\n\n" : " ")
                case .onePassage: Piece(word: words.randomElement(using: &numbers)!, gap: count % 17 == 0 ? ". " : " ")
                case .chinese:
                    Piece(word: String(UnicodeScalar(0x4E00 + Int.random(in: 0..<200, using: &numbers))!), gap: "")
                case .emoji: Piece(word: faces.randomElement(using: &numbers)!, gap: count % 23 == 0 ? "\r\n" : " ")
                case .table: Piece(word: "\(Int.random(in: 0..<30, using: &numbers))", gap: count % 5 == 0 ? " |\n| " : " | ")
                case .code: Piece(word: words.randomElement(using: &numbers)!, gap: marks.randomElement(using: &numbers)!)
                }
                guard piece.word != pieces.last?.word else { continue }
                pieces.append(piece)
                size += piece.word.utf8.count + piece.gap.utf8.count
            }
            return pieces
        }
    }

    private func text(_ pieces: [Piece]) -> String { pieces.map { $0.word + $0.gap }.joined() }

    private func changing(_ pieces: [Piece], at places: [Int], to text: String) -> [Piece] {
        var pieces = pieces
        for place in places { pieces[place].word = "\(text)\(place)" }
        return pieces
    }

    private func replay(_ typed: String, over base: String, onto web: String) -> String {
        RectoTextStorage.replaying([typed], typedOver: base, onto: web)[0]
    }

    private func firstDifference(_ merged: String, _ expected: String) -> String {
        let start = zip(merged, expected).prefix { $0 == $1 }.count
        func around(_ text: String) -> String { String(text.dropFirst(max(0, start - 30)).prefix(80)).debugDescription }
        return "\(around(merged)) instead of \(around(expected))"
    }

    struct SeededNumbers: RandomNumberGenerator {
        var state: UInt64

        mutating func next() -> UInt64 {
            state &+= 0x9E37_79B9_7F4A_7C15
            var mixed = state
            mixed = (mixed ^ (mixed >> 30)) &* 0xBF58_476D_1CE4_E5B9
            mixed = (mixed ^ (mixed >> 27)) &* 0x94D0_49BB_1331_11EB
            return mixed ^ (mixed >> 31)
        }
    }
}
