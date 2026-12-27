import Foundation
import Testing
@testable import RectoCoreJS

@Test("A Mac metaphor decision adds one flag and changing the decision removes it")
func metaphorDecision() async throws {
    let core = try RectoCore()
    let text = "Time flies."
    let review = #"{"pass":"metaphors","text":"Time flies.","findings":[{"from":0,"to":10,"group":0,"reason":"Time has wings."}]}"#
    let start = try await core.labReview(review, markdown: text, action: "start")
    let flagged = try await core.labReview(start, markdown: text, action: "rework")
    struct Result: Decodable { let text: String }
    let next = try JSONDecoder().decode(Result.self, from: Data(flagged.utf8))
    let flags = try await core.findFlags(next.text)
    #expect(flags.map(\.note) == ["Rework the metaphor: Time flies"])
    let again = try await core.labReview(flagged, markdown: next.text, action: "start")
    let kept = try await core.labReview(again, markdown: next.text, action: "keep")
    let final = try JSONDecoder().decode(Result.self, from: Data(kept.utf8))
    #expect(final.text == text)
}
