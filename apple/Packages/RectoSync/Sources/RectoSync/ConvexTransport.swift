import Combine
@preconcurrency import ConvexMobile
import Foundation
import RectoAuth
import RectoHistory
import RectoStore

/// Everything the app is allowed to say to Convex.
///
/// A protocol so the sync engine can be driven by a fake in tests; the live
/// implementation is `ConvexTransport`.
public protocol RectoTransport: Actor {
  func createDocument(title: String, documentUuid: String) async throws -> CreateDocumentResponse
  func commitEdit(_ request: CommitEditRequest) async throws -> CommitEditResponse
  /// Move the server's pointer. `expectedPointerRevision` is a compare-and-set
  /// on `documents.pointerRevision`; omitting it selects the server's legacy
  /// wall-clock rule, which loses to any write that lands after the caller
  /// captured its timestamp.
  func updateCurrentNodeId(
    documentId: String, currentNodeId: String, markdown: String, wordCount: Int,
    updatedAt: Double, expectedPointerRevision: Double?, title: String?,
    clientMutationId: String?, textSeenAt: Double?
  ) async throws -> UpdateCurrentNodeResponse
  func updateMarkdown(
    documentId: String, markdown: String, wordCount: Int, expectedUpdatedAt: Double,
    expectedHeadNodeId: String?, title: String?, textSeenAt: Double?
  ) async throws -> UpdateMarkdownResponse
  /// `docNodes.append`: upload a node without touching `currentNodeId`.
  func appendNode(documentId: String, node: CommitEditRequest) async throws
  func rename(documentId: String, title: String) async throws
  func remove(documentId: String) async throws
  func recordWritingStat(date: String, words: Int) async throws
  /// `docNodes.newestPosition`: 0 for a document without nodes.
  func newestNodePosition(documentId: String) async throws -> Double
  func getDocument(documentId: String) async throws -> RemoteDocument?

  /// `documents.list`. Terminates permanently on a server error — the caller
  /// re-subscribes on auth transitions rather than assuming it self-heals.
  func documentsStream() -> AsyncThrowingStream<[RemoteDocumentSummary], any Error>
  /// `docNodes.listRange`.
  func nodePages(documentId: String, range: NodeRange) -> AsyncThrowingStream<NodePage, any Error>
  /// Re-authenticate from the keychain session. Idempotent.
  @discardableResult
  func loginFromCache() async -> Bool
}

/// The argument bundle for `documents.commitEdit`.
public struct CommitEditRequest: Sendable, Equatable {
  public var documentId: String
  public var nodeId: String
  public var parentNodeId: String?
  public var patch: String
  public var snapshot: String?
  public var selection: NodeSelection?
  public var origin: String
  public var createdAt: Double
  public var markdown: String
  public var wordCount: Int
  public var title: String?
  public var expectedHeadNodeId: String
  public var clientMutationId: String
  public var writing: String?
  public var textSeenAt: Double?

  public init(
    documentId: String, nodeId: String, parentNodeId: String?, patch: String, snapshot: String?,
    selection: NodeSelection?, origin: String, createdAt: Double, markdown: String,
    wordCount: Int, title: String? = nil, expectedHeadNodeId: String,
    clientMutationId: String, writing: String? = nil, textSeenAt: Double? = nil
  ) {
    self.documentId = documentId
    self.nodeId = nodeId
    self.parentNodeId = parentNodeId
    self.patch = patch
    self.snapshot = snapshot
    self.selection = selection
    self.origin = origin
    self.createdAt = createdAt
    self.markdown = markdown
    self.wordCount = wordCount
    self.title = title
    self.expectedHeadNodeId = expectedHeadNodeId
    self.clientMutationId = clientMutationId
    self.writing = writing
    self.textSeenAt = textSeenAt
  }

  /// `docNodes.append` arguments: the node, flat, and nothing about the head.
  package var appendArgs: [String: ConvexEncodable?] {
    var args: [String: ConvexEncodable?] = [
      "documentId": documentId,
      "nodeId": nodeId,
      "parentNodeId": parentNodeId,
      "patch": patch,
      "selection": selection.map {
        ["anchor": Double($0.anchor), "head": Double($0.head)] as [String: ConvexEncodable?]
      },
      "origin": origin,
      "createdAt": createdAt,
    ]
    if let snapshot { args["snapshot"] = snapshot }
    if let writing { args["writing"] = writing }
    return args
  }

  /// Convex arguments.
  ///
  /// Every numeric field is a `Double`. `Int` encodes as Convex `$integer`
  /// (a BigInt) and `v.number()` rejects it outright — the N0a spike's sharpest
  /// trap, because the error surfaces as an opaque mutation failure.
  package var convexArgs: [String: ConvexEncodable?] {
    var node: [String: ConvexEncodable?] = [
      "nodeId": nodeId,
      "parentNodeId": parentNodeId,
      "patch": patch,
      "selection": selection.map {
        ["anchor": Double($0.anchor), "head": Double($0.head)] as [String: ConvexEncodable?]
      },
      "origin": origin,
      "createdAt": createdAt,
    ]
    // `v.optional()` means "absent", not "null": sending null fails validation.
    if let snapshot { node["snapshot"] = snapshot }
    if let writing { node["writing"] = writing }

    var args: [String: ConvexEncodable?] = [
      "documentId": documentId,
      "node": node,
      "markdown": markdown,
      "wordCount": Double(wordCount),
      "expectedHeadNodeId": expectedHeadNodeId,
      "clientMutationId": clientMutationId,
    ]
    if let title { args["title"] = title }
    if let textSeenAt { args["textSeenAt"] = textSeenAt }
    return args
  }
}

/// Owns the `ConvexClient`.
///
/// `ConvexClient` is a non-`Sendable` class whose async methods are nonisolated,
/// and `@preconcurrency import` is the only reason Swift 6 accepts passing it
/// into them. Convex issues #21/#26 (auth-bridge thread safety) are unresolved,
/// so every touch of the client happens on this one actor and the instance is
/// never handed to another isolation domain.
public actor ConvexTransport: RectoTransport {
  let client: ConvexClientWithAuth<String>

  public init(deploymentURL: String, authProvider: ConvexTemplateAuthProvider) async {
    let client = ConvexClientWithAuth<String>(
      deploymentUrl: deploymentURL, authProvider: authProvider)
    self.client = client
    await authProvider.bind(client: client)
  }

  /// Only exists so a test can prove construction completed without touching
  /// an unconfigured Clerk.
  var liveSubscriptionCountForTesting: Int { 0 }

  /// A Convex `ConvexError` carrying one of our `{code, message}` refusals, as
  /// a `ServerRefusal`; anything else unchanged.
  ///
  /// The translation belongs here rather than in `SyncEngine`: the engine's
  /// retry policy should not have to know what shape this particular SDK gives
  /// a server error. An unrecognised failure is rethrown untouched and keeps
  /// its retry.
  private nonisolated static func mapped(_ error: any Error) -> any Error {
    guard case ClientError.ConvexError(let data)? = error as? ClientError,
      let refusal = ServerRefusal(convexErrorData: data)
    else { return error }
    return refusal
  }

  /// Re-authenticate from the keychain session. Safe to call repeatedly.
  ///
  /// Through the coordinator: foreground resume and auth-error recovery both
  /// land here while Clerk's `.sessionChanged` may be driving a login of its
  /// own, and convex-swift's auth bridge does not survive two at once.
  @discardableResult
  public func loginFromCache() async -> Bool {
    let outcome = OutcomeBox()
    let client = self.client
    await ConvexAuthCoordinator.shared.perform {
      if case .success = await client.loginFromCache() { await outcome.succeed() }
    }
    return await outcome.value
  }

  public func logout() async {
    let client = self.client
    await ConvexAuthCoordinator.shared.perform { await client.logout() }
  }

  // MARK: - Subscriptions

  /// `documents.list`, as an async sequence.
  ///
  /// A Convex subscription is a Combine publisher that **terminates permanently
  /// on a server error** — a sign-out race that produces `Unauthenticated`
  /// completes the stream and it never comes back. Callers must re-subscribe on
  /// every auth transition rather than assume it self-heals.
  public func documentsStream() -> AsyncThrowingStream<[RemoteDocumentSummary], any Error> {
    stream(client.subscribe(to: ConvexFunction.documentsList, yielding: [RemoteDocumentSummary].self))
  }

  public func nodePages(documentId: String, range: NodeRange)
    -> AsyncThrowingStream<NodePage, any Error>
  {
    stream(
      client.subscribe(
        to: ConvexFunction.docNodesListRange,
        with: ["documentId": documentId, "after": range.after, "through": range.through],
        yielding: NodePage.self))
  }

  public func writingStatsStream() -> AsyncThrowingStream<[RemoteWritingStat], any Error> {
    stream(
      client.subscribe(to: ConvexFunction.writingStatsList, yielding: [RemoteWritingStat].self))
  }

  /// `connecting` / `connected`, for the status bar and to trigger a drain.
  public func webSocketStateStream() -> AsyncStream<WebSocketState> {
    let publisher = client.watchWebSocketState()
    return AsyncStream { continuation in
      let subscription = CancellationBox(publisher.sink { continuation.yield($0) })
      continuation.onTermination = { _ in subscription.cancel() }
    }
  }

  private func stream<T: Sendable>(_ publisher: AnyPublisher<T, ClientError>)
    -> AsyncThrowingStream<T, any Error>
  {
    AsyncThrowingStream { continuation in
      let subscription = CancellationBox(
        publisher.sink(
          receiveCompletion: { completion in
            switch completion {
            case .finished: continuation.finish()
            case .failure(let error): continuation.finish(throwing: error)
            }
          },
          receiveValue: { continuation.yield($0) }))
      continuation.onTermination = { _ in subscription.cancel() }
    }
  }

  // MARK: - Queries and mutations

  /// convex-swift has no one-shot query call — a query is always a subscription
  /// (issue #20, no cache either). A single read takes the first value and
  /// cancels, which the publisher's `receiveCancel` turns into an unsubscribe.
  static func firstValue<T: Sendable>(_ stream: AsyncThrowingStream<T, any Error>) async throws
    -> T
  {
    for try await value in stream { return value }
    try Task.checkCancellation()
    throw RemoteCallError(code: nil, message: "The server closed a read without an answer.")
  }

  public func getDocument(documentId: String) async throws -> RemoteDocument? {
    try await Self.firstValue(
      stream(
        client.subscribe(
          to: ConvexFunction.documentsGet, with: ["documentId": documentId],
          yielding: RemoteDocument?.self)))
  }

  public func newestNodePosition(documentId: String) async throws -> Double {
    try await Self.firstValue(
      stream(
        client.subscribe(
          to: ConvexFunction.docNodesNewestPosition, with: ["documentId": documentId],
          yielding: Double.self)))
  }

  public func createDocument(title: String, documentUuid: String) async throws
    -> CreateDocumentResponse
  {
    do {
      return try await client.mutation(
        ConvexFunction.documentsCreate,
        with: ["title": title, "documentUuid": documentUuid])
    } catch {
      throw Self.mapped(error)
    }
  }

  public func commitEdit(_ request: CommitEditRequest) async throws -> CommitEditResponse {
    do {
      return try await client.mutation(
        ConvexFunction.documentsCommitEdit, with: request.convexArgs)
    } catch {
      throw Self.mapped(error)
    }
  }

  public func updateCurrentNodeId(
    documentId: String, currentNodeId: String, markdown: String, wordCount: Int,
    updatedAt: Double, expectedPointerRevision: Double?, title: String? = nil,
    clientMutationId: String? = nil, textSeenAt: Double? = nil
  ) async throws -> UpdateCurrentNodeResponse {
    let args = Self.pointerMoveArgs(
      documentId: documentId, currentNodeId: currentNodeId, markdown: markdown,
      wordCount: wordCount, updatedAt: updatedAt,
      expectedPointerRevision: expectedPointerRevision, title: title,
      clientMutationId: clientMutationId, textSeenAt: textSeenAt)
    do {
      return try await client.mutation(ConvexFunction.documentsUpdateCurrentNodeId, with: args)
    } catch {
      throw Self.mapped(error)
    }
  }

  package static func pointerMoveArgs(
    documentId: String, currentNodeId: String, markdown: String, wordCount: Int,
    updatedAt: Double, expectedPointerRevision: Double?, title: String?,
    clientMutationId: String?, textSeenAt: Double?
  ) -> [String: ConvexEncodable?] {
    var args: [String: ConvexEncodable?] = [
      "documentId": documentId,
      "currentNodeId": currentNodeId,
      "markdown": markdown,
      "wordCount": Double(wordCount),
      "updatedAt": updatedAt,
    ]
    // `v.optional()` means absent, not null: sending null fails validation, and
    // an absent revision is what puts the server back on the wall-clock rule.
    if let expectedPointerRevision { args["expectedPointerRevision"] = expectedPointerRevision }
    if let title { args["title"] = title }
    if let clientMutationId { args["clientMutationId"] = clientMutationId }
    if let textSeenAt { args["textSeenAt"] = textSeenAt }
    return args
  }

  public func updateMarkdown(
    documentId: String, markdown: String, wordCount: Int, expectedUpdatedAt: Double,
    expectedHeadNodeId: String?, title: String?, textSeenAt: Double? = nil
  ) async throws -> UpdateMarkdownResponse {
    let args = Self.draftSaveArgs(
      documentId: documentId, markdown: markdown, wordCount: wordCount,
      expectedUpdatedAt: expectedUpdatedAt, expectedHeadNodeId: expectedHeadNodeId,
      title: title, textSeenAt: textSeenAt)
    do {
      return try await client.mutation(ConvexFunction.documentsUpdateMarkdown, with: args)
    } catch {
      throw Self.mapped(error)
    }
  }

  package static func draftSaveArgs(
    documentId: String, markdown: String, wordCount: Int, expectedUpdatedAt: Double,
    expectedHeadNodeId: String?, title: String?, textSeenAt: Double?
  ) -> [String: ConvexEncodable?] {
    var args: [String: ConvexEncodable?] = [
      "documentId": documentId,
      "markdown": markdown,
      "wordCount": Double(wordCount),
      "expectedUpdatedAt": expectedUpdatedAt,
    ]
    // Without this the server accepts a draft written against a branch that is
    // no longer the head, leaving `documents.markdown` detached from
    // `currentNodeId`.
    if let expectedHeadNodeId { args["expectedHeadNodeId"] = expectedHeadNodeId }
    if let title { args["title"] = title }
    if let textSeenAt { args["textSeenAt"] = textSeenAt }
    return args
  }

  public func appendNode(documentId: String, node: CommitEditRequest) async throws {
    do {
      let _: ConvexVoid = try await client.mutation(
        ConvexFunction.docNodesAppend, with: node.appendArgs)
    } catch {
      throw Self.mapped(error)
    }
  }

  public func rename(documentId: String, title: String) async throws {
    do {
      let _: ConvexVoid = try await client.mutation(
        ConvexFunction.documentsRename, with: ["documentId": documentId, "title": title])
    } catch {
      throw Self.mapped(error)
    }
  }

  public func remove(documentId: String) async throws {
    do {
      let _: ConvexVoid = try await client.mutation(
        ConvexFunction.documentsRemove, with: ["documentId": documentId])
    } catch {
      throw Self.mapped(error)
    }
  }

  public func recordWritingStat(date: String, words: Int) async throws {
    do {
      let _: ConvexVoid = try await client.mutation(
        ConvexFunction.writingStatsRecord, with: ["date": date, "words": Double(words)])
    } catch {
      throw Self.mapped(error)
    }
  }
}

/// `AnyCancellable` is not `Sendable`, but `cancel()` is documented as
/// thread-safe and the box is only ever touched by the stream's termination
/// handler — which is exactly where the subscription has to be torn down.
final class CancellationBox: @unchecked Sendable {
  private let cancellable: AnyCancellable

  init(_ cancellable: AnyCancellable) { self.cancellable = cancellable }

  func cancel() { cancellable.cancel() }
}

/// Carries a result out of the coordinator's `@Sendable` closure.
private actor OutcomeBox {
  private(set) var value = false
  func succeed() { value = true }
}
