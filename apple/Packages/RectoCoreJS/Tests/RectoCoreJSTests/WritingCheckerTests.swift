#if os(macOS)
import AppKit
import Testing
@testable import RectoCoreJS

@MainActor
@Test("The offline checker runs Harper, style and readability in WebKit")
func offlineProofing() async throws {
    _ = NSApplication.shared
    let markdown = "The qzxplonk is very slow. This is a apple. `qzxxbad`"
    func check(_ words: [String]) async throws -> String {
        try await WritingChecker.shared.check(markdown, options: """
        {"correctness":true,"style":{"passive":true,"readability":true,"adverb":true,"weasel":true},
        "variety":"american","audience":"general","dictionary":\(words),"checksOff":[]}
        """)
    }
    let first = try await check([])
    #expect(first.contains(#""engine":"ready""#))
    #expect(first.contains(#""text":"qzxplonk""#))
    #expect(!first.contains("qzxxbad"))
    #expect(first.contains(#""text":"very""#))
    #expect(first.contains(#""suggestion":"an""#))
    #expect(first.contains(#""sentences":2"#))
    let next = try await check(["qzxplonk"])
    #expect(!next.contains(#""text":"qzxplonk""#))
}
#endif
