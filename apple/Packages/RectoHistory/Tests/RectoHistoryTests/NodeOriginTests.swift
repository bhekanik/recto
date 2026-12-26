import Testing

@testable import RectoHistory

@Suite("node origins")
struct NodeOriginTests {
  @Test("an owner's label never reads as a suggestion, and every other origin stays as it is")
  func ownerLabels() {
    for label in ["ai:review: x", "ai:review:x", "review:x", "ai:review:", "review:"] {
      #expect(!isSuggestionOrigin(ownerOrigin(label)), "\(label)")
    }
    #expect(ownerOrigin("ai:review:x") == "ai: review:x")
    #expect(ownerOrigin("review:x") == " review:x")
    #expect(ownerOrigin("server") == " server")
    for origin in ["ai:Tighten", "ai:a review: x", "review-accept", "mac", "restore", "server-1"] {
      #expect(ownerOrigin(origin) == origin)
    }
  }

  @Test("only a reviewer's edits and the reviewer model's edits are suggestions")
  func suggestions() {
    for origin in ["review:user_1", "review:", "ai:review:model-1"] { #expect(isSuggestionOrigin(origin)) }
    for origin in ["ai:review: x", "ai:review:two words", "review-accept", "ai:rewrite", "mac"] {
      #expect(!isSuggestionOrigin(origin))
    }
  }
}
