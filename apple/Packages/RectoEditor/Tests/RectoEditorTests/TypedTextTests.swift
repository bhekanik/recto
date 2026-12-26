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
    ])
    func merges(example: Merge) {
        #expect(replay(example.typed, over: example.base, onto: example.web) == example.expected)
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
