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
        storage.apply(MarkdownTextPatch(range: NSRange(location: 0, length: 0), replacement: "intro\n\nAn "))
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

        let expected = "intro\n\nAn alpha\(ending.composed)\n\nomega web"
        #expect(!view.hasMarkedText())
        #expect(storage.markdown == expected)
        #expect(view.string == expected)
        #expect(recorder.edits == (ending == .cancel ? [] : [expected]))
    }

    @Test("a word composed on a line the web changes twice lands between its own neighbours")
    func composedOnAChangedLine() throws {
        let storage = RectoTextStorage(documentId: UUID().uuidString, markdown: "A tiny plan here.")
        let harness = WindowHarness(
            RectoEditorView(
                storage: storage, styler: MarkdownStyler(presentation: .rich, theme: .twilight), onEdit: { _ in }),
            size: CGSize(width: 640, height: 320))
        defer { harness.tearDown() }
        let view = try #require(harness.editorTextView)
        _ = harness.window.makeFirstResponder(view)
        view.setSelectedRange(NSRange(location: 7, length: 0))
        view.setMarkedText(
            "\u{306B}", selectedRange: NSRange(location: 1, length: 0),
            replacementRange: NSRange(location: NSNotFound, length: 0))
        storage.markdown = "A small plan there."
        harness.layout()
        view.insertText("\u{65E5} ", replacementRange: NSRange(location: NSNotFound, length: 0))
        harness.layout()
        #expect(storage.markdown == "A small \u{65E5} plan there.")
        #expect(view.string == storage.markdown)
    }
}
