import Foundation
import OSLog
import RectoHistory
import RectoCoreJS
import RectoStore
import RectoSync

/// What the editor and the UI read.
public struct DocumentState: Sendable, Equatable {
  public var localId: String
  public var convexId: String?
  public var title: String
  public var titleMode: TitleMode
  /// The text the editor should show: the pending draft when there is one,
  /// otherwise the materialized head.
  public var markdown: String
  public var head: String
  public var wordCount: Int
  public var syncState: SyncState
  public var divergence: Divergence?
  public var syncBlock: SyncBlock?
  public var canUndo: Bool
  public var canRedo: Bool
  /// Alternatives for `markdown`, in its UTF-16 offsets.
  public var writing: WritingState = WritingState()
  public var textRevision: Int?
  /// Counts up with each state a session builds. ``DocumentSession/states`` can
  /// deliver a state after a direct read already gave a newer one.
  public var order: Int = 0
}

/// A queued change the server will never take as it is, so nothing in this
/// document syncs. Nil in ``DocumentState`` while the queue only waits for a retry.
public enum SyncBlock: Sendable, Equatable {
  /// Shorter text clears it: the next commit replaces the refused one.
  case tooLarge
  /// The document was deleted on another device.
  case documentDeleted
  case unsendable

  init(parkedReason: String) {
    let code = parkedReason.split(separator: ":").first.map(String.init)
    self =
      switch code.flatMap(ServerRefusal.Code.init(rawValue:)) {
      case .tooLarge: .tooLarge
      case .notFound: .documentDeleted
      default: .unsendable
      }
  }
}

/// Two heads that neither reaches the other. Both stay in the DAG; the UI's
/// compare sheet decides (plan 023 §4.4).
public struct Divergence: Sendable, Equatable {
  public var localHeadNodeId: String
  public var remoteHeadNodeId: String
  /// Nearest common ancestor — the base a three-way compare needs.
  public var baseNodeId: String?
}

public enum WritingError: Error, LocalizedError, Equatable, Sendable {
  case tooLarge
  public var errorDescription: String? { "Alternatives for this draft exceed 64 KiB. Remove some before adding more." }
}

public enum SessionError: LocalizedError, Equatable, Sendable {
  case notOpen
  case editableHolderExists(String)
  /// The session is frozen while sign-out decides what to do with unsent work.
  case frozen
  /// The mirror this session was reading has been purged by an identity change.
  /// Ask the registry for a new session; this one will never work again.
  case invalidated
  case documentMissing(String)
  /// The conflict names a remote head whose nodes have not been mirrored yet.
  case otherVersionMissing

  public var errorDescription: String? {
    switch self {
    case .notOpen: "This document is closed. Open it again to make changes."
    case .editableHolderExists: "This document is already open for editing in another window."
    case .frozen: "Recto can’t save changes while it signs you in or out. Try again in a moment."
    case .invalidated: "You signed out since this document was opened. Open it again."
    case .documentMissing: "This document is no longer on this Mac."
    case .otherVersionMissing:
      "The other version hasn’t reached this Mac yet. Check that you’re online, then choose again."
    }
  }
}

/// Word counting is injected: the canonical counter parses Markdown (it counts
/// prose, not syntax) and that parser is W8's Swift port of `lib/markdown`.
public enum RectoWordCount {
  /// `countWordsFromPlainText` from `lib/markdown/count-words.ts`: runs of
  /// anything but JavaScript's `\s`, per code point as a JS regex sees them.
  /// Over-counts Markdown syntax, so it is a stand-in until W8 lands — never the
  /// long-term answer for a number the server stores.
  public static let plainText: @Sendable (String) -> Int = plainTextWordCount
}

/// One open document (plan 023 §4.3, D-N2).
///
/// Owns the grouping controller, writes every commit as one SQLite transaction
/// (node + head + outbox job), and reflects what the sync engine mirrors back.
/// One instance per document per process — see `DocumentSessionRegistry`.
/// Session state can have multiple readers, but the app permits one editable
/// full-snapshot ingress per document.
public actor DocumentSession {
  /// The draft row is written on every change, debounced, so a crash between
  /// keystroke and node boundary loses nothing (plan 023 §4.3).
  public static let draftDebounce: Duration = .milliseconds(250)

  private let logger = Logger(subsystem: "com.bhekani.recto", category: "session")
  private let store: RectoStore
  private let sync: SyncEngine?
  private let origin: String
  private let countWords: @Sendable (String) -> Int
  private let deriveTitle: @Sendable (String) -> String
  private let now: @Sendable () -> Double
  private let schedulesTimers: Bool

  public let documentLocalId: String

  private var controller: GroupingController?
  private var controllerDraftRevision = -1
  private var document: DocumentRecord?
  private var nodesById: [String: DocNode] = [:]
  private var syncBlock: SyncBlock?
  /// Writing state for the text the editor shows, followed keystroke by
  /// keystroke so a node that groups several edits can still record exactly
  /// what the writer saw, rather than what its one combined patch implies.
  private var liveWriting = WritingState()
  private var liveWritingMarkdown = ""
  /// The node the live state builds on. Local commits keep it current; any
  /// other head move (undo, a jump, a remote head) leaves it behind.
  private var liveWritingHead = ""
  /// Materialized writing state per node. Nodes are immutable, so are these.
  private var writingByNode: [String: WritingState] = [:]
  private var statesBuilt = 0
  private var stateContinuations: [UUID: AsyncStream<DocumentState>.Continuation] = [:]
  private var idleTask: Task<Void, Never>?
  private var draftTask: Task<Void, Never>?
  private var eventTask: Task<Void, Never>?
  private var openCount = 0
  /// A navigation or divergence resolution is part-way through repositioning the
  /// grouping controller. Actor methods interleave at every `await`, so without
  /// this the sync event handler can re-seed the controller between the head
  /// move and the commit that follows it — and the commit then reads as a
  /// selection-only change and is silently dropped. This is the native shape of
  /// the web's `navigatingRef` guard.
  private var isRepositioning = false
  /// Editing is refused. Set while sign-out decides, so no new text can arrive
  /// between "how much is unsynced?" and the purge that answers it.
  private var isFrozen = false
  /// The mirror this session was reading no longer exists. Terminal.
  private var isInvalidated = false
  /// The app's editor ingress derives this draft's title on its own latest-wins
  /// lane. Recovery and non-editor callers still derive inside the session.
  private var editorTitleLaneOwnsDraft = false
  private var lastOrderedIngressGeneration = -1

  /// Tail of the transition queue. Actor isolation does NOT prevent reentrancy:
  /// every `await` is a place another window's keystroke can run a whole edit.
  /// Each state transition awaits its predecessor, so a navigation that suspends
  /// while materializing cannot be overtaken by a commit that then gets stranded.
  private var transitionTail: Task<Void, Never>?

  /// How many windows currently hold this session.
  var holderCount: Int { openCount }

  /// Run `body` only after every transition queued before it has finished.
  ///
  /// `body` is non-escaping, so it runs inline on this actor and can touch the
  /// session's state directly. The queue is a chain of gates: each caller
  /// publishes its own gate as the new tail, waits for the previous one, and
  /// signals on the way out — including when it throws.
  private func withTransition<T>(_ body: () async throws -> T) async rethrows -> T {
    let previous = transitionTail
    let gate = TransitionGate()
    transitionTail = Task { await gate.wait() }
    await previous?.value
    defer { gate.signal() }
    return try await body()
  }

  public init(
    documentLocalId: String,
    store: RectoStore,
    sync: SyncEngine?,
    origin: String,
    countWords: @escaping @Sendable (String) -> Int = RectoWordCount.plainText,
    deriveTitle: @escaping @Sendable (String) -> String = MarkdownTitle.derive,
    now: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 * 1000 },
    schedulesTimers: Bool = true
  ) {
    self.documentLocalId = documentLocalId
    self.store = store
    self.sync = sync
    self.origin = origin
    self.countWords = countWords
    self.deriveTitle = deriveTitle
    self.now = now
    self.schedulesTimers = schedulesTimers
  }

  deinit {
    idleTask?.cancel()
    draftTask?.cancel()
    eventTask?.cancel()
  }

  // MARK: - Lifecycle

  /// Load the document, seed the grouping controller, and start mirroring.
  /// Idempotent: a second window on the same document just increments the count.
  public func open() async throws {
    try await withTransition { try await performOpen() }
  }

  private func performOpen() async throws {
    // A handle held across an account switch must not be able to reload: the
    // document id belonged to the previous mirror.
    guard !isInvalidated else { throw SessionError.invalidated }
    // Counted only once the open has actually succeeded. Incrementing first and
    // throwing leaves a holder nobody owns, and the next successful open then
    // needs two releases to reach a final close.
    var didCount = false
    defer { if !didCount { openCount = max(openCount - 1, 0) } }
    openCount += 1
    didCount = false

    // Always re-read, even when a window already has this session open. The sync
    // engine writes head moves and divergences from its own actor and this
    // session only learns about them through an event, so a second window that
    // opened between the write and the event would render a stale snapshot.
    try await followStore()
    guard controller == nil else {
      didCount = true
      publish()
      return
    }

    guard let document else { throw SessionError.documentMissing(documentLocalId) }

    let markdown = try await store.materializedMarkdown(
      documentLocalId: documentLocalId, nodeId: document.localHeadNodeId)
    var restored = GroupingController(
      rootNodeId: document.localHeadNodeId,
      rootMarkdown: markdown,
      // Resume the snapshot cadence where the branch left it, so a relaunch does
      // not restart the every-50 counter and unbound the replay length.
      depthSinceSnapshot: depthSinceSnapshot(document.localHeadNodeId, nodesById))
    // Text that was persisted but never reached a node boundary. Without this the
    // recovery draft is on disk but invisible: the editor would show the head and
    // the user's last sentences would look lost.
    let recoveredIngress = document.editorIngressRevision != nil
    let cleanRecoveredIngress = recoveredIngress
      && document.draftMarkdown.map { ($0 as NSString).isEqual(to: markdown) } == true
    if document.hasLocalDraft, let draft = document.draftMarkdown, !cleanRecoveredIngress {
      restored.restorePendingDraft(
        markdown: draft, selection: document.draftSelection, now: now())
    }
    controller = restored
    controllerDraftRevision = document.draftRevision
    var repairedRecoveredTitle = false

    // A synchronous editor ingress can survive a kill before its async worker
    // runs. Promote that recovered draft to a node/outbox job during open so a
    // read-only relaunch will still sync it after connectivity returns.
    if cleanRecoveredIngress {
      repairedRecoveredTitle = try await repairRecoveredEditorTitle(
        markdown: markdown, revision: document.draftRevision)
      try await reload()
    } else if recoveredIngress {
      try await performFlush()
    }

    if let sync {
      await sync.openDocument(localId: documentLocalId)
      if repairedRecoveredTitle { await sync.requestDrain() }
      let events = await sync.events
      eventTask = Task { [weak self] in
        for await event in events {
          guard let self else { break }
          await self.handle(event)
        }
      }
      await performHandle(.documentChanged(localId: documentLocalId))
    }
    didCount = true
    publish()
  }

  /// Release one holder. The session shuts down when the last window closes,
  /// after flushing.
  public func close() async {
    await withTransition { await performClose() }
  }

  private func performClose() async {
    openCount = max(openCount - 1, 0)
    guard openCount == 0 else { return }
    try? await performFlush()
    // Re-check: a new window can only have arrived before this transition
    // started, but the flush above suspends, and tearing the controller down
    // under a holder that just opened would leave it with a dead session.
    guard openCount == 0 else { return }
    idleTask?.cancel()
    draftTask?.cancel()
    eventTask?.cancel()
    idleTask = nil
    draftTask = nil
    eventTask = nil
    controller = nil
    if let sync { await sync.closeDocument(localId: documentLocalId) }
  }

  public var states: AsyncStream<DocumentState> {
    AsyncStream { continuation in
      let id = UUID()
      stateContinuations[id] = continuation
      if let state = currentState { continuation.yield(state) }
      continuation.onTermination = { [weak self] _ in
        Task { await self?.removeStateContinuation(id) }
      }
    }
  }

  public var currentState: DocumentState? {
    guard let document else { return nil }
    statesBuilt += 1
    let shown = shownMarkdown ?? document.displayMarkdown
    let showsStoredText =
      document.holdsServerDraft || controller == nil
      || (controller?.currentNodeId == document.localHeadNodeId
        && Self.sameText(shown, document.displayMarkdown))
    return DocumentState(
      localId: document.localId,
      convexId: document.convexId,
      title: document.title,
      titleMode: document.titleMode,
      markdown: shown,
      head: document.localHeadNodeId,
      wordCount: document.wordCount,
      syncState: document.syncState,
      divergence: document.divergedRemoteHeadNodeId.map {
        Divergence(
          localHeadNodeId: document.localHeadNodeId,
          remoteHeadNodeId: $0,
          baseNodeId: ConflictResolver.commonAncestor(
            document.localHeadNodeId, $0, in: nodesById))
      },
      syncBlock: syncBlock,
      canUndo: undoTarget(from: document.localHeadNodeId) != nil || controller?.hasPendingDraft == true
        || document.holdsServerDraft,
      canRedo: redoTarget(from: document.localHeadNodeId) != nil,
      writing: liveWriting,
      textRevision: showsStoredText ? document.draftRevision : nil,
      order: statesBuilt)
  }

  private var shownMarkdown: String? {
    if let document, document.holdsServerDraft { return document.displayMarkdown }
    return controller?.draft
  }

  private func shows(_ markdown: String) -> Bool {
    document.map { Self.sameText($0.displayMarkdown, markdown) } ?? false
  }

  private func removeStateContinuation(_ id: UUID) { stateContinuations[id] = nil }

  private func publish() {
    syncLiveWriting()
    guard let state = currentState else { return }
    for continuation in stateContinuations.values { continuation.yield(state) }
  }

  // MARK: - The edit path

  /// Feed a canonical-Markdown change from the editor.
  ///
  /// Grouping decides whether this closes a node. Every produced commit is one
  /// SQLite transaction — node, head and outbox job together — because a crash
  /// between them would leave a document pointing at a node that does not
  /// describe its text (the local shape of plan 022).
  public func applyLocalChange(
    markdown: String, selection: NodeSelection?, structural: Bool = false, origin: String? = nil
  ) async throws {
    try await withTransition {
      try await performLocalChange(
        markdown: markdown, selection: selection, structural: structural,
        persistedGeneration: nil, originOverride: origin)
    }
  }

  /// Process a snapshot that the synchronous editor callback already wrote.
  /// A newer callback may supersede it while this actor is suspended; the
  /// generation keeps the older snapshot from clearing the newer draft.
  public func applyPersistedLocalChange(
    markdown: String,
    selection: NodeSelection?,
    structural: Bool = false,
    generation: Int,
    origin: String? = nil,
    preserveAcceptedOrder: Bool = false
  ) async throws {
    try await withTransition {
      try await performLocalChange(
        markdown: markdown, selection: selection, structural: structural,
        persistedGeneration: generation, originOverride: origin,
        preserveAcceptedOrder: preserveAcceptedOrder)
    }
  }

  /// Refuse further edits. Returns once nothing else will write.
  public func freeze() async {
    await withTransition { isFrozen = true }
  }

  public func resume() async {
    await withTransition { isFrozen = false }
  }

  /// Forget everything this session holds about the mirror, permanently.
  ///
  /// An account switch purges SQLite, but a window that was open across it still
  /// has the previous account's title, markdown, grouping controller and node
  /// map in memory, and the next `publish()` hands them to whoever signed in.
  /// The state stream is finished so the window learns its document is gone,
  /// and the session refuses to open again — the registry mints a fresh one for
  /// the new account.
  public func invalidate() async {
    await withTransition {
      isInvalidated = true
      isFrozen = true
      idleTask?.cancel()
      draftTask?.cancel()
      eventTask?.cancel()
      idleTask = nil
      draftTask = nil
      eventTask = nil
      controller = nil
      document = nil
      nodesById = [:]
      openCount = 0
      for continuation in stateContinuations.values { continuation.finish() }
      stateContinuations.removeAll()
      if let sync { await sync.closeDocument(localId: documentLocalId) }
    }
  }

  /// The guard on every user-triggered mutating transition.
  ///
  /// `EditSessionCoordinating.freezeAndFlushAll()` promises that no session
  /// writes after it returns, and sign-out takes its final unsynced count on
  /// that promise. A navigation, an undo, a divergence resolution or a timer
  /// that still moved the head or queued a job in that window was accepted and
  /// then deleted without anyone consenting.
  ///
  /// `flush()` deliberately does NOT check it: the freeze path itself flushes,
  /// and that flush is how the pending draft reaches the count.
  private func requireWritable() throws {
    guard !isInvalidated else { throw SessionError.invalidated }
    guard !isFrozen else { throw SessionError.frozen }
  }

  private func performLocalChange(
    markdown: String,
    selection: NodeSelection?,
    structural: Bool,
    persistedGeneration: Int?,
    originOverride: String? = nil,
    preserveAcceptedOrder: Bool = false
  ) async throws {
    try requireWritable()
    guard controller != nil else { throw SessionError.notOpen }
    let timestamp = now()

    let generation: Int
    if let persistedGeneration {
      guard let stored = try await store.document(localId: documentLocalId) else {
        throw SessionError.notOpen
      }
      if preserveAcceptedOrder {
        let cutoff = store.orderedEditorIngressCutoff(documentLocalId: documentLocalId)
        if cutoff > lastOrderedIngressGeneration {
          lastOrderedIngressGeneration = cutoff
          try await rebuildControllerFromStore(restoreDraft: false)
          publish()
        }
        if persistedGeneration <= lastOrderedIngressGeneration { return }
      }
      let isCurrent = stored.draftRevision == persistedGeneration
        && (stored.displayMarkdown as NSString).isEqual(to: markdown)
      let isQueued = preserveAcceptedOrder && stored.editorIngressRevision != nil
        && stored.draftRevision >= persistedGeneration
      guard isCurrent || isQueued else {
        try await rebuildControllerFromStore()
        publish()
        return
      }
      if stored.localHeadNodeId != controller?.currentNodeId {
        // A post-reset accepted callback may start the new cohort. Rebuild
        // from its head, leaving the newer durable buffer for queued callbacks.
        try await rebuildControllerFromStore(restoreDraft: !preserveAcceptedOrder)
      } else {
        document = stored
      }
      // Later callbacks are already durable. Their snapshots still follow this
      // one in the ordered lane, so retain its grouping boundary without replacing them.
      idleTask?.cancel()
      idleTask = nil
      editorTitleLaneOwnsDraft = true
      generation = stored.draftRevision
    } else {
      // Write-ahead: the text is on disk BEFORE any in-memory state moves. A
      // crash between here and the commit loses nothing.
      editorTitleLaneOwnsDraft = false
      try await catchUpWithStore()
      if let document, document.holdsServerDraft,
        !Self.sameText(document.displayMarkdown, markdown)
      {
        try await performFlush(claimingServerDraft: true)
      }
      generation = try await store.saveDraft(
        documentLocalId: documentLocalId, markdown: markdown, selection: selection,
        wordCount: countWords(markdown), title: derivedTitle(for: markdown), job: nil,
        now: timestamp)
    }
    guard let document else { throw SessionError.notOpen }

    // Stage the grouping decision in a copy; the live controller is only
    // replaced once every store write for it has succeeded.
    var staged = controller!
    if document.holdsServerDraft, Self.sameText(document.displayMarkdown, markdown) { return }
    syncLiveWriting()
    let previousWriting = liveWriting
    let previousWritingMarkdown = liveWritingMarkdown
    let commits = staged.record(
      markdown: markdown, selection: selection, structural: structural, now: timestamp)
    advanceLiveWriting(to: markdown)

    var expectedGeneration = generation
    do {
      var head = document.localHeadNodeId
      for (index, commit) in commits.enumerated() {
        // An override (an AI edit's `ai:<label>`) names this change's own node,
        // the last commit; a draft it closed on the way keeps the device origin.
        let isThisChange =
          index == commits.count - 1 && Self.sameText(commit.markdown, markdown)
        let persisted = try await persist(
          commit, base: head, expectedDraftRevision: expectedGeneration,
          includeDerivedTitle: !editorTitleLaneOwnsDraft,
          origin: isThisChange ? originOverride ?? origin : origin,
          retainNewerEditorIngress: preserveAcceptedOrder,
          live: Self.sameText(commit.markdown, previousWritingMarkdown) ? previousWriting : nil,
          at: timestamp)
        head = persisted.localHeadNodeId
        expectedGeneration = persisted.draftRevision
      }
      controller = staged
      controllerDraftRevision = persistedGeneration ?? expectedGeneration
      if preserveAcceptedOrder, let persistedGeneration {
        lastOrderedIngressGeneration = persistedGeneration
      }
    } catch {
      // Rebuild from what is actually on disk. Keeping the staged controller
      // would name a parent the store does not have.
      logger.error(
        "commit failed for \(self.documentLocalId, privacy: .public): \(String(describing: error), privacy: .public)"
      )
      try? await rebuildControllerFromStore()
      publish()
      switch error {
      case StoreError.staleGeneration, StoreError.headMoved, StoreError.parentMismatch:
        return
      default:
        throw error
      }
    }

    try await reload()
    if preserveAcceptedOrder, let persistedGeneration,
      persistedGeneration <= store.orderedEditorIngressCutoff(documentLocalId: documentLocalId)
    {
      try await rebuildControllerFromStore(restoreDraft: false)
      publish()
      return
    }
    editorTitleLaneOwnsDraft = self.document?.editorIngressRevision != nil
    guard self.document?.draftRevision == expectedGeneration,
      !preserveAcceptedOrder || self.document.map { ($0.displayMarkdown as NSString).isEqual(to: markdown) } == true
    else {
      if !preserveAcceptedOrder { try await rebuildControllerFromStore() }
      publish()
      return
    }
    // The revision the write-ahead save produced, or whatever the commits left
    // behind — either way it is the token a later timer must still match.
    scheduleIdleCommit(generation: expectedGeneration)
    if persistedGeneration == nil {
      scheduleDraftSave(
        markdown: markdown, selection: selection, generation: expectedGeneration)
    }
    publish()
    if persistedGeneration != nil || !commits.isEmpty { await sync?.requestDrain() }
  }

  /// Re-seed the controller from the persisted head and draft. The store is the
  /// only thing that survives a crash, so it is the only thing worth trusting
  /// after a failed write.
  private func rebuildControllerFromStore(restoreDraft: Bool = true) async throws {
    try await reload()
    guard let document else { return }
    let markdown = try await store.materializedMarkdown(
      documentLocalId: documentLocalId, nodeId: document.localHeadNodeId)
    var rebuilt = GroupingController(
      rootNodeId: document.localHeadNodeId,
      rootMarkdown: markdown,
      depthSinceSnapshot: depthSinceSnapshot(document.localHeadNodeId, nodesById))
    if restoreDraft, document.hasLocalDraft, let draft = document.draftMarkdown {
      rebuilt.restorePendingDraft(
        markdown: draft, selection: document.draftSelection, now: now())
    }
    controller = rebuilt
    controllerDraftRevision = document.draftRevision
  }

  private func rebuildKeepingReplacedText() async throws {
    try await commitReplacedText()
    try await rebuildControllerFromStore()
  }

  private func commitReplacedText() async throws {
    guard var staged = controller,
      let stored = try await store.document(localId: documentLocalId),
      stored.editorIngressRevision != nil, let newer = stored.draftMarkdown,
      !Self.sameText(newer, staged.draft), let commit = staged.flush()
    else { return }
    do {
      _ = try await persist(
        commit, base: commit.parentNodeId, expectedDraftRevision: controllerDraftRevision,
        includeDerivedTitle: false, retainNewerEditorIngress: true, at: now())
    } catch let error as StoreError {
      switch error {
      case .staleGeneration, .headMoved, .parentMismatch: return
      default: throw error
      }
    }
    controller = staged
  }

  /// The idle boundary elapsed (500 ms since the last keystroke).
  /// `expectedDraftRevision` is the token the scheduling change captured. A timer
  /// that fires after a newer change has already been persisted must not commit
  /// the older text and clear the newer draft row along with it.
  public func tickIdle(expectedDraftRevision: Int? = nil) async throws {
    try await withTransition {
      try requireWritable()
      guard let document else { return }
      if let expectedDraftRevision, document.draftRevision != expectedDraftRevision { return }
      // Staged: the controller only advances once the node is on disk.
      var staged = controller
      guard let commit = staged?.tick() else { return }
      do {
        _ = try await persist(
          commit, base: document.localHeadNodeId,
          expectedDraftRevision: document.draftRevision,
          includeDerivedTitle: !editorTitleLaneOwnsDraft,
          retainNewerEditorIngress: true, at: now())
        controller = staged
      } catch {
        logger.error(
          "idle commit failed for \(self.documentLocalId, privacy: .public): \(String(describing: error), privacy: .public)"
        )
        try? await rebuildControllerFromStore()
        return
      }
      try await reload()
      editorTitleLaneOwnsDraft = self.document?.editorIngressRevision != nil
      publish()
      await sync?.requestDrain()
    }
  }

  /// Force-commit the pending draft and push the queue. Called on background,
  /// window close, scene disconnect and mode switch.
  public func flush() async throws {
    try await withTransition { try await performFlush() }
  }

  private func performFlush(claimingServerDraft: Bool = false) async throws {
    idleTask?.cancel()
    idleTask = nil
    draftTask?.cancel()
    draftTask = nil

    // Staged, like every other commit path: the controller only advances once
    // the node is on disk.
    var staged = controller
    if claimingServerDraft, let document, document.holdsServerDraft {
      staged?.restorePendingDraft(
        markdown: document.displayMarkdown, selection: nil, now: now())
    }
    if let document, let commit = staged?.flush() {
      _ = try await persist(
        commit, base: document.localHeadNodeId,
        expectedDraftRevision: document.draftRevision,
        includeDerivedTitle: !editorTitleLaneOwnsDraft, at: now())
      controller = staged
      try await reload()
      editorTitleLaneOwnsDraft = self.document?.editorIngressRevision != nil
      publish()
    }
    await sync?.requestDrain()
  }

  private func persist(
    _ commit: GroupCommit,
    base: String,
    expectedDraftRevision: Int? = nil,
    includeDerivedTitle: Bool = true,
    origin: String? = nil,
    retainNewerEditorIngress: Bool = false,
    replacesDraft: Bool = false,
    overflowMove: OverflowMoveIntent? = nil,
    live: WritingState? = nil,
    at timestamp: Double
  ) async throws -> DocumentRecord
  {
    let staged = try stage(
      commit, includeDerivedTitle: includeDerivedTitle, origin: origin, live: live, at: timestamp)
    let persisted = try await store.commit(
      documentLocalId: documentLocalId, node: staged.draft.node, markdown: commit.markdown,
      wordCount: staged.words, title: staged.title,
      preserveQueuedDraftJob: !includeDerivedTitle,
      retainNewerEditorIngress: retainNewerEditorIngress, replacesDraft: replacesDraft,
      expectedHeadNodeId: base, expectedDraftRevision: expectedDraftRevision,
      overflowMove: overflowMove, job: staged.draft.job, now: timestamp)
    writingByNode[commit.nodeId] = staged.writing
    liveWritingHead = commit.nodeId
    return persisted
  }

  private func stage(
    _ commit: GroupCommit, includeDerivedTitle: Bool = true, origin: String? = nil,
    live: WritingState? = nil, at timestamp: Double
  ) throws -> (
    draft: RectoStore.PendingDraft, writing: WritingState, words: Int, title: String?
  ) {
    let origin = ownerOrigin(origin ?? self.origin)
    let writing = try nodeWriting(for: commit, live: live)
    let words = countWords(commit.markdown)
    let title = includeDerivedTitle ? derivedTitle(for: commit.markdown) : nil
    let node = DocNodeRecord(
      documentLocalId: documentLocalId,
      nodeId: commit.nodeId,
      parentNodeId: commit.parentNodeId,
      patch: commit.patch,
      snapshot: commit.snapshot,
      selection: commit.selection,
      origin: origin,
      createdAt: timestamp,
      writing: writing.explicit?.encoded)
    let job = OutboxJob(
      documentLocalId: documentLocalId,
      kind: .commitEdit,
      clientMutationId: ulid(),
      baseHeadNodeId: commit.parentNodeId,
      payload: OutboxPayload.commit(
        commit, origin: origin, createdAt: timestamp, wordCount: words,
        title: title, writing: writing.explicit?.encoded
      ).encoded,
      createdAt: timestamp)
    return (.init(node: node, markdown: commit.markdown, job: job), writing.state, words, title)
  }

  // MARK: - Writing state

  /// What a commit's node records: nothing when its parent's state, mapped
  /// through the patch, already says it; otherwise the live state.
  private func nodeWriting(for commit: GroupCommit, live: WritingState?) throws
    -> (state: WritingState, explicit: WritingState?)
  {
    let live = live ?? (Self.sameText(commit.markdown, liveWritingMarkdown) ? liveWriting : nil)
    let parent = writing(at: commit.parentNodeId)
    let derived = parent.isEmpty
      ? parent : parent.mapped(through: try TextPatch.decode(commit.patch), into: JSString(commit.markdown))
    guard let live, live != derived else { return (derived, nil) }
    guard live.encoded.utf8.count <= WritingState.maxEncodedBytes else {
      throw WritingError.tooLarge
    }
    return (live, live)
  }

  private func writing(at nodeId: String) -> WritingState {
    if let cached = writingByNode[nodeId] { return cached }
    guard nodesById[nodeId] != nil else { return WritingState() }
    let state = (try? materializeWriting(nodeId, nodesById)) ?? WritingState()
    writingByNode[nodeId] = state
    return state
  }

  private func advanceLiveWriting(to markdown: String) {
    guard !Self.sameText(markdown, liveWritingMarkdown) else { return }
    if !liveWriting.isEmpty {
      liveWriting = liveWriting.mapped(
        through: computePatch(liveWritingMarkdown, markdown), into: JSString(markdown))
    }
    liveWritingMarkdown = markdown
  }

  /// When the shown text changed by any other route (navigation, a remote
  /// head, a rebuild), derive the live state from the head again.
  private func syncLiveWriting() {
    guard let controller else {
      liveWriting = WritingState()
      liveWritingMarkdown = ""
      return
    }
    let display = shownMarkdown ?? controller.draft
    guard !Self.sameText(display, liveWritingMarkdown) || liveWritingHead != controller.currentNodeId
    else { return }
    let head = writing(at: controller.currentNodeId)
    liveWriting = head.isEmpty
      ? head
      : head.mapped(through: computePatch(controller.headMarkdown, display), into: JSString(display))
    liveWritingMarkdown = display
    liveWritingHead = controller.currentNodeId
  }

  private static func sameText(_ a: String, _ b: String) -> Bool { (a as NSString).isEqual(to: b) }

  /// Replace `range` with `replacement` (or change nothing) and record
  /// `writing` for the resulting text, as one history node. False when the
  /// shown text is no longer `expectedMarkdown`.
  @discardableResult
  public func applyWriting(
    expectedMarkdown: String, replacing range: NSRange? = nil, with replacement: String = "",
    writing: WritingState, selection: NodeSelection? = nil
  ) async throws -> Bool {
    try await changeStoredText(expectedMarkdown) {
      guard let document, var staged = controller else { throw SessionError.notOpen }
      var next = expectedMarkdown
      if let range {
        guard NSMaxRange(range) <= (expectedMarkdown as NSString).length else { return false }
        next = (expectedMarkdown as NSString).replacingCharacters(in: range, with: replacement)
      }
      let state = writing.validated(against: JSString(next))
      guard state.encoded.utf8.count <= WritingState.maxEncodedBytes else { throw WritingError.tooLarge }
      let timestamp = now()
      let commits: [GroupCommit]
      if Self.sameText(next, expectedMarkdown) {
        guard let commit = staged.commitUnchanged(selection: selection) else { return false }
        commits = [commit]
      } else {
        commits = staged.record(markdown: next, selection: selection, structural: true, now: timestamp)
      }
      guard !commits.isEmpty else { return false }
      do {
        var head = document.localHeadNodeId
        var expectedRevision = document.draftRevision
        for (index, commit) in commits.enumerated() {
          let persisted = try await persist(
            commit, base: head, expectedDraftRevision: expectedRevision, replacesDraft: true,
            live: index == commits.count - 1 ? state : nil, at: timestamp)
          head = persisted.localHeadNodeId
          expectedRevision = persisted.draftRevision
        }
      } catch {
        try? await rebuildControllerFromStore()
        publish()
        throw error
      }
      controller = staged
      liveWriting = state
      liveWritingMarkdown = next
      try await reload()
      editorTitleLaneOwnsDraft = self.document?.editorIngressRevision != nil
      publish()
      await sync?.requestDrain()
      return true
    }
  }

  public func applyRewrite(
    expectedMarkdown: String, with markdown: String, origin: String
  ) async throws -> String? {
    var nodeId: String?
    try await changeStoredText(expectedMarkdown) {
      guard let document, var staged = controller else { throw SessionError.notOpen }
      let timestamp = now()
      guard let commit = staged.record(
        markdown: markdown, selection: nil, structural: true, now: timestamp).last
      else { return false }
      _ = try await persist(
        commit, base: document.localHeadNodeId, expectedDraftRevision: document.draftRevision,
        origin: origin, replacesDraft: true, at: timestamp)
      controller = staged
      nodeId = commit.nodeId
      try await reload()
      editorTitleLaneOwnsDraft = self.document?.editorIngressRevision != nil
      publish()
      await sync?.requestDrain()
      return true
    }
    return nodeId
  }

  @discardableResult
  private func changeStoredText(
    _ expectedMarkdown: String, _ change: () async throws -> Bool
  ) async throws -> Bool {
    try await withTransition {
      try requireWritable()
      do {
        return try await attemptChange(expectedMarkdown, change)
      } catch let error as StoreError {
        switch error {
        case .staleGeneration, .headMoved, .parentMismatch: break
        default: throw error
        }
        try await rebuildKeepingReplacedText()
        return try await attemptChange(expectedMarkdown, change)
      }
    }
  }

  private func attemptChange(
    _ expectedMarkdown: String, _ change: () async throws -> Bool
  ) async throws -> Bool {
    try await catchUpWithStore()
    guard shows(expectedMarkdown) else {
      publish()
      return false
    }
    try await performFlush(claimingServerDraft: true)
    guard shows(expectedMarkdown) else { return false }
    return try await change()
  }

  // MARK: - Overflow moves

  /// Move `range` of the draft to the end of the document's Overflow notes as
  /// one history node. Returns false when the draft no longer matches
  /// `expectedMarkdown`, so a stale selection never removes the wrong text.
  @discardableResult
  public func moveToOverflow(expectedMarkdown: String, range: NSRange) async throws -> Bool {
    guard range.length > 0, NSMaxRange(range) <= (expectedMarkdown as NSString).length else { return false }
    let text = (expectedMarkdown as NSString).substring(with: range)
    return try await performOverflowMove(
      expectedMarkdown: expectedMarkdown, range: range, replacement: "", intent: .stash(text))
  }

  /// Move `notesText`, read from the notes at `notesLocation` and
  /// `notesGeneration`, into the draft in place of `range`, as one history node.
  /// Throws `OverflowError.changed` when the notes moved on since the read.
  @discardableResult
  public func moveFromOverflow(
    expectedMarkdown: String, replacing range: NSRange,
    notesText: String, notesLocation: Int, notesGeneration: Int
  ) async throws -> Bool {
    guard !notesText.isEmpty, NSMaxRange(range) <= (expectedMarkdown as NSString).length else { return false }
    return try await performOverflowMove(
      expectedMarkdown: expectedMarkdown, range: range, replacement: notesText,
      intent: .restore(notesText, at: notesLocation, generation: notesGeneration))
  }

  /// No write-ahead draft: the node commit is the only write, so the draft and
  /// the notes change in one transaction or not at all.
  private func performOverflowMove(
    expectedMarkdown: String, range: NSRange, replacement: String, intent: OverflowMoveIntent
  ) async throws -> Bool {
    try await changeStoredText(expectedMarkdown) {
      guard let document, var staged = controller else { throw SessionError.notOpen }
      let next = (expectedMarkdown as NSString).replacingCharacters(in: range, with: replacement)
      let caret = range.location + (replacement as NSString).length
      let timestamp = now()
      let commits = staged.record(
        markdown: next, selection: NodeSelection(anchor: caret, head: caret), structural: true,
        now: timestamp)
      guard !commits.isEmpty else { return false }
      do {
        var head = document.localHeadNodeId
        var expectedRevision = document.draftRevision
        for (index, commit) in commits.enumerated() {
          let persisted = try await persist(
            commit, base: head, expectedDraftRevision: expectedRevision,
            overflowMove: index == commits.count - 1 ? intent : nil, at: timestamp)
          head = persisted.localHeadNodeId
          expectedRevision = persisted.draftRevision
        }
        lastOrderedIngressGeneration = max(lastOrderedIngressGeneration, expectedRevision)
      } catch {
        try? await rebuildControllerFromStore()
        publish()
        throw error
      }
      controller = staged
      try await reload()
      editorTitleLaneOwnsDraft = self.document?.editorIngressRevision != nil
      publish()
      await sync?.requestDrain()
      return true
    }
  }

  /// The nodes a head move leaves (deepest first) and enters (shallowest
  /// first), up to their common ancestor. Empty when the two are not connected.
  private func overflowPath(from base: String, to target: String) -> (leaving: [String], entering: [String]) {
    var targetLine: [String] = []
    var onTargetLine = Set<String>()
    var cursor: String? = target
    while let id = cursor, nodesById[id] != nil, onTargetLine.insert(id).inserted {
      targetLine.append(id)
      cursor = nodesById[id]?.parentNodeId
    }
    var leaving: [String] = []
    var visited = Set<String>()
    cursor = base
    while let id = cursor, !onTargetLine.contains(id), nodesById[id] != nil, visited.insert(id).inserted {
      leaving.append(id)
      cursor = nodesById[id]?.parentNodeId
    }
    guard let ancestor = cursor, onTargetLine.contains(ancestor) else { return ([], []) }
    return (leaving, Array(targetLine.prefix { $0 != ancestor }.reversed()))
  }

  // MARK: - Navigation

  /// Move to the parent node, past any suggestion. Returns false at the root, and
  /// when new text arrived while the move was prepared: the text stays.
  @discardableResult
  public func undo(only nodeId: String? = nil) async throws -> Bool {
    try await moving {
      try await performFlush(claimingServerDraft: nodeId == nil)
      guard let document, let target = undoTarget(from: document.localHeadNodeId) else {
        return false
      }
      if let nodeId, document.localHeadNodeId != nodeId || document.holdsServerDraft {
        return false
      }
      try await performNavigate(to: target)
      return true
    }
  }

  /// Move to the most recently created child that is neither a suggestion nor a
  /// draft that the server kept — vim's behaviour, and the web's.
  @discardableResult
  public func redo() async throws -> Bool {
    try await moving {
      try await performFlush()
      guard let document, let target = redoTarget(from: document.localHeadNodeId) else {
        return false
      }
      try await performNavigate(to: target)
      return true
    }
  }

  /// Jump anywhere in the DAG. A pointer move: it never grows the tree. Returns
  /// false when new text arrived while the move was prepared: the text stays.
  @discardableResult
  public func navigate(to nodeId: String) async throws -> Bool {
    try await moving {
      try await performNavigate(to: nodeId)
      return true
    }
  }

  private func moving(_ move: () async throws -> Bool) async throws -> Bool {
    try await withTransition {
      try requireWritable()
      try await catchUpWithStore()
      for _ in 0..<Self.maxMoveAttempts {
        guard !Task.isCancelled else { return false }
        let conflict = document?.divergedRemoteHeadNodeId
        do {
          return try await move()
        } catch let error as StoreError {
          switch error {
          case .staleGeneration, .headMoved, .parentMismatch, .resolutionRaced, .hasLocalWork: break
          default: throw error
          }
          try await rebuildKeepingReplacedText()
          publish()
          // The writer chose a version that is no longer the other side. Trying
          // again would be a plain move to it, with the conflict still open.
          if case .resolutionRaced = error, document?.divergedRemoteHeadNodeId != conflict {
            return false
          }
          if document?.hasLocalDraft == true {
            armIdleCommitForDraft()
            return false
          }
        }
      }
      return false
    }
  }

  private static let maxMoveAttempts = 5

  private func armIdleCommitForDraft() {
    guard let document, document.hasLocalDraft else { return }
    scheduleIdleCommit(generation: document.draftRevision)
  }

  private func performNavigate(to nodeId: String) async throws {
    guard controller != nil, nodesById[nodeId] != nil else { return }
    // Going to the other branch of a conflict is the choice to keep it. A plain
    // move would leave the conflict open, with the queue held behind it.
    if document?.divergedRemoteHeadNodeId == nodeId {
      if try await performResolve(keepingLocal: false, navigatingTo: nodeId) { return }
      if document?.divergedRemoteHeadNodeId != nil {
        throw StoreError.resolutionRaced(documentLocalId)
      }
    }
    // The second click of a double click. A move to the node we are on would only
    // overwrite the server's draft there.
    if document?.localHeadNodeId == nodeId, controller?.hasPendingDraft != true { return }
    if document?.holdsServerDraft == true { try await performFlush(claimingServerDraft: true) }
    isRepositioning = true
    defer { isRepositioning = false }

    // Commit any pending draft first, so we branch from a real node rather than
    // mid-edit text that would be lost.
    var staged = controller
    if let document, let commit = staged?.flush() {
      _ = try await persist(
        commit, base: document.localHeadNodeId,
        expectedDraftRevision: document.draftRevision,
        includeDerivedTitle: !editorTitleLaneOwnsDraft, at: now())
      controller = staged
      try await reload()
      editorTitleLaneOwnsDraft = self.document?.editorIngressRevision != nil
    }
    guard let document else { return }
    guard !document.hasLocalDraft, !document.holdsServerDraft else {
      throw StoreError.hasLocalWork(documentLocalId)
    }
    let base = document.localHeadNodeId
    let draftRevision = document.draftRevision

    let markdown = try await store.materializedMarkdown(
      documentLocalId: documentLocalId, nodeId: nodeId)
    if try await isOnlyInLocalHistory(nodeId) {
      try await commitCopy(of: nodeId, markdown: markdown, from: document)
      return
    }
    let words = countWords(markdown)
    let title = derivedTitle(for: markdown)
    let timestamp = now()
    let job = OutboxJob(
      documentLocalId: documentLocalId,
      kind: .pointerMove,
      clientMutationId: ulid(),
      baseHeadNodeId: nodeId,
      // The event time, so a retry of this move cannot outrank a later one.
      payload: OutboxPayload(
        title: title, nodeId: nodeId, createdAt: timestamp,
        markdown: markdown, wordCount: words
      ).encoded,
      createdAt: timestamp)

    // Materializing suspended. If the head or the draft changed in that window the
    // move is stale: applying it would strand the newer node's queued commit, or
    // delete text the user typed after asking for it.
    let path = overflowPath(from: base, to: nodeId)
    let moved = try await store.moveHead(
      documentLocalId: documentLocalId, to: nodeId, markdown: markdown, wordCount: words,
      title: title,
      expectedHeadNodeId: base, expectedDraftRevision: draftRevision, job: job,
      overflowLeaving: path.leaving, overflowEntering: path.entering, now: timestamp)
    lastOrderedIngressGeneration = max(lastOrderedIngressGeneration, moved.draftRevision)
    controller?.setCurrent(
      nodeId: nodeId, markdown: markdown,
      depthSinceSnapshot: depthSinceSnapshot(nodeId, nodesById))
    try await reload()
    publish()
    await sync?.requestDrain()
  }

  private func isOnlyInLocalHistory(_ nodeId: String) async throws -> Bool {
    guard let node = try await store.node(documentLocalId: documentLocalId, nodeId: nodeId),
      !node.synced, node.parentNodeId != nil
    else { return false }
    return try await !store.pendingJobs(documentLocalId: documentLocalId).contains { job in
      (job.kind == .commitEdit || job.kind == .appendNode)
        && (try? OutboxPayload.decode(job.payload))?.nodeId == nodeId
    }
  }

  private func commitCopy(of nodeId: String, markdown: String, from document: DocumentRecord) async throws {
    guard nodeId != document.localHeadNodeId, var staged = controller else { return }
    let state = writing(at: nodeId)
    let commits = staged.record(
      markdown: markdown, selection: nodesById[nodeId]?.selection, structural: true, now: now())
    for commit in commits {
      let persisted = try await persist(
        commit, base: document.localHeadNodeId, expectedDraftRevision: document.draftRevision,
        replacesDraft: true, live: state, at: now())
      lastOrderedIngressGeneration = max(lastOrderedIngressGeneration, persisted.draftRevision)
    }
    controller = staged
    try await reload()
    publish()
    await sync?.requestDrain()
  }

  /// Every node of the document's history, oldest first, for the history
  /// panel's tree.
  public func historyNodes() -> [DocNode] {
    nodesById.values.sorted { ($0.createdAt, $0.nodeId) < ($1.createdAt, $1.nodeId) }
  }

  /// The document's text at `nodeId`, for previews, compares and restores.
  public func markdown(at nodeId: String) throws -> String {
    try materialize(nodeId, nodesById)
  }

  /// Caret to restore after a navigation, from the node's stored selection.
  public func selection(at nodeId: String) -> NodeSelection? {
    nodesById[nodeId]?.selection
  }

  // MARK: - Divergence

  /// Keep the local branch: re-commit its text as a child of the remote head so
  /// the server's pointer catches up. Both branches stay in the DAG.
  ///
  /// One store transaction, with the queue held: the old branch's commits become
  /// node-only uploads, its drafts and pointer moves are dropped, the remote head
  /// is adopted, and the rebased commit is queued BEHIND those uploads. Leaving
  /// the old jobs in front is what let them replay against the discarded base and
  /// recreate the divergence the user just resolved.
  public func resolveDivergenceKeepingLocal() async throws {
    try await withTransition {
      try requireWritable()
      isRepositioning = true
      defer { isRepositioning = false }
      try await resolve(keepingLocal: true)
    }
  }

  /// Take the server's branch. The local branch stays reachable in the history
  /// panel — nothing is deleted — but every queued job that would push its
  /// pointer back is rewritten or dropped in the same transaction.
  public func resolveDivergenceKeepingRemote() async throws {
    try await withTransition {
      try requireWritable()
      isRepositioning = true
      defer { isRepositioning = false }
      try await resolve(keepingLocal: false)
    }
  }

  private func resolve(keepingLocal: Bool) async throws {
    guard try await !performResolve(keepingLocal: keepingLocal) else { return }
    if document?.divergedRemoteHeadNodeId != nil { throw SessionError.otherVersionMissing }
  }

  private func performResolve(keepingLocal: Bool, navigatingTo target: String? = nil) async throws
    -> Bool
  {
    // The divergence is written by the sync engine on its own actor; the session
    // hears about it through an event that may not have arrived yet.
    try await reload()
    guard let chosen = document, let remoteHead = chosen.divergedRemoteHeadNodeId,
      nodesById[remoteHead] != nil, target == nil || target == remoteHead
    else { return false }
    let wasRepositioning = isRepositioning
    isRepositioning = true
    defer { isRepositioning = wasRepositioning }

    do {
      // Hold the queue so the transaction cannot rewrite a row that is in flight.
      try await sync?.beginExclusiveQueue(localId: documentLocalId)
      try await rebuildKeepingReplacedText()
      guard let document, var staged = controller else {
        throw StoreError.documentNotFound(documentLocalId)
      }
      if document.holdsServerDraft {
        staged.restorePendingDraft(markdown: document.displayMarkdown, selection: nil, now: now())
      }
      if liveWritingHead == staged.currentNodeId {
        advanceLiveWriting(to: staged.draft)
      } else {
        syncLiveWriting()
      }
      let pending = staged.flush()
      let stagedDraft = try pending.map { try stage($0, at: now()) }
      let draft = stagedDraft?.draft
      let localWriting = stagedDraft?.writing ?? writing(at: document.localHeadNodeId)

      // Everything the choice was made against. Materializing suspends, and
      // another client can advance to a different head in that window; applying
      // the stale choice would adopt the wrong branch AND clear a divergence the
      // user never saw.
      let expectation = RectoStore.ResolutionExpectation(
        localHeadNodeId: document.localHeadNodeId,
        draftRevision: document.draftRevision,
        divergedRemoteHeadNodeId: remoteHead,
        remotePointerRevision: chosen.remotePointerRevision)
      let remoteMarkdown = try await store.materializedMarkdown(
        documentLocalId: documentLocalId, nodeId: remoteHead)
      let remoteWords = countWords(remoteMarkdown)

      // With both heads equal and nothing typed, there is no local version to keep:
      // an empty commit would only overwrite a server draft not taken in yet.
      if keepingLocal, pending != nil || document.localHeadNodeId != remoteHead {
        let localMarkdown =
          if let pending { pending.markdown } else {
            try await store.materializedMarkdown(
              documentLocalId: documentLocalId, nodeId: document.localHeadNodeId)
          }
        let timestamp = now()
        let nodeId = ulid()
        let patch = computePatch(remoteMarkdown, localMarkdown)
        let writing = try nodeWriting(
          for: GroupCommit(
            nodeId: nodeId, parentNodeId: remoteHead, patch: patch.encoded, snapshot: nil,
            selection: nil, markdown: localMarkdown),
          live: localWriting
        ).explicit?.encoded
        let node = DocNodeRecord(
          documentLocalId: documentLocalId, nodeId: nodeId, parentNodeId: remoteHead,
          patch: patch.encoded, snapshot: nil, selection: nil, origin: origin,
          createdAt: timestamp, writing: writing)
        let words = countWords(localMarkdown)
        let title = derivedTitle(for: localMarkdown)
        let job = OutboxJob(
          documentLocalId: documentLocalId, kind: .commitEdit, clientMutationId: ulid(),
          baseHeadNodeId: remoteHead,
          payload: OutboxPayload(
            title: title, nodeId: nodeId,
            parentNodeId: remoteHead, patch: patch.encoded, snapshot: nil,
            selection: nil, origin: origin, createdAt: timestamp, markdown: localMarkdown,
            wordCount: words, writing: writing
          ).encoded,
          createdAt: timestamp)

        try await store.resolveKeepingLocal(
          documentLocalId: documentLocalId, expecting: expectation, draft: draft,
          remoteMarkdown: remoteMarkdown, remoteWordCount: remoteWords,
          rebasedNode: node, rebasedMarkdown: localMarkdown, rebasedWordCount: words,
          title: title,
          rebasedJob: job, now: timestamp)
      } else {
        let path = overflowPath(from: document.localHeadNodeId, to: remoteHead)
        try await store.resolveKeepingRemote(
          documentLocalId: documentLocalId, expecting: expectation, draft: draft,
          markdown: remoteMarkdown, wordCount: remoteWords,
          title: derivedTitle(for: remoteMarkdown),
          overflowLeaving: path.leaving, overflowEntering: path.entering, now: now())
      }
    } catch {
      await sync?.endExclusiveQueue(localId: documentLocalId)
      try? await rebuildKeepingReplacedText()
      publish()
      armIdleCommitForDraft()
      throw error
    }
    await sync?.endExclusiveQueue(localId: documentLocalId)
    idleTask?.cancel()
    draftTask?.cancel()
    try await rebuildControllerFromStore()
    publish()
    armIdleCommitForDraft()
    await sync?.requestDrain()
    return true
  }

  // MARK: - Private

  private func handle(_ event: SyncEvent) async {
    await withTransition { await performHandle(event) }
  }

  private func performHandle(_ event: SyncEvent) async {
    switch event {
    case .documentChanged(let localId), .syncStateChanged(let localId, _):
      guard localId == documentLocalId else { return }
    case .diverged(let localId, _, _):
      guard localId == documentLocalId else { return }
    case .libraryChanged, .unsyncedWorkOnRemovedDocument, .jobUnsendable:
      return
    }
    do {
      try await followStore()
    } catch {
      logger.error(
        "reload after a sync event failed: \(String(describing: error), privacy: .public)")
      return
    }
    publish()
  }

  private func followStore() async throws {
    try await reload()
    // A remote head adoption re-materialized the head under us; the controller
    // has to be repositioned or the next commit would patch against stale text.
    if !isRepositioning, let document, controller?.currentNodeId != document.localHeadNodeId,
      controller?.hasPendingDraft == false
    {
      let markdown = (try? await store.materializedMarkdown(
        documentLocalId: documentLocalId, nodeId: document.localHeadNodeId))
        ?? document.markdown
      controller?.setCurrent(
        nodeId: document.localHeadNodeId, markdown: markdown,
        depthSinceSnapshot: depthSinceSnapshot(document.localHeadNodeId, nodesById))
    }
  }

  private func catchUpWithStore() async throws {
    try await followStore()
    if let document, !document.holdsServerDraft, let draft = document.draftMarkdown,
      controller.map({ !Self.sameText($0.draft, draft) }) == true
    {
      try await rebuildKeepingReplacedText()
    }
  }

  private func reload() async throws {
    let document = try await store.document(localId: documentLocalId)
    let nodes = try await store.nodes(documentLocalId: documentLocalId)
    let parkedReason = try await store.parkedReason(documentLocalId: documentLocalId)
    self.document = document
    nodesById = indexNodes(nodes.map(\.docNode))
    syncBlock = parkedReason.map(SyncBlock.init(parkedReason:))
  }

  private func derivedTitle(for markdown: String) -> String? {
    guard document?.titleMode == .derived else { return nil }
    return deriveTitle(markdown)
  }

  private func repairRecoveredEditorTitle(markdown: String, revision: Int) async throws -> Bool {
    guard let title = derivedTitle(for: markdown) else { return false }
    let timestamp = now()
    let job = OutboxJob(
      documentLocalId: documentLocalId,
      kind: .draftSave,
      clientMutationId: ulid(),
      payload: OutboxPayload(
        title: title, markdown: markdown, wordCount: countWords(markdown)
      ).encoded,
      createdAt: timestamp)
    return try await store.finishEditorIngressTitle(
      documentLocalId: documentLocalId,
      markdown: markdown,
      expectedDraftRevision: revision,
      title: title,
      job: job)
  }

  private func undoTarget(from nodeId: String) -> String? {
    var visited: Set = [nodeId]
    var parent = nodesById[nodeId]?.parentNodeId
    while let id = parent, let node = nodesById[id], visited.insert(id).inserted {
      if !isSuggestion(id) { return id }
      parent = node.parentNodeId
    }
    return nil
  }

  private func redoTarget(from nodeId: String) -> String? {
    guard !ancestorChain(nodeId, nodesById).contains(where: isSuggestion) else { return nil }
    var parents: Set = [nodeId]
    var steps: [DocNode] = []
    while !parents.isEmpty {
      let children = nodesById.values.filter {
        $0.parentNodeId.map(parents.contains) == true && !isSuggestion($0.nodeId)
      }
      steps += children.filter { !isKeptDraft($0) }
      parents = Set(children.filter(isKeptDraft).map(\.nodeId))
    }
    return steps.max { ($0.createdAt, $0.nodeId) < ($1.createdAt, $1.nodeId) }?.nodeId
  }

  private func isSuggestion(_ nodeId: String) -> Bool {
    nodesById[nodeId].map { isSuggestionOrigin($0.origin) } ?? false
  }

  private func scheduleIdleCommit(generation: Int) {
    guard schedulesTimers, let deadline = controller?.idleDeadline else { return }
    idleTask?.cancel()
    let delay = max(deadline - now(), 0)
    idleTask = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(Int(delay)))
      guard !Task.isCancelled else { return }
      try? await self?.tickIdle(expectedDraftRevision: generation)
    }
  }

  private func scheduleDraftSave(
    markdown: String, selection: NodeSelection?, generation: Int
  ) {
    guard schedulesTimers else { return }
    draftTask?.cancel()
    draftTask = Task { [weak self] in
      try? await Task.sleep(for: Self.draftDebounce)
      guard !Task.isCancelled else { return }
      await self?.writeDraft(
        markdown: markdown, selection: selection, expectedDraftRevision: generation)
    }
  }

  /// The debounced draft row plus the server-side draft save.
  ///
  /// `expectedDraftRevision` is the token captured when this was scheduled. The
  /// store refuses the write if the document has moved on, which is what stops a
  /// 250 ms task from writing change A back over change B.
  func writeDraft(
    markdown: String, selection: NodeSelection?, expectedDraftRevision: Int? = nil
  ) async {
    await withTransition {
      await performWriteDraft(
        markdown: markdown, selection: selection, expectedDraftRevision: expectedDraftRevision)
    }
  }

  private func performWriteDraft(
    markdown: String, selection: NodeSelection?, expectedDraftRevision: Int?
  ) async {
    // A debounce that fires after the freeze is still the user's text arriving
    // late. The draft it holds is already on disk from the write-ahead save.
    guard !isFrozen else { return }
    guard let document else { return }
    let words = countWords(markdown)
    let title = derivedTitle(for: markdown)
    let job = OutboxJob(
      documentLocalId: documentLocalId,
      kind: .draftSave,
      clientMutationId: ulid(),
      baseHeadNodeId: document.localHeadNodeId,
      payload: OutboxPayload(
        title: title, markdown: markdown, wordCount: words
      ).encoded,
      createdAt: now())
    do {
      _ = try await store.saveDraft(
        documentLocalId: documentLocalId, markdown: markdown, selection: selection,
        wordCount: words, title: title, job: job,
        expectedDraftRevision: expectedDraftRevision, now: now())
      try await reload()
    } catch StoreError.staleGeneration {
      // A newer change already landed. Dropping this is the point.
      return
    } catch {
      // The draft row is the crash-recovery guarantee; losing it silently is the
      // one failure the user would never be warned about.
      logger.error(
        "draft save failed for \(self.documentLocalId, privacy: .public): \(String(describing: error), privacy: .public)"
      )
    }
    publish()
    await sync?.requestDrain()
  }
}

/// An async gate: one waiter, one signal, no ordering assumptions beyond that.
///
/// This is the serialization primitive `withTransition` chains. It cannot be an
/// actor — the whole point is that waiting on it suspends the caller without
/// releasing anything the caller is protecting.
private final class TransitionGate: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Void, Never>?
  private var signalled = false

  func wait() async {
    await withCheckedContinuation { continuation in
      lock.lock()
      if signalled {
        lock.unlock()
        continuation.resume()
        return
      }
      self.continuation = continuation
      lock.unlock()
    }
  }

  func signal() {
    lock.lock()
    signalled = true
    let waiter = continuation
    continuation = nil
    lock.unlock()
    waiter?.resume()
  }
}
