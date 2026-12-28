import Foundation
import RectoSync

/// A `RectoAPI` that records every call and answers with JSON scripted per
/// function name, decoded the way the SDK decodes Convex results. For the
/// features that talk to the server (versions, sharing, comments, AI).
actor ScriptedAPI: RectoAPI {
    struct Call: Equatable {
        let name: String
        let args: [String: ConvexValue]
    }

    private(set) var calls: [Call] = []
    /// Subscriptions that a caller cancelled or let go.
    private(set) var ended: [String] = []
    private var responses: [String: String] = [:]
    private var failures: [String: RemoteCallError] = [:]
    private var held: [String: [CheckedContinuation<Void, Never>]] = [:]
    private var subscribers: [String: [@Sendable (Data) -> Void]] = [:]

    /// `json` is the function's return value, e.g. `"null"` or `#"{"versionId":"v1"}"#`.
    func respond(_ name: String, json: String) {
        failures.removeValue(forKey: name)
        responses[name] = json
    }

    /// Answers like `respond`, and sends the new value to open subscriptions.
    func push(_ name: String, json: String) {
        responses[name] = json
        for send in subscribers[name] ?? [] { send(Data(json.utf8)) }
    }

    func fail(_ name: String, _ error: RemoteCallError) {
        failures[name] = error
    }

    func clearFailure(_ name: String) {
        failures.removeValue(forKey: name)
    }

    /// Calls to `name` are recorded, then wait for `release`.
    func hold(_ name: String) { held[name] = [] }

    func release(_ name: String) {
        for waiter in held.removeValue(forKey: name) ?? [] { waiter.resume() }
    }

    private func pass(_ name: String) async {
        guard held[name] != nil else { return }
        await withCheckedContinuation { held[name]?.append($0) }
    }

    func calls(to name: String) -> [Call] {
        calls.filter { $0.name == name }
    }

    private func answerWhenReleased<T: Decodable>(_ name: String, _ args: [String: ConvexValue]) async throws -> T {
        calls.append(Call(name: name, args: args))
        await pass(name)
        return try reply(name)
    }

    private func answer<T: Decodable>(_ name: String, _ args: [String: ConvexValue]) throws -> T {
        calls.append(Call(name: name, args: args))
        return try reply(name)
    }

    private func reply<T: Decodable>(_ name: String) throws -> T {
        if let failure = failures[name] { throw failure }
        let json = responses[name] ?? "null"
        if T.self == ConvexVoid.self { return ConvexVoid() as! T }
        return try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    func query<T: Decodable & Sendable>(_ name: String, args: [String: ConvexValue]) async throws -> T {
        try await answerWhenReleased(name, args)
    }

    func subscribe<T: Decodable & Sendable>(_ name: String, args: [String: ConvexValue])
        -> AsyncThrowingStream<T, any Error>
    {
        let result: Result<T, any Error> = Result { try answer(name, args) }
        let (stream, continuation) = AsyncThrowingStream<T, any Error>.makeStream()
        switch result {
        case .success(let value):
            continuation.yield(value)
            continuation.onTermination = { _ in Task { await self.end(name) } }
            subscribers[name, default: []].append { data in
                continuation.yield(with: Result { try JSONDecoder().decode(T.self, from: data) })
            }
        case .failure(let error): continuation.finish(throwing: error)
        }
        return stream
    }

    private func end(_ name: String) { ended.append(name) }

    func mutation<T: Decodable & Sendable>(_ name: String, args: [String: ConvexValue]) async throws -> T {
        try await answerWhenReleased(name, args)
    }

    func action<T: Decodable & Sendable>(_ name: String, args: [String: ConvexValue]) async throws -> T {
        try await answerWhenReleased(name, args)
    }
}
