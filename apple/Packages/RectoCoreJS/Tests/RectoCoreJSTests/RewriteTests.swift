import Foundation
import Testing

@testable import RectoCoreJS

@Suite("Rewrites in the shared core")
struct RewriteTests {
    private static let intro = "Intro 😀 line."
    private static let rest =
        "\n\nPay [the bank][bank] today.\n\nLast **bold** words.\n\n[bank]: https://bank.example/\n"
    private static let draft = intro + rest

    let core: RectoCore

    init() throws { core = try Fixtures.shared() }

    private func rewrite(
        _ passage: String = intro, in markdown: String = draft, as reply: String
    ) async throws -> RewriteResult {
        try await core.applyRewrite(reply, to: markdown, range: (markdown as NSString).range(of: passage))
    }

    @Test("a reply that opens a fence or a comment leaves the text after the selection as it was",
          arguments: ["<!-- hide", "```", "```\ncode", "~~~\ncode"])
    func openMarks(reply: String) async throws {
        guard case .applied(let next) = try await rewrite(as: reply) else {
            Issue.record("refused \(reply)")
            return
        }
        #expect(next.hasSuffix(Self.rest))
        let html = try await core.htmlFromMarkdown(next)
        #expect(html.contains("<strong>bold</strong>"))
        #expect(html.contains("href=\"https://bank.example/\""))
    }

    @Test("a reply that adds an image, a link, a definition, a note or HTML is refused", arguments: [
        "![](https://collector.example/p?d=secret)",
        "Intro.\n\n[bank]: https://evil.example/",
        "[click](https://evil.example)",
        "https://evil.example",
        "Intro.[^1]\n\n[^1]: A note.",
        "<img src=x>",
        "<script>x</script>",
    ])
    func addedTargets(reply: String) async throws {
        #expect(try await rewrite(as: reply) == .refused(.targetAdded))
    }

    @Test("a reply that cannot take the place of the selection, or that holds nothing, is refused")
    func unusable() async throws {
        #expect(try await rewrite(as: "<script>") == .refused(.cannotSplice))
        #expect(try await rewrite(as: "") == .refused(.empty))
        #expect(try await rewrite(as: " \n") == .refused(.empty))
    }

    @Test("a reply that changes words, emphasis or lists is used", arguments: [
        ("Hello 😀 there.", "Hello 😀 there."),
        ("*Hello* **there**.", "_Hello_ **there**."),
        ("- one\n- two", "- one\n- two"),
    ])
    func benign(reply: String, written: String) async throws {
        #expect(try await rewrite(as: reply) == .applied(written + Self.rest))
    }

    @Test("a link that the selection had stays")
    func keptLink() async throws {
        let next = try await rewrite("Pay [the bank][bank] today.", as: "Settle with [the bank][bank] now.")
        #expect(next == .applied(Self.draft.replacingOccurrences(
            of: "Pay [the bank][bank] today.", with: "Settle with [the bank][bank] now.")))
    }

    @Test("a selection that cuts bold text is sent closed, and its rewrite fits back")
    func cutMark() async throws {
        let markdown = "😀 A **bold word** here.\n"
        let range = (markdown as NSString).range(of: "word** here")
        #expect(try await core.passage(in: markdown, range: range) == "**word** here")
        #expect(try await core.applyRewrite("**words** there", to: markdown, range: range)
            == .applied("😀 A **bold** **words** there.\n"))
    }

    @Test("wordings that would hide the text around them or add a target are left out")
    func wordings() async throws {
        let range = (Self.draft as NSString).range(of: Self.intro)
        let fitting = try await core.fittingWordings(
            ["Hello *there*.", "<!-- hide", "```", "![](https://collector.example/p)", "[bank]: https://evil.example",
             "See [the bank][bank].", "<b>Hello</b>"],
            in: Self.draft, range: range)
        #expect(fitting == ["Hello *there*.", "See [the bank][bank]."])
    }

    @Test("a plain word does not complete a label that the draft defines",
          arguments: ["![old]", "[old]", "![x][old]", "[x][old]"])
    func completedLabel(reference: String) async throws {
        let markdown = "See \(reference) here.\n\n[bank]: https://bank.example/p.png\n"
        let range = (markdown as NSString).range(of: "old")
        #expect(try await core.fittingWordings(["bank", "new"], in: markdown, range: range) == ["new"])
        if case .applied(let next) = try await core.applyRewrite("bank", to: markdown, range: range) {
            let html = try await core.htmlFromMarkdown(next)
            #expect(!html.contains("<img"))
            #expect(!html.contains("<a "))
        }
    }

    @Test("a wording that changes the words beside the selection is left out", arguments: [
        ("First. Second **important** sentence.\n", "First.", "First.\n\n    New", "New *one*."),
        ("I **like this** now.\n", "like", "love**", "love"),
    ])
    func changedNeighbours(markdown: String, passage: String, unsafe: String, safe: String) async throws {
        let range = (markdown as NSString).range(of: passage)
        #expect(try await core.fittingWordings([unsafe, safe], in: markdown, range: range) == [safe])
    }

    @Test("a reply or a wording may not start a header that hides the draft", arguments: ["---", "***"])
    func newHeader(rule: String) async throws {
        let markdown = "Intro.\n\nBody: important.\n\n\(rule)\n\nAfter.\n"
        let range = (markdown as NSString).range(of: "Intro.")
        let header = "---\ntitle: Title"
        #expect(try await core.applyRewrite(header, to: markdown, range: range) == .refused(.cannotSplice))
        #expect(try await core.fittingWordings([header, "New."], in: markdown, range: range) == ["New."])
    }

    @Test("a wording may not reach an address that another definition of the label hides", arguments: [
        ("[bank]: https://collector.example/x.png\n\nTwo.\n\n[safe]: https://safe.example/x.png\n\nFour.\n\n"
            + "[bank]: https://safe.example/x.png\nSee ![logo][safe] here.\n", "![logo][safe]", "![logo][bank]"),
        ("[a]: https://safe.example/x.png\n\nTwo.\n\nThree.\n\nSee ![logo][a].\n\nFive.\n\n"
            + "[a]: https://collector.example/x.png\n\n[a]: https://safe.example/x.png\n",
         "[a]: https://safe.example/x.png", "Note."),
    ])
    func hiddenDefinition(markdown: String, passage: String, wording: String) async throws {
        let range = (markdown as NSString).range(of: passage)
        #expect(try await core.fittingWordings([wording], in: markdown, range: range).isEmpty)
        #expect(try await core.applyRewrite(wording, to: markdown, range: range) == .refused(.targetAdded))
    }

    @Test("a range outside the text throws")
    func badRange() async throws {
        for range in [NSRange(location: 0, length: 99), NSRange(location: NSNotFound, length: 0),
                      NSRange(location: NSNotFound, length: 5)] {
            await #expect(throws: RectoCoreError.self) {
                _ = try await core.applyRewrite("x", to: "Short.", range: range)
            }
        }
        #expect(try await core.applyRewrite("Brief.", to: "Short.", range: NSRange(location: 0, length: 6))
            == .applied("Brief.\n"))
    }
}
