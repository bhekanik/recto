//
//  StorageFrontmatterTests.swift
//  RectoEditorTests
//
//  The document header's data contract. Design §4.2 renders frontmatter as the
//  header (title, subtitle, newsletter subject and preview) rather than as
//  YAML, and the editor hides the block from the body — so the parsed fields
//  have to be available from the storage, and have to stay correct as the
//  reader edits them. The header VIEW is stage 2; this is what it will read.
//

import Foundation
import MarkdownEngine
import Testing
@testable import RectoEditor

@MainActor
@Suite("Document header data")
struct StorageFrontmatterTests {

    private static let document = """
    ---
    title: The Varve Record
    subtitle: A year in a millimetre
    subject: Issue 12 — reading lake beds
    preview: What a millimetre of silt remembers
    ---

    Body after frontmatter.
    """

    @Test("the four header fields are available as soon as the storage exists")
    func fieldsAvailableAtInit() throws {
        let storage = RectoTextStorage(documentId: "d", markdown: Self.document)
        let header = try #require(storage.frontmatter)
        #expect(header.title == "The Varve Record")
        #expect(header.subtitle == "A year in a millimetre")
        #expect(header.subject == "Issue 12 — reading lake beds")
        #expect(header.preview == "What a millimetre of silt remembers")
    }

    @Test("a document with no frontmatter has no header")
    func noFrontmatterNoHeader() {
        #expect(RectoTextStorage(documentId: "d", markdown: "# Just a heading\n").frontmatter == nil)
        #expect(RectoTextStorage(documentId: "d").frontmatter == nil)
    }

    @Test("assigning markdown re-reads the header")
    func assignmentUpdatesHeader() {
        let storage = RectoTextStorage(documentId: "d", markdown: Self.document)
        storage.markdown = Self.document.replacingOccurrences(
            of: "title: The Varve Record", with: "title: Varves")
        #expect(storage.frontmatter?.title == "Varves")
        #expect(storage.frontmatter?.subtitle == "A year in a millimetre")
    }

    @Test("patching a field re-reads the header, with the editor attached")
    func patchUpdatesHeader() {
        let harness = EditorHarness(markdown: Self.document)
        let range = (harness.storage.markdown as NSString).range(of: "Issue 12 — reading lake beds")
        #expect(harness.storage.apply(MarkdownTextPatch(range: range, replacement: "Issue 13")))
        #expect(harness.storage.frontmatter?.subject == "Issue 13")
        #expect(harness.storage.frontmatter?.title == "The Varve Record")
    }

    @Test("deleting the block clears the header")
    func deletingBlockClearsHeader() {
        let storage = RectoTextStorage(documentId: "d", markdown: Self.document)
        #expect(storage.frontmatter != nil)
        storage.markdown = "Body after frontmatter.\n"
        #expect(storage.frontmatter == nil)
    }

    @Test("the header claims exactly the block, never the body")
    func rangeClaimsTheBlockOnly() throws {
        let storage = RectoTextStorage(documentId: "d", markdown: Self.document)
        let header = try #require(storage.frontmatter)
        let claimed = (storage.markdown as NSString).substring(with: header.range)
        #expect(claimed.hasPrefix("---\n"))
        #expect(claimed.hasSuffix("---\n"))
        #expect(!claimed.contains("Body after frontmatter."))
    }

    @Test("the editor hides the block from the body but keeps every character")
    func blockIsHiddenNotRemoved() throws {
        let harness = EditorHarness(markdown: Self.document)
        // The string is the document: hiding is an attribute, never a deletion.
        #expect(harness.textView.string == Self.document)
        let storage = try #require(harness.textView.textStorage)
        let header = try #require(harness.storage.frontmatter)
        for index in header.range.location..<NSMaxRange(header.range) {
            let isNewline = CharacterSet.newlines.contains(
                UnicodeScalar((storage.string as NSString).character(at: index)) ?? " ")
            #expect(isNewline || ReaderView.isHidden(storage, at: index),
                    "character \(index) of the frontmatter block is visible")
        }
    }

    private struct HeaderFixture: Decodable {
        struct Case: Decodable {
            let name: String
            let markdown: String
            let isHeader: Bool
        }
        let cases: [Case]
    }

    private static func headerCases() throws -> [HeaderFixture.Case] {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let url = root.appending(path: "packages/editor-fixtures/header.json")
        return try JSONDecoder().decode(HeaderFixture.self, from: Data(contentsOf: url)).cases
    }

    @Test("reads a passage between two rules as text, as the web does")
    func matchesWebHeaderCases() throws {
        // The engine hides a block that ends with `...`, so the header view must
        // show it until docs/issues/mac-editor-hides-an-opening-passage.md closes.
        let cases = try Self.headerCases().filter { !$0.markdown.contains("\n...\n") }
        for testCase in cases {
            #expect(
                (Frontmatter.parse(testCase.markdown) != nil) == testCase.isHeader,
                "\(testCase.name)")
        }
    }

    @Test("only spaces and tabs may follow a rule")
    func otherSpacesDoNotFollowARule() {
        #expect(Frontmatter.parse("---\u{00A0}\ntitle: Hi\n---\n\nBody.\n") == nil)
        #expect(Frontmatter.parse("---\ntitle: Hi\n---\u{00A0}\n\nBody.\n") == nil)
    }

    @Test("shows the title of a block that ends with dots, which the engine hides")
    func dotsStillEndABlock() {
        #expect(Frontmatter.parse("---\ntitle: Hi\n...\n\nBody.\n")?.title == "Hi")
    }

    @Test("typing below an opening passage changes nothing in it", arguments: [Presentation.rich, .raw])
    func typingKeepsAnOpeningPassage(presentation: Presentation) throws {
        for testCase in try Self.headerCases() {
            let markdown = testCase.markdown + "Edit here."
            let harness = EditorHarness(markdown: markdown, presentation: presentation)
            let end = NSRange(location: (markdown as NSString).length, length: 0)
            harness.textView.setSelectedRange(end)
            harness.textView.insertText(" now", replacementRange: end)
            #expect(harness.textView.string == markdown + " now", "\(testCase.name)")
            #expect(harness.storage.markdown == markdown + " now", "\(testCase.name)")
        }
    }
}
