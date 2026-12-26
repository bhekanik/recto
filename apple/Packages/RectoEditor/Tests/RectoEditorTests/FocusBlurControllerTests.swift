import AppKit
import Testing
@testable import RectoEditor

@MainActor
@Suite("Focus blur", .serialized)
struct FocusBlurControllerTests {
    @Test("the sharp line follows the caret when the column gets narrower")
    func followsTheCaretAfterRewrap() throws {
        let paragraph = String(repeating: "You read the thing as a stranger would, and you cut. ", count: 6)
        let markdown = Array(repeating: paragraph, count: 30).joined(separator: "\n\n")
        let blur = RectoFocusBlurController(isEnabled: true)
        var seam: RectoTextView?
        let harness = WindowHarness(
            RectoEditorView(
                storage: RectoTextStorage(documentId: "blur", markdown: markdown),
                styler: MarkdownStyler(presentation: .rich, theme: .twilight),
                onAttach: { seam = $0; blur.attach(to: $0) }
            ),
            size: CGSize(width: 900, height: 600))
        defer { harness.tearDown() }
        let text = try #require(harness.editorTextView)
        text.setSelectedRange(NSRange(location: (markdown as NSString).length / 2, length: 0))

        func caretY() throws -> CGFloat {
            text.scrollRangeToVisible(text.selectedRange())
            harness.layout()
            return try #require(seam?.caretRect()).midY - text.textContainerOrigin.y
        }
        let wide = try caretY()
        harness.window.setContentSize(CGSize(width: 420, height: 600))
        let narrow = try caretY()
        #expect(narrow > wide + 100, "the text above the caret wraps to more lines")
        let sharp = try #require(blur.current)
        #expect(sharp.lineMinY <= narrow && narrow <= sharp.lineMaxY)
    }
}
