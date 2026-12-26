import Foundation

public func isSuggestionOrigin(_ origin: String) -> Bool {
  origin.wholeMatch(of: /review:.*|ai:review:\S+/) != nil
}

public func ownerOrigin(_ origin: String) -> String {
  origin.replacing(/^(ai:)?review:/) { "\($0.output.1 ?? "") review:" }
}
