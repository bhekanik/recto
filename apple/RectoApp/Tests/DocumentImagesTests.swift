import Foundation
import Testing
@testable import Recto

@Suite("Images in synced drafts")
struct DocumentImagesTests {
    @Test("image uploads go to the authenticated deployment’s HTTP action")
    func endpoint() throws {
        #expect(try DocumentImage.endpoint("https://example.convex.cloud").absoluteString
                == "https://example.convex.site/upload-image")
        for address in ["http://example.convex.cloud", "https://example.convex.cloud.invalid", "https://invalid"] {
            #expect(throws: DocumentImageError.self) { try DocumentImage.endpoint(address) }
        }
    }

    @Test("invalid files and oversized files are rejected before an upload")
    func fileLimits() {
        #expect(throws: DocumentImageError.self) { try DocumentImage(Data("text".utf8), name: "photo.png") }
        #expect(throws: DocumentImageError.self) { try DocumentImage(Data(count: 20 * 1024 * 1024 + 1), name: nil) }
    }

    @Test("the filename cannot end the image and start another link")
    func imageText() throws {
        let url = try #require(URL(string: "https://example.com/(photo)"))
        let text = try DocumentImage.markdown(name: "a](bad)\n[b", url: url)
        #expect(text == "![a\\](bad) \\[b](https://example.com/%28photo%29)")
    }

    @Test("typing before or after the image keeps the intended insertion point")
    func mappedRange() {
        let range = NSRange(location: 2, length: 3)
        #expect(DocumentImage.target(range, from: "a cat", to: "👋a cat") == NSRange(location: 4, length: 3))
        #expect(DocumentImage.target(range, from: "a cat", to: "a cat!") == range)
        #expect(DocumentImage.target(range, from: "a cat", to: "a dog") == nil)
    }
}
