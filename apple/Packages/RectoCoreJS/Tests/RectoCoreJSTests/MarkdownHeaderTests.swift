import Foundation
import Testing

@testable import RectoCoreJS

/// Which `---` block at the start is a header: the same cases as
/// `lib/markdown/frontmatter.test.ts`.
@Suite("Markdown header")
struct MarkdownHeaderTests {
    struct Fixture: Decodable {
        struct Case: Decodable {
            let name: String
            let markdown: String
            let words: Int
            let title: String
        }
        let cases: [Case]
    }

    @Test("counts the words and finds the title as the web does")
    func matchesWeb() throws {
        for testCase in try Fixtures.load(Fixture.self, "header.json").cases {
            #expect(WordCount.count(testCase.markdown) == testCase.words, "\(testCase.name)")
            #expect(MarkdownTitle.derive(testCase.markdown) == testCase.title, "\(testCase.name)")
        }
    }

    @Test("agrees with the JS core, also on a header with a syntax error")
    func agreesWithCore() async throws {
        let core = try Fixtures.shared()
        let broken = "---\ntitle: Draft: two\n---\n\nBody text.\n"
        for markdown in try Fixtures.load(Fixture.self, "header.json").cases.map(\.markdown) + [broken] {
            #expect(
                try await WordCount.count(markdown) == core.countWords(markdown),
                "\(markdown.debugDescription)")
            #expect(
                try await Outline.parse(markdown) == core.parseOutline(markdown),
                "\(markdown.debugDescription)")
        }
    }
}
