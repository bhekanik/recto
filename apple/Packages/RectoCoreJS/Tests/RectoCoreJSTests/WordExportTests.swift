import Foundation
import RectoCoreJS
import Testing

@Test("The bundled renderer creates a Word archive in JavaScriptCore without a network connection")
func localWordExport() async throws {
    let data = try await WordExport.render(
        markdown: "# Café\n\n[link](/here)\n\nBody[^1]\n\n[^1]: Note", title: "Draft")
    #expect(data.starts(with: [0x50, 0x4b, 0x03, 0x04]))
    #expect(data.range(of: Data("word/document.xml".utf8)) != nil)
    #expect(data.range(of: Data("word/footnotes.xml".utf8)) != nil)
}
