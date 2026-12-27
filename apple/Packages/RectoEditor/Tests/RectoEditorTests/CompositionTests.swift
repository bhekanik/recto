import AppKit
import MarkdownEngine
import Testing
@testable import RectoEditor

@MainActor
@Suite("External text during a composition", .serialized)
struct CompositionTests {
    enum Ending: CaseIterable {
        case commit, cancel, unmark, focusLoss, windowClose

        var composed: String {
            switch self {
            case .commit: "\u{65E5}\u{672C}"
            case .cancel: ""
            case .unmark, .focusLoss, .windowClose: "\u{306B}\u{307B}"
            }
        }
    }

    private final class Recorder {
        var edits: [String] = []
    }

    @Test("waits for the composition to end, lands once, and records only committed text",
          arguments: Ending.allCases, [Presentation.raw, .rich, .vim])
    func heldUntilTheCompositionEnds(ending: Ending, presentation: Presentation) throws {
        let storage = RectoTextStorage(documentId: UUID().uuidString, markdown: "alpha\n\nomega")
        let recorder = Recorder()
        let harness = WindowHarness(
            RectoEditorView(
                storage: storage,
                styler: MarkdownStyler(presentation: presentation, theme: .twilight),
                onEdit: { recorder.edits.append($0.markdown) }),
            size: CGSize(width: 640, height: 320))
        defer { harness.tearDown() }
        let view = try #require(harness.editorTextView)
        _ = harness.window.makeFirstResponder(view)
        view.setSelectedRange(NSRange(location: 5, length: 0))
        view.setMarkedText(
            "\u{306B}\u{307B}", selectedRange: NSRange(location: 2, length: 0),
            replacementRange: NSRange(location: NSNotFound, length: 0))

        storage.markdown = "alpha\n\nomega web"
        harness.layout()
        storage.apply(MarkdownTextPatch(range: NSRange(location: 0, length: 0), replacement: "intro\n\n"))
        harness.layout()

        #expect(view.hasMarkedText())
        #expect(view.string == "alpha\u{306B}\u{307B}\n\nomega")
        #expect(recorder.edits.isEmpty)

        switch ending {
        case .commit:
            view.insertText(ending.composed, replacementRange: NSRange(location: NSNotFound, length: 0))
        case .cancel:
            view.setMarkedText(
                "", selectedRange: NSRange(location: 0, length: 0),
                replacementRange: NSRange(location: NSNotFound, length: 0))
        case .unmark:
            view.unmarkText()
        case .focusLoss:
            _ = harness.window.makeFirstResponder(nil)
        case .windowClose:
            harness.window.close()
        }
        harness.layout()

        let expected = "intro\n\nalpha\(ending.composed)\n\nomega web"
        #expect(!view.hasMarkedText())
        #expect(storage.markdown == expected)
        #expect(view.string == expected)
        #expect(recorder.edits == (ending == .cancel ? [] : [expected]))
    }

    @Test("a composition that touches a web edit keeps the writer's words", arguments: [
        ("A tiny plan here.", 7, "A small plan there.", "\u{65E5} ", "A tiny \u{65E5} plan here."),
        ("Alpha. Undone1", 14, "Alpha.", "é", "Alpha. Undone1é"),
    ])
    func composedOnAChangedLine(base: String, location: Int, web: String, letter: String, expected: String) throws {
        let storage = RectoTextStorage(documentId: UUID().uuidString, markdown: base)
        let harness = WindowHarness(
            RectoEditorView(
                storage: storage, styler: MarkdownStyler(presentation: .rich, theme: .twilight), onEdit: { _ in }),
            size: CGSize(width: 640, height: 320))
        defer { harness.tearDown() }
        let view = try #require(harness.editorTextView)
        _ = harness.window.makeFirstResponder(view)
        view.setSelectedRange(NSRange(location: location, length: 0))
        view.setMarkedText(
            "\u{306B}", selectedRange: NSRange(location: 1, length: 0),
            replacementRange: NSRange(location: NSNotFound, length: 0))
        storage.markdown = web
        harness.layout()
        view.insertText(letter, replacementRange: NSRange(location: NSNotFound, length: 0))
        harness.layout()
        #expect(storage.markdown == expected)
        #expect(view.string == storage.markdown)
    }
}
