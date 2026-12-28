import AppKit
import RectoCoreJS
import RectoEditor
import SwiftUI
import Synchronization
import Testing
@testable import Recto

@Suite("Prose lint", .serialized)
@MainActor
struct ProseLintingTests {
    private struct Host: View {
        let storage: RectoTextStorage
        let settings: StudioSettings
        let decorations: RectoDecorationController
        let result: ProseLint
        let linter: LintTracker.Linter

        var body: some View {
            LintTracker(
                storage: storage, settings: settings, decorations: decorations,
                result: result, isLintable: true, linter: linter)
        }
    }

    @Test("findings reach the decorations and the count after the pause; off clears them")
    func lintsAfterPause() async throws {
        _ = NSApplication.shared
        let calls = Mutex<[[String: Bool]]>([])
        let linter: LintTracker.Linter = { markdown, categories in
            calls.withLock { $0.append(categories.lintCategories) }
            let word = (markdown as NSString).range(of: "very")
            let issue = WritingIssue(from: word.location, to: NSMaxRange(word), id: "1", key: "a", category: "weasel",
                                     label: "Style", rule: "Weasel", ruleLabel: "Weasel", text: "very",
                                     message: "weasel word", fixes: [], example: nil)
            return WritingReport(issues: [issue], stats: nil, summary: nil, engine: "ready")
        }
        let settings = StudioSettings(defaults: scratchDefaults(), systemAppearance: { .dark })
        settings.toggleLint()
        settings.toggleLintCategory(.passive)
        let storage = RectoTextStorage(documentId: "lint", markdown: "It is very good.")
        let decorations = RectoDecorationController()
        let result = ProseLint()
        let host = NSHostingView(rootView: Host(
            storage: storage, settings: settings, decorations: decorations, result: result, linter: linter))
        host.layoutSubtreeIfNeeded()

        await drainMainQueue()
        #expect(calls.withLock { $0.isEmpty }, "nothing runs before the 400 ms pause")
        try await Task.sleep(for: .milliseconds(600))
        await drainMainQueue()
        #expect(decorations.lintMarks == [.init(range: NSRange(location: 6, length: 4), category: "weasel", message: "weasel word")])
        #expect(result.count == 1)
        #expect(calls.withLock { $0.last } == ["passive": false, "readability": true, "adverb": true, "weasel": true], "only the enabled categories")

        settings.toggleLint()
        host.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(100))
        await drainMainQueue()
        #expect(decorations.lintMarks.isEmpty)
        #expect(result.count == 0)
    }

    @Test("the real checker navigates and corrects a file with one undo step")
    func fileCorrection() async throws {
        _ = NSApplication.shared
        let defaults = scratchDefaults()
        let settings = StudioSettings(defaults: defaults, systemAppearance: { .dark })
        settings.spellcheck = true
        settings.englishVariety = .american
        let text = "The colour of the sky.\r\n\r\nThe colour of the sea."
        let storage = RectoTextStorage(documentId: UUID().uuidString, markdown: text)
        var document = RectoDocument(markdown: text)
        let host = NSHostingView(rootView: EditorHostView(
            document: Binding(get: { document }, set: { document = $0 }),
            storage: storage, settings: settings).defaultAppStorage(defaults))
        let window = NSWindow(contentViewController: NSViewController())
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        host.layoutSubtreeIfNeeded()
        await drainMainQueue()
        let editor = try #require(EditorHostRegistry.shared.controller(in: window))
        let check = try #require(editor.checker)
        for _ in 0..<200 where check.report == nil && !check.failed {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(check.report?.engine == "ready")
        #expect(check.issues.map(\.text) == ["colour", "colour"])
        let first = try #require(check.issues.first)
        check.reveal(first)
        #expect(editor.seam?.selectedRange == first.range)
        check.step(1)
        #expect(editor.seam?.selectedRange == check.issues.last?.range)
        check.hide([first])
        #expect(check.count == 1)
        check.undoAction?()
        #expect(check.count == 2)
        check.apply(check.issues.compactMap { $0.fixes.first })
        await drainMainQueue()
        #expect(document.markdown == "The color of the sky.\r\n\r\nThe color of the sea.")
        editor.undo()
        #expect(document.markdown == text)
        #expect(storage.markdown == text)
    }

    @Test("Undo restores the last disabled rule without losing later changes")
    func undoDisabledRule() {
        let settings = StudioSettings(defaults: scratchDefaults(), systemAppearance: { .dark })
        let check = ProseLint()
        let previous = (0..<200).map { String($0) }
        settings.checksOff = previous
        check.disableRule("AnA", in: settings)
        #expect(settings.checksOff.last == "AnA")
        check.undoAction?()
        #expect(settings.checksOff == previous)
        settings.checksOff = []
        check.disableRule("AnA", in: settings)
        settings.checksOff.append("Other")
        check.undoAction?()
        #expect(settings.checksOff == ["Other"])
    }

    @Test("dictionary limits and disabled checks match the web")
    func preferences() throws {
        let settings = StudioSettings(defaults: scratchDefaults(), systemAppearance: { .dark })
        settings.englishVariety = .indian
        settings.readingAudience = .expert
        settings.checksOff = WritingPreferences.clean(["AnA", "AnA", " "], dictionary: false)
        settings.dictionary = WritingPreferences.clean([" Recto ", "Recto", String(repeating: "a", count: 65)], dictionary: true)
        let json = try WritingPreferences(settings).options()
        let options = try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        #expect(options["checksOff"] as? [String] == ["AnA"])
        #expect(options["dictionary"] as? [String] == ["Recto"])
        #expect(options["variety"] as? String == "indian")
        #expect(options["audience"] as? String == "expert")
        let words = (0..<1501).map { "word\($0)" }
        #expect(WritingPreferences.clean(words, dictionary: true) == Array(words.dropFirst()))
    }

    @Test("piece frontmatter lang overrides the default English variety")
    func pieceLanguageOverridesDefault() async throws {
        let settings = StudioSettings(defaults: scratchDefaults(), systemAppearance: { .dark })
        settings.spellcheck = true
        settings.englishVariety = .american
        let options = try WritingPreferences(settings).options()
        let british = "---\nlang: en-GB\n---\n\nThe colour of the sky."
        let json = try await WritingChecker.shared.check(british, options: options)
        let report = try JSONDecoder().decode(WritingReport.self, from: Data(json.utf8))
        #expect(report.engine == "ready")
        #expect(report.issues.isEmpty)
        #expect(WritingPreferences.Variety.normalizedPieceTag("british") == "en-GB")
        #expect(WritingPreferences.Variety.normalizedPieceTag("en_GB") == "en-GB")
        #expect(WritingPreferences.Variety.normalizedPieceTag("fr") == "fr")
        #expect(WritingPreferences.Variety.normalizedPieceTag("") == "")
    }

    private func scratchDefaults() -> UserDefaults {
        let name = "com.bhekani.recto.tests.prose-lint"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return defaults
    }

    private func drainMainQueue() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
    }

    @Test("the shared core's linter skips code, as the web's does")
    func realLinterMasksCode() async throws {
        let issues = try await SharedRectoCore.core().lint(
            "```\nthe file is written by the build and is really very slow\n```\n\nThe cat sat.")
        #expect(issues.isEmpty)
    }

    @Test("disabled check rule identifiers format into human-readable labels")
    func ruleLabelFormatsIdentifiers() {
        #expect(WritingCheckSettings.ruleLabel(for: "AnA") == "An a")
        #expect(WritingCheckSettings.ruleLabel(for: "passive-voice") == "Passive voice")
        #expect(WritingCheckSettings.ruleLabel(for: "repeated_words") == "Repeated words")
    }
}
