import Foundation

/// Part of a document's history, by the server's own insertion time: after
/// `after`, up to and including `through`, or open-ended when that is nil.
public struct NodeRange: Hashable, Sendable {
  public let after: Double
  public let through: Double?

  public init(after: Double, through: Double?) {
    self.after = after
    self.through = through
  }
}

/// One `docNodes.listRange` answer. `next` is where the page stopped early.
public struct NodePage: Decodable, Equatable, Sendable {
  public let nodes: [RemoteNode]
  public let next: Double?

  public init(nodes: [RemoteNode], next: Double?) {
    self.nodes = nodes
    self.next = next
  }
}

/// Nodes from every range up to the present, with no gap between them.
public struct RemoteHistory: Sendable {
  public let nodes: [RemoteNode]
  /// Everything up to here has been read. The nodes can also hold newer ones.
  public let position: Double

  /// Only for a history read from the start.
  var isMissingParents: Bool {
    let nodeIds = Set(nodes.map(\.nodeId))
    return nodes.contains { node in node.parentNodeId.map { !nodeIds.contains($0) } ?? false }
  }
}

extension RectoTransport {
  func nodePage(documentId: String, range: NodeRange) async throws -> NodePage {
    for try await page in nodePages(documentId: documentId, range: range) { return page }
    try Task.checkCancellation()
    throw RemoteCallError(code: nil, message: "The server closed a read without an answer.")
  }

  /// Read the history once, page by page.
  public func history(documentId: String, after start: Double = 0) async throws -> RemoteHistory {
    let newest = try await newestNodePosition(documentId: documentId)
    var nodes: [RemoteNode] = []
    var position = start
    while position < newest {
      let page = try await nodePage(
        documentId: documentId, range: NodeRange(after: position, through: newest))
      nodes += page.nodes
      position = page.next ?? newest
    }
    while true {
      let page = try await nodePage(
        documentId: documentId, range: NodeRange(after: position, through: nil))
      nodes += page.nodes
      guard let next = page.next else { return RemoteHistory(nodes: nodes, position: position) }
      position = next
    }
  }

  /// Keep the history live from `start` on. Port of `lib/history/history-ranges.ts`
  /// (ADR-44): every range stays subscribed, because a node can be committed
  /// after one with a later position, and `onChange` runs only while the ranges
  /// have no gap. It gets the nodes of the pages that changed since it last ran:
  /// the Convex client yields every page again on each change to any of them.
  func followHistory(
    documentId: String, after start: Double,
    onChange: @Sendable (RemoteHistory) async throws -> Void
  ) async throws {
    let newest = try await newestNodePosition(documentId: documentId)
    var ranges =
      newest > start
      ? [NodeRange(after: start, through: newest), NodeRange(after: newest, through: nil)]
      : [NodeRange(after: start, through: nil)]
    var loaded: [NodeRange: NodePage] = [:]
    var changed: Set<NodeRange> = []
    let (pages, feed) = AsyncThrowingStream<(NodeRange, NodePage), any Error>.makeStream()

    try await withThrowingTaskGroup(of: Void.self) { group in
      defer { group.cancelAll() }
      for range in ranges {
        group.addTask { await self.forward(range, of: documentId, to: feed) }
      }
      for try await (range, page) in pages {
        guard loaded[range] != page else { continue }
        loaded[range] = page
        changed.insert(range)

        let gaps = Self.gaps(in: ranges, loaded: loaded)
        for gap in gaps {
          group.addTask { await self.forward(gap, of: documentId, to: feed) }
        }
        ranges = (ranges + gaps).sorted { $0.after < $1.after }
        guard gaps.isEmpty, ranges.allSatisfy({ loaded[$0] != nil }), let last = ranges.last
        else { continue }
        let nodes = ranges.filter(changed.contains).flatMap { loaded[$0]?.nodes ?? [] }
        try await onChange(RemoteHistory(nodes: nodes, position: last.after))
        changed = []
      }
    }
  }

  private static func gaps(in ranges: [NodeRange], loaded: [NodeRange: NodePage]) -> [NodeRange] {
    ranges.enumerated().compactMap { index, range in
      guard let next = loaded[range]?.next else { return nil }
      guard index + 1 < ranges.count else { return NodeRange(after: next, through: nil) }
      let following = ranges[index + 1].after
      return following > next ? NodeRange(after: next, through: following) : nil
    }
  }

  private func forward(
    _ range: NodeRange, of documentId: String,
    to feed: AsyncThrowingStream<(NodeRange, NodePage), any Error>.Continuation
  ) async {
    do {
      for try await page in nodePages(documentId: documentId, range: range) {
        feed.yield((range, page))
      }
      feed.finish()
    } catch {
      feed.finish(throwing: error)
    }
  }
}
