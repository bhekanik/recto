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

    @Test("changes that do not overlap all go in, whole and unchanged", arguments: [
        Merge(base: "We saw cat dog today.", typed: "We saw cat fox today.", web: "We saw fox dog today.", expected: "We saw fox fox today."),
        Merge(base: "quick fox", typed: "quick the dog", web: "the brown fox", expected: "the brown the dog"),
        Merge(base: "alpha beta", typed: "alpha the gamma beta", web: "the delta beta", expected: "the delta the gamma beta"),
        Merge(base: "fn(a, b)", typed: "fn(a, nil)", web: "fn(nil, b)", expected: "fn(nil, nil)"),
        Merge(base: "- one\n- two", typed: "- one\n- done", web: "- done\n- two", expected: "- done\n- done"),
        Merge(
            base: "cafe\u{301} cafe\u{301}", typed: "cafe\u{301} café", web: "café cafe\u{301}", expected: "café café"),
        Merge(base: "cat dog", typed: "cat cafe\u{301}", web: "café dog", expected: "café cafe\u{301}"),
        Merge(
            base: "a\u{301}\u{323} b", typed: "a\u{301}\u{323} a\u{323}\u{301}", web: "a\u{323}\u{301} b",
            expected: "a\u{323}\u{301} a\u{323}\u{301}"),
        Merge(base: "x\r\ny", typed: "x\r\n\n My", web: "x\ry", expected: "x\r\n My"),
        Merge(base: "a\nb", typed: "a\n\u{301}Xb", web: "a-b", expected: "a-\u{301}Xb"),
        Merge(base: "a\nb", typed: "a\n\u{E34}Xb", web: "aกb", expected: "aก\u{E34}Xb"),
        Merge(base: "a\nb", typed: "a\n\u{E48}Xb", web: "aกb", expected: "aก\u{E48}Xb"),
        Merge(base: "a\nb", typed: "a\n\u{FE0F}Xb", web: "a東b", expected: "a東\u{FE0F}Xb"),
        Merge(base: "a\nb", typed: "a\n\u{200D}Xb", web: "a東b", expected: "a東\u{200D}Xb"),
        Merge(base: "foo()bar", typed: "foo)bar", web: "foo(bar", expected: "foo bar"),
        Merge(base: "foo->bar", typed: "foo>bar", web: "foo-bar", expected: "foo bar"),
        Merge(base: "a cat", typed: "a big cat", web: "a dog", expected: "a big dog"),
        Merge(base: "a cat", typed: "a dog", web: "a big cat", expected: "a big dog"),
        Merge(base: "Hi 👋 there", typed: "Hi 👋🏽 there", web: "Hi 👋 here", expected: "Hi 👋🏽 here"),
        Merge(base: "東京", typed: "x京", web: "東y", expected: "x y"),
        Merge(base: "A small plan.", typed: "A tiny big plan.", web: "A small big plan.", expected: "A tiny big big plan."),
        Merge(
            base: "We saw  cat.", typed: "We saw a huge dog.", web: "We saw huge cat.", expected: "We saw huge a huge dog."),
        Merge(base: "x\r\ny", typed: "xM \r\r\ny", web: "x\ny", expected: "xM \r\ny"),
        Merge(base: "one\r\ntwo", typed: "one\r\nMID\r\ntwo", web: "ONE\r\ntwo", expected: "ONE\r\nMID\r\ntwo"),
    ])
    func separateChanges(example: Merge) { expect(example) }

    @Test("two insertions at the same place both stay whole, the other text first", arguments: [
        Merge(base: "red green", typed: "red big green", web: "red new green", expected: "red new big green"),
        Merge(base: "red green", typed: "red new green", web: "red new green", expected: "red new new green"),
        Merge(base: "a\n\nb", typed: "a\nmine\n\nb", web: "a\nweb\n\nb", expected: "a\nweb\nmine\n\nb"),
        Merge(base: "", typed: "mine", web: "web", expected: "web mine"),
        Merge(base: "", typed: "東", web: "京", expected: "京東"),
        Merge(base: "", typed: ".", web: "web", expected: "web."),
        Merge(base: "", typed: "bar", web: "foo_", expected: "foo_ bar"),
        Merge(base: "", typed: "_bar", web: "foo", expected: "foo _bar"),
        Merge(base: "", typed: "bark", web: "dogs'", expected: "dogs' bark"),
        Merge(base: "", typed: "bark", web: "dogs’", expected: "dogs’ bark"),
        Merge(base: "", typed: "'world'", web: "hello", expected: "hello 'world'"),
        Merge(base: "a()b", typed: "a(bar)b", web: "a(foo_)b", expected: "a(foo_ bar)b"),
        Merge(base: "a()b", typed: "a(bark)b", web: "a(dogs')b", expected: "a(dogs' bark)b"),
        Merge(base: "", typed: "東", web: "foo_", expected: "foo_東"),
        Merge(base: "", typed: "\u{301}x", web: "e", expected: "e\u{301}x"),
        Merge(base: "Hello there", typed: "Hello there.", web: "Hello there More", expected: "Hello there More."),
        Merge(
            base: "One.", typed: "One.\nThis is the start.", web: "One.\nThe end is near.",
            expected: "One.\nThe end is near.\nThis is the start."),
    ])
    func insertions(example: Merge) { expect(example) }

    @Test("a word typed beside a separator that the other side removes stays a word of its own", arguments: [
        Merge(base: "alpha - beta", typed: "alpha X- beta", web: "alpha beta", expected: "alpha X beta"),
        Merge(base: "say -hi", typed: "say word-hi", web: "say hi", expected: "say word hi"),
        Merge(base: "one, two", typed: "one two", web: "one,two", expected: "one two"),
        Merge(base: "say -hi", typed: "say word_-hi", web: "say hi", expected: "say word_ hi"),
        Merge(base: "東 ", typed: "東 京", web: "東", expected: "東京"),
        Merge(base: "one -", typed: "one -!", web: "one ", expected: "one !"),
    ] + [" ", "\n", "\r\n", "\n\n", " - ", ", "].flatMap { gap in
        [
            Merge(base: "one\(gap)", typed: "one\(gap)two", web: "one", expected: "one two"),
            Merge(base: "one\(gap)", typed: "one", web: "one\(gap)two", expected: "one two"),
            Merge(base: "\(gap)two", typed: "one\(gap)two", web: "two", expected: "one two"),
            Merge(base: "\(gap)two", typed: "two", web: "one\(gap)two", expected: "one two"),
        ]
    })
    func removedSeparators(example: Merge) { expect(example) }

    @Test("a change that joins two words on its own is left as its writer made it", arguments: [
        Merge(base: "A note book here.", typed: "A notebook here.", web: "A note book there.", expected: "A notebook there."),
        Merge(base: "A note book here.", typed: "A note book there.", web: "A notebook here.", expected: "A notebook there."),
        Merge(base: "say -hi", typed: "say -wordhi", web: "Say -hi", expected: "Say -wordhi"),
        Merge(base: "one -", typed: "onetwo -", web: "one - three", expected: "onetwo - three"),
    ])
    func joinedWords(example: Merge) { expect(example) }

    @Test("the typed text wins for the whole stretch where the changes overlap", arguments: [
        Merge(base: "A small plan.", typed: "A tiny plan.", web: "A little plan.", expected: "A tiny plan."),
        Merge(base: "one two three", typed: "one BIG three", web: "one three", expected: "one BIG three"),
        Merge(base: "one two three", typed: "P Q R S", web: "P R S", expected: "P Q R S"),
        Merge(base: "a  b", typed: "x mid y", web: "a mid b", expected: "x mid y"),
        Merge(base: "one   two", typed: "ONE mid TWO", web: "one mid two", expected: "ONE mid TWO"),
        Merge(base: "a \tb", typed: "x mid\ty", web: "a mid\tb", expected: "x mid\ty"),
        Merge(base: "x a f-f f-f e", typed: "x a f-X Y-Z e", web: "b a f-f Y-f e", expected: "x a f-X Y-Z e"),
        Merge(base: "a f-f f-f e", typed: "a f-X Y-Z e", web: "b f-f Y-f e", expected: "a f-X Y-Z e"),
        Merge(
            base: "Keep. Very wordy sentence. End.", typed: "Keep. Very really wordy sentence. End.",
            web: "Keep. Brief. End.", expected: "Keep. Very really wordy sentence. End."),
        Merge(base: "a..........", typed: "a.....X.....", web: "b..........c", expected: "a.....X....."),
        Merge(
            base: "First.\n\nA small plan.\n\nLast.", typed: "First.\n\nA tiny plan.\n\nLast.",
            web: "First.\n\nA little plan.\n\nWeb.", expected: "First.\n\nA tiny plan.\n\nLast."),
        Merge(
            base: "One.\nTwo.\nA small plan.\nFour.\nFive.", typed: "One.\nTwo.\nA tiny plan.\nFour.\nFive.",
            web: "Web.\nTwo.\nA little plan.\nFour.\nWeb.", expected: "Web.\nTwo.\nA tiny plan.\nFour.\nWeb."),
    ])
    func overlaps(example: Merge) { expect(example) }

    @Test("a change that the app knows keeps its own range")
    func knownRange() {
        #expect(RectoTextStorage.replaying(
            ["A tiny big plan here."], typedOver: "A tiny plan here.",
            changing: [(NSRange(location: 0, length: 6), "The small")], onto: "The small plan here.") == ["The small big plan here."])
        #expect(RectoTextStorage.replaying(
            ["A tiny big plan here."], typedOver: "A tiny plan here.",
            changing: [(NSRange(location: 0, length: 6), "The small")], onto: "The small plan there.") == ["The small big plan there."])
        #expect(RectoTextStorage.replaying(
            ["A tiny\ntwo"], typedOver: "A tiny\n", changing: [(NSRange(location: 6, length: 1), "")], onto: "A tiny") == ["A tiny two"])
    }

    @Test("text typed in a long draft that repeats itself stays in its place")
    func repeatedDrafts() {
        let line = "| item | value | status |\n"
        let rows = String(repeating: line, count: 200)
        let typed = String(repeating: line, count: 100) + "| item | EDITED | status |\n" + String(repeating: line, count: 99)
        #expect(replay(typed, over: rows, onto: "# Header\n\(rows)# Footer") == "# Header\n\(typed)# Footer")

        let chinese = String(repeating: "東京大阪京都", count: 339)
        #expect(replay("甲\(chinese)乙", over: chinese, onto: "始\(chinese)終") == "甲\(chinese)乙")
        let middle = chinese.index(chinese.startIndex, offsetBy: 1_000)
        let inside = chinese[..<middle] + "新" + chinese[middle...]
        #expect(replay(String(inside), over: chinese, onto: "始\(chinese)終") == String(inside))
    }

    @Test("lines without words do not decide which paragraphs belong together", arguments: ["", "---", "}", "  \r"])
    func emptyLines(line: String) {
        let gap = "\n\(line)\n"
        let shown = "alpha\(gap)omega"
        #expect(replay("alpha typed\(gap)omega", over: shown, onto: "intro\(gap)alpha\(gap)omega web")
            == "intro\(gap)alpha typed\(gap)omega web")
        #expect(replay("alpha typed\(gap)omega", over: shown, onto: "intro\(gap)An alpha\(gap)omega web") == "alpha typed\(gap)omega")
    }

    @Test("a word in a long draft is not split", arguments: [
        ("👋", "👋🏽", "🎉"), ("cafe", "cafe\u{301}", "tea"), ("word", "wording", "plan"), ("word", "reword", "plan"),
        ("👨", "👨‍👩‍👧", "🎉"), ("don't", "don'tX", "plan"), ("ก", "ก\u{E34}", "ข"),
    ])
    func longDrafts(old: String, web: String, typed: String) {
        func draft(_ word: String, _ end: String) -> String {
            "\(end)\nsame\n\((0..<620).map { "p\($0) " }.joined())\(word) tail\nsame\n\(end)"
        }
        let shown = draft(old, "END")
        let current = draft(web, "WEB")
        #expect((shown as NSString).range(of: " \(old) ").carried(from: shown, to: current) == nil)
        #expect(replay(draft(typed, "END"), over: shown, onto: current) == draft(typed, "WEB"))
        #expect(replay(shown, over: shown, onto: current) == current)
    }

    @Test("20 edits held over a 100 KB draft do not hold up the writer", arguments: LongDraft.allCases)
    func heldEditsAreQuick(draft: LongDraft) {
        let (base, web, held) = draft.texts
        let start = clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)
        let merged = RectoTextStorage.replaying(held, typedOver: base, onto: web)
        let milliseconds = Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID) - start) / 1_000_000
        #expect(milliseconds < 2_000)
        #expect(zip(merged, 1...20).allSatisfy { $0.contains("mine\($1)") })
    }

    @Test("a selection moves with its words", arguments: [
        ("One two three.", "three", "One big two three.", 12),
        ("One two three.", "One", "One two big three.", 0),
        ("one\ntwo\nthree", "two", "ONE\ntwo\nTHREE four", 4),
        ("👋 one two", "two", "🎉🎉 one two", 9),
        ("cat\ndog\ncat\nend", "end", "dog\ncat\nend", 8),
        ("same", "same", "same", 0),
    ])
    func movedSelection(old: String, selected: String, new: String, location: Int) {
        let range = (old as NSString).range(of: selected)
        #expect(range.carried(from: old, to: new) == NSRange(location: location, length: range.length))
    }

    @Test("a selection is lost when a change touches it or nobody can know its place", arguments: [
        ("cat cat dog", 0, 7, "cat dog"),
        ("cat cat dog", 0, 3, "cat dog"),
        ("cat cat dog", 4, 3, "cat dog"),
        ("hey cat cat", 4, 7, "hey cat"),
        ("hey cat cat dog", 4, 7, "hey cat dog"),
        ("The very very good plan.", 4, 9, "The very good plan."),
        ("We met cat, cat today.", 0, 15, "We met cat today."),
        ("前東京東京後", 1, 4, "前東京後"),
        ("hi 👋 👋 bye", 3, 5, "hi 👋 bye"),
        ("alpha cat cat dog omega", 6, 11, "alpha cat WOLF omega"),
        ("a b c d", 0, 7, "a b c d b Z d"),
        ("bar/a-foo\nbar-x.a/x()baz.bar | a-foo()", 1, 21, "bar/a-foo\nbaz-b.x | z.bar bar/| a-foo()"),
        ("the cat sat", 4, 3, "the cat cat sat"),
        ("x cat cat dog", 6, 3, "y cat dog"),
        ("a cat cat b", 2, 3, "a cat c"),
        ("cat\ncat\ndog", 0, 3, "cat\ndog"),
        ("cat\ncat\ncat\ncat\ndog", 0, 3, "cat\ncat\ndog"),
        ("café café cafe\u{301} end", 10, 5, "café cafe\u{301} end"),
        ("👋 one", 1, 1, "👋 one"),
        ("one", 2, 5, "one"),
    ])
    func lostSelection(old: String, location: Int, length: Int, new: String) {
        #expect(NSRange(location: location, length: length).carried(from: old, to: new) == nil)
    }

    @Test("a random merge keeps every typed word and every change that does not overlap", arguments: 1...600)
    func randomMerges(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 7919)
        let style = Style.allCases[seed % Style.allCases.count]
        let newline = ["\n", "\r\n", "\n\n"].randomElement(using: &numbers)!
        let base = (0..<(seed % 60 == 0 ? 1_000 : Int.random(in: 1...12, using: &numbers))).map { line in
            (0..<Int.random(in: 1...6, using: &numbers)).map { style.word(line * 8 + $0) + style.gaps[0] }.joined() + "\(line)"
        }

        func side(_ name: String) -> (lines: [String], changed: [Range<Int>]) {
            var lines = base
            var changed: [Range<Int>] = []
            var line = Int.random(in: 0..<4, using: &numbers)
            while line < base.count {
                let end = min(base.count, line + Int.random(in: 1...2, using: &numbers))
                for index in line..<end {
                    let marker = "«\(name)\(index)»"
                    let middle = lines[index].index(lines[index].startIndex, offsetBy: Int.random(in: 0...lines[index].count, using: &numbers))
                    switch Int.random(in: 0..<4, using: &numbers) {
                    case 0: lines[index] = marker
                    case 1: lines[index] = marker + newline + lines[index]
                    case 2: lines[index] += marker
                    default: lines[index].insert(contentsOf: marker, at: middle)
                    }
                }
                changed.append(line..<end)
                line = end + Int.random(in: 1..<(base.count > 20 ? 40 : 6), using: &numbers)
            }
            return (lines, changed)
        }
        let mine = side("m")
        let web = side("w")
        let merged = replay(mine.lines.joined(separator: newline), over: base.joined(separator: newline), onto: web.lines.joined(separator: newline))
        let context = "seed \(seed): \(base), typed \(mine.lines), web \(web.lines), merged \(merged.debugDescription)".prefix(1_500)

        for index in mine.changed.joined() { #expect(merged.components(separatedBy: "«m\(index)»").count == 2, "\(context)") }
        let separate = web.changed.filter { range in !mine.changed.contains { $0.overlaps(range) } }
        for index in separate.joined() { #expect(merged.components(separatedBy: "«w\(index)»").count == 2, "\(context)") }
        if separate.count == web.changed.count {
            let expected = base.indices.map { index in
                mine.changed.contains { $0.contains(index) } ? mine.lines[index] : web.lines[index]
            }
            #expect(isSame(merged, expected.joined(separator: newline)), "\(context)")
        }
        #expect(!merged.unicodeScalars.contains("\u{FFFD}"), "\(context)")
    }

    @Test("no typed character goes missing in random text", arguments: 1...2_000)
    func randomCharacters(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 104_729)
        let characters = ["a", "b", "x", " ", "-", ".", "'", "\r", "\n", "\r\n", "\u{301}", "\u{E34}", "ก", "東", "👋", "🏽", "\u{200D}", "\u{FE0F}", "🇿", "🇦"]
        func random(_ count: ClosedRange<Int>) -> String {
            (0..<Int.random(in: count, using: &numbers)).map { _ in characters.randomElement(using: &numbers)! }.joined()
        }
        let base = random(0...12)
        func changing(_ text: String) -> (text: String, removed: [Unicode.Scalar]) {
            var scalars = Array(text.unicodeScalars)
            let start = Int.random(in: 0...scalars.count, using: &numbers)
            let end = Int.random(in: start...min(scalars.count, start + 3), using: &numbers)
            let removed = Array(scalars[start..<end])
            scalars.replaceSubrange(start..<end, with: random(0...4).unicodeScalars)
            return (String(String.UnicodeScalarView(scalars)), removed)
        }
        let typed = changing(base)
        let web = changing(base)
        let merged = replay(typed.text, over: base, onto: web.text)
        func count(_ scalar: Unicode.Scalar, in scalars: some Sequence<Unicode.Scalar>) -> Int { scalars.count { $0 == scalar } }
        #expect(
            Set(typed.text.unicodeScalars).allSatisfy {
                count($0, in: merged.unicodeScalars) >= count($0, in: typed.text.unicodeScalars) - count($0, in: web.removed)
            }, "seed \(seed): \(base.debugDescription), typed \(typed.text.debugDescription), web \(web.text.debugDescription), merged \(merged.debugDescription)")
        #expect(isSame(replay(typed.text, over: base, onto: base), typed.text))
        #expect(isSame(replay(base, over: base, onto: web.text), web.text))
    }

    @Test("two changes never make one word that nobody wrote", arguments: 1...2_000)
    func randomSeparators(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 32_452_843)
        let gaps = [" ", ", ", " - ", "\n", "-", "\r\n", ". "]
        let base = (0..<Int.random(in: 1...4, using: &numbers)).map { "b\($0)" + gaps.randomElement(using: &numbers)! }.joined()
        func changing(_ name: String) -> String {
            var characters = Array(base)
            let start = Int.random(in: 0...characters.count, using: &numbers)
            let end = min(characters.count, start + Int.random(in: 0...3, using: &numbers))
            let insert = ["", name, name + " ", " " + name, "_" + name, name + "'"].randomElement(using: &numbers)!
            characters.replaceSubrange(start..<end, with: Array(insert))
            return String(characters)
        }
        func words(_ text: String) -> [Substring] { text.split { !($0.isLetter || $0.isNumber || "_'".contains($0)) } }
        let (typed, web) = (changing("t"), changing("w"))
        let merged = replay(typed, over: base, onto: web)
        #expect(
            Set(words(merged)).isSubset(of: words(base) + words(typed) + words(web)),
            "seed \(seed): \(base.debugDescription), typed \(typed.debugDescription), web \(web.debugDescription), merged \(merged.debugDescription)")
    }

    @Test("a selection carried through random changes covers the same whole words", arguments: 1...600)
    func randomSelections(seed: Int) {
        var numbers = SeededNumbers(state: UInt64(seed) &* 15_485_863)
        let style = Style.allCases[seed % Style.allCases.count]
        let repeats = seed % 3 == 0
        let count = seed % 60 == 0 ? 900 : Int.random(in: 2...14, using: &numbers)
        let base = (0..<count).map { index in
            (index: Int?.some(index), word: style.word(repeats ? Int.random(in: 0..<2, using: &numbers) : index), gap: style.gaps.randomElement(using: &numbers)!)
        }
        let first = Int.random(in: 0..<count, using: &numbers)
        let selected = first..<Int.random(in: first..<min(count, first + 4), using: &numbers) + 1
        var changed = base
        for change in 0..<Int.random(in: 1...3, using: &numbers) {
            let at = Int.random(in: 0...changed.count, using: &numbers)
            if Bool.random(using: &numbers), at < changed.count {
                changed.removeSubrange(at..<min(changed.count, at + Int.random(in: 1...2, using: &numbers)))
            }
            if Bool.random(using: &numbers) {
                changed.insert((nil, style.word(repeats ? change % 2 : 5_000 + change), style.gaps.randomElement(using: &numbers)!), at: min(at, changed.count))
            }
        }
        func text(_ pieces: some Sequence<(index: Int?, word: String, gap: String)>) -> String { pieces.map { $0.word + $0.gap }.joined() }
        let old = text(base)
        let new = text(changed)
        let selection = NSRange(
            location: text(base[..<selected.lowerBound]).utf16.count,
            length: text(base[selected]).utf16.count - base[selected.upperBound - 1].gap.utf16.count)
        guard let moved = selection.carried(from: old, to: new) else { return }
        let context = "seed \(seed): \(selection) of \(old.debugDescription) in \(new.debugDescription) is \(moved)"
        guard moved.location >= 0, moved.upperBound <= new.utf16.count else {
            Issue.record("\(context)")
            return
        }
        #expect(isSame((new as NSString).substring(with: moved), (old as NSString).substring(with: selection)), "\(context)")
        for edge in [moved.location, moved.upperBound] where edge < new.utf16.count {
            #expect((new as NSString).rangeOfComposedCharacterSequence(at: edge).location == edge, "\(context)")
        }
        guard !repeats else { return }
        let place = changed.firstIndex { $0.index == selected.lowerBound }
        #expect(place.map { text(changed[..<$0]).utf16.count } == moved.location, "\(context)")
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
    }

    enum LongDraft: CaseIterable {
        case prose, manyChanges, everyLine, chinese, thai, oneWord, link, dots, blankLines, table, emoji

        var texts: (base: String, web: String, held: [String]) {
            func draft(_ start: String, _ middle: String, _ end: String) -> String {
                func half(_ first: Int) -> String {
                    switch self {
                    case .prose, .manyChanges, .everyLine:
                        (first..<first + 550).map { line in
                            let isChanged = middle.isEmpty && !start.isEmpty && (self == .everyLine || self == .manyChanges && line % 20 == 0)
                            return "\(isChanged ? "web" : "Line") \(line) \(String(repeating: "of the plan ", count: 6))\n"
                        }.joined()
                    case .chinese: String(String.UnicodeScalarView((0..<16_000).map { UnicodeScalar(0x4E00 + ($0 + first) * 7 % 3_000)! }))
                    case .thai: String(String.UnicodeScalarView((0..<16_000).map { UnicodeScalar(0xE01 + ($0 + first) * 7 % 46)! }))
                    case .oneWord: String(repeating: "word", count: 12_500)
                    case .link: "data:" + String(repeating: "aGVsbG8", count: 7_000)
                    case .dots: String(repeating: ".", count: 50_000)
                    case .blankLines: String(repeating: "   \n", count: 12_500)
                    case .table: String(repeating: "--- | --- | ---\n", count: 3_100)
                    case .emoji: String(repeating: "👋", count: 12_500)
                    }
                }
                return start + half(0) + middle + half(1_000) + end
            }
            return (draft("", "", ""), draft("web", "", "web"), (1...20).map { draft("", "mine\($0)", "") })
        }
    }

    private func expect(_ example: Merge) {
        let merged = replay(example.typed, over: example.base, onto: example.web)
        #expect(isSame(merged, example.expected), "\(merged.debugDescription)")
    }

    private func isSame(_ first: String, _ second: String) -> Bool { first.utf8.elementsEqual(second.utf8) }

    private func replay(_ typed: String, over base: String, onto web: String) -> String {
        RectoTextStorage.replaying([typed], typedOver: base, onto: web)[0]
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
