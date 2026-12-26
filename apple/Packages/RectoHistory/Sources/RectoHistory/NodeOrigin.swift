import Foundation

public func isSuggestionOrigin(_ origin: String) -> Bool {
  origin.wholeMatch(of: /review:.*|ai:review:\S+/) != nil
}

public func isKeptDraft(_ node: DocNode) -> Bool {
  node.origin == "server" && node.parentNodeId != nil
}

public func ownerOrigin(_ origin: String) -> String {
  origin.replacing(/^(ai:)?(?=review:)|^(?=server$)/) { "\($0.output.0) " }
}
