import AppKit
import Combine
import Foundation
import Observation
import RectoCore
import RectoEditor
import RectoHistory
import RectoSync

@MainActor
@Observable
final class CloudDocumentModel {
    let localId: String
    let storage: RectoTextStorage
    private(set) var state: DocumentState
    var errorMessage: String? { actionError ?? saveError }
    private var actionError: String?
    private var saveError: String?
    private(set) var isEditable = true

    /// Extra editors on this document: a second pane in the same window. The
    /// engine attaches one view per storage and the session accepts one
    /// editor ingress per document, so a sibling pane gets its own storage and
    /// this model keeps every storage in step and funnels all their edits
    /// through its one ordered ingress.
    private var mirrors: [RectoTextStorage] = []
    private let session: DocumentSession
    private let registry: DocumentSessionRegistry
    private let edits: OrderedDocumentEdits
    private var ingressId: UUID?
    private var stateTask: Task<Void, Never>?
    private var isClosed = false

    static func open(
        localId: String,
        registry: DocumentSessionRegistry,
        waitForEditableHolder: Bool = false,
        afterIngressRegistered: (@MainActor @Sendable () async -> Void)? = nil,
        retryDelay: (@MainActor @Sendable () async throws -> Void)? = nil
    ) async throws -> CloudDocumentModel {
        while true {
            do {
                return try await openOnce(
                    localId: localId,
                    registry: registry,
                    afterIngressRegistered: afterIngressRegistered
                )
            } catch SessionError.editableHolderExists where waitForEditableHolder {
                try Task.checkCancellation()
                if let retryDelay {
                    try await retryDelay()
                } else {
                    try await Task.sleep(for: .milliseconds(10))
                }
            }
        }
    }

    private static func openOnce(
        localId: String,
        registry: DocumentSessionRegistry,
        afterIngressRegistered: (@MainActor @Sendable () async -> Void)?
    ) async throws -> CloudDocumentModel {
        let session = try await registry.session(for: localId)
        var model: CloudDocumentModel?
        do {
            try Task.checkCancellation()
            let state = await session.currentState
            try Task.checkCancellation()
            guard let state else { throw SessionError.notOpen }
            let opened = CloudDocumentModel(
                localId: localId,
                state: state,
                session: session,
                registry: registry
            )
            model = opened
            opened.edits.onAcceptanceChanged = { [weak opened] accepting in
                opened?.isEditable = accepting
            }
            opened.ingressId = try await registry.registerIngress(
                for: localId, opened.edits)
            await afterIngressRegistered?()
            try Task.checkCancellation()
            opened.isEditable = opened.edits.isAccepting
            return opened
        } catch {
            if let model {
                await model.close()
            } else {
                await registry.release(localId)
            }
            throw error
        }
    }

    private init(
        localId: String,
        state: DocumentState,
        session: DocumentSession,
        registry: DocumentSessionRegistry
    ) {
        self.localId = localId
        self.state = state
        self.session = session
        self.registry = registry
        storage = RectoTextStorage(documentId: localId, markdown: state.markdown)
        edits = OrderedDocumentEdits(
            store: registry.store, documentLocalId: localId, initialMarkdown: state.markdown,
            initialRevision: state.textRevision,
            tracksHistoryReceipts: true
        ) { change in
            try await session.applyPersistedLocalChange(
                markdown: change.markdown,
                selection: change.selection,
                structural: change.structural,
                generation: change.generation,
                origin: change.origin,
                preserveAcceptedOrder: true
            )
        }
        edits.beforeDrain = { [weak self] in await self?.keeping?.value }
        edits.onDrained = { [weak self] in self?.showState() }
        stateTask = Task { [weak self] in
            for await updated in await session.states {
                guard let self else { return }
                adopt(updated)
            }
        }
    }

    private weak var overflowDragSource: OverflowTextView?
    private var overflowDragText: String?

    func beginOverflowDrag(from source: OverflowTextView, text: String) {
        endOverflowDrag()
        let selection = source.selectedRange()
        guard source.documentLocalId == localId, source.window != nil,
              selection.length > 0, NSMaxRange(selection) <= (source.string as NSString).length,
              ((source.string as NSString).substring(with: selection) as NSString).isEqual(to: text) else { return }
        overflowDragSource = source
        overflowDragText = text
    }

    func endOverflowDrag() {
        overflowDragSource = nil
        overflowDragText = nil
    }

    /// A drag is a history boundary, but the native editor still owns its caret and edit path.
    private func consumeOverflowDrag(_ markdown: String, into storage: RectoTextStorage) -> Bool {
        guard let source = overflowDragSource,
              let dragged = overflowDragText, !dragged.isEmpty,
              let window = source.window,
              storage.textView.nsTextView?.window === window,
              allStorages.contains(where: { $0 === storage }),
              NSApp.currentEvent?.type != .keyDown else { return false }
        // Repeated text can shorten a minimal diff, so constrain the exact inserted run
        // with the common prefix and suffix instead of inferring a deletion target.
        guard Self.isOverflowInsertion(before: edits.lastAcceptedMarkdown, after: markdown,
                                       dragged: storage.lineEnding.normalize(dragged)) else { return false }
        endOverflowDrag()
        return true
    }

    static func isOverflowInsertion(before: String, after: String, dragged: String) -> Bool {
        let before = before as NSString
        let after = after as NSString
        let normalized = dragged as NSString
        guard normalized.length > 0 else { return false }
        guard after.length == before.length + normalized.length else { return false }
        var prefix = 0
        while prefix < before.length && before.character(at: prefix) == after.character(at: prefix) { prefix += 1 }
        var suffix = 0
        while suffix < before.length && before.character(at: before.length - suffix - 1) == after.character(at: after.length - suffix - 1) { suffix += 1 }
        let earliest = before.length - suffix
        guard earliest <= prefix else { return false }
        let range = after.range(of: normalized as String, options: .literal,
                                range: NSRange(location: earliest, length: prefix - earliest + normalized.length))
        guard range.location != NSNotFound,
              (after.replacingCharacters(in: range, with: "") as NSString).isEqual(to: before as String) else { return false }
        return true
    }

    /// Move `range` of the draft to the end of Overflow as one history step.
    func stashInOverflow(_ range: NSRange) async {
        let markdown = storage.markdown
        guard range.length > 0, NSMaxRange(range) <= (markdown as NSString).length else {
            actionError = "Select the text to stash in Overflow."
            return
        }
        await perform {
            guard try await session.moveToOverflow(expectedMarkdown: markdown, range: range) else {
                throw OverflowMoveFailure.draftChanged
            }
        }
    }

    /// Move the selected Overflow text into the draft in place of `range`, as one history step.
    func moveFromOverflow(_ notes: OverflowModel, notesRange: NSRange, into range: NSRange) async {
        let markdown = storage.markdown
        let record = notes.record
        let notesText = record.markdown as NSString
        guard notes.unsavedMarkdown == nil, notesRange.length > 0, NSMaxRange(notesRange) <= notesText.length,
              NSMaxRange(range) <= (markdown as NSString).length else {
            actionError = "Select saved Overflow text to move into the draft."
            return
        }
        await perform {
            guard try await session.moveFromOverflow(
                expectedMarkdown: markdown, replacing: range,
                notesText: notesText.substring(with: notesRange), notesLocation: notesRange.location,
                notesGeneration: record.generation)
            else { throw OverflowMoveFailure.draftChanged }
        }
    }

    enum OverflowMoveFailure: LocalizedError {
        case draftChanged
        var errorDescription: String? { "The draft changed before the move. Select the text again." }
    }

    // MARK: - Alternatives

    /// A wording shown in place but not yet kept. The text it was shown over
    /// is `base`; nothing reaches the history until it is kept.
    struct AlternativePreview: Equatable {
        let groupId: String
        let startId: String
        var shownId: String
        let base: String
        let baseWriting: WritingState
        /// The a/an in front of the passage, corrected for the wording on show.
        var article: ArticleFix?
    }

    struct ArticleFix: Equatable {
        let range: NSRange
        let text: String
    }

    private func shownChoice(_ preview: AlternativePreview) -> (state: WritingState, range: NSRange, text: String)? {
        preview.baseWriting.choosing(
            preview.shownId, in: preview.groupId, markdown: preview.base,
            article: preview.article.map { ($0.range, $0.text) })
    }

    /// The article to use before `candidate` where the passage follows "a" or
    /// "an", as the prose linter's indefinite-article rule judges it (so "an
    /// hour" and "a university" come out right). Nil when nothing changes.
    static func articleFix(before range: NSRange, in markdown: String, candidate: String) async -> ArticleFix? {
        let source = markdown as NSString
        let before = source.substring(to: range.location)
        guard let match = try? NSRegularExpression(pattern: #"(?:^|[^\p{L}\p{N}])(an?|AN?|An)(\s+)$"#)
            .firstMatch(in: before, range: NSRange(location: 0, length: (before as NSString).length))
        else { return nil }
        let articleRange = match.range(at: 1)
        let article = (before as NSString).substring(with: articleRange)
        guard let issues = try? await SharedRectoCore.core().lint("\(article) \(candidate)", categories: [.readability]),
              let issue = issues.first(where: { $0.from == 0 && $0.to == (article as NSString).length }),
              let expected = issue.message.firstMatch(of: /expected `([^`]+)`/)?.1
        else { return nil }
        return ArticleFix(range: articleRange, text: String(expected))
    }

    private func shownText(_ preview: AlternativePreview) -> String? {
        shownChoice(preview).map { (preview.base as NSString).replacingCharacters(in: $0.range, with: $0.text) }
    }

    private(set) var preview: AlternativePreview?
    private var keeping: Task<Void, Never>?
    private var heldOver: String?
    private var heldEdits: [(edit: RectoEditorEdit, origin: String?)] = []
    private var idCounter = 0

    /// Alternatives for the text on screen, which can be ahead of the session
    /// by edits still in the queue.
    var writing: WritingState {
        if let preview, let choice = shownChoice(preview), let shown = shownText(preview) {
            return onScreen(choice.state, of: shown)
        }
        return onScreen(state.writing, of: state.markdown)
    }

    private func onScreen(_ writing: WritingState, of markdown: String) -> WritingState {
        guard !(markdown as NSString).isEqual(to: storage.markdown) else { return writing }
        guard !writing.isEmpty else { return writing }
        return writing.mapped(through: computePatch(markdown, storage.markdown), into: JSString(storage.markdown))
    }

    private func newId() -> String {
        idCounter += 1
        return "\(UUID().uuidString.prefix(8))-\(idCounter)"
    }

    /// Save `text` as another wording for `range` of the draft.
    func addAlternative(_ text: String, at range: NSRange, scope: AlternativeGroup.Scope) async {
        let shown = storage.markdown
        await keepAlternative()
        await edits.waitUntilDrained()
        let markdown = storage.markdown
        guard let range = range.carried(from: shown, to: markdown) else {
            actionError = "The draft changed. Select the text again."
            return
        }
        guard let next = writing.adding(text, author: .human, scope: scope, at: range, in: markdown, newId: newId) else {
            actionError = "Alternatives cannot overlap another passage with alternatives."
            return
        }
        guard next != writing else { return }
        await perform {
            guard try await session.applyWriting(expectedMarkdown: markdown, writing: next) else {
                throw AlternativeFailure.draftChanged
            }
        }
    }

    /// Add Assist wordings for `range` as one history step, so one Undo removes them.
    func addSuggestedAlternatives(_ texts: [String], at range: NSRange, scope: AlternativeGroup.Scope, on base: String) async {
        await keepAlternative()
        await edits.waitUntilDrained()
        guard (storage.markdown as NSString).isEqual(to: base) else {
            actionError = "The draft changed while Assist was suggesting. Try again."
            return
        }
        var next = writing
        for text in texts {
            guard let added = next.adding(text, author: .ai, scope: scope, at: next.group(covering: range)?.range ?? range,
                                          in: base, newId: newId) else { continue }
            next = added
        }
        guard next != writing else { return }
        await perform {
            guard try await session.applyWriting(expectedMarkdown: base, writing: next) else {
                throw AlternativeFailure.draftChanged
            }
        }
    }

    /// Show `candidateId` in place without keeping it. The article in front
    /// follows a moment later, once the linter has judged it.
    func showAlternative(_ candidateId: String, in groupId: String) {
        guard keeping == nil else { return }
        if preview == nil {
            guard let group = writing.alternatives.first(where: { $0.id == groupId }) else { return }
            preview = AlternativePreview(
                groupId: groupId, startId: group.activeId, shownId: group.activeId,
                base: storage.markdown, baseWriting: writing)
        }
        guard var preview,
              let group = preview.baseWriting.alternatives.first(where: { $0.id == groupId }),
              let candidate = group.candidates.first(where: { $0.id == candidateId }) else { return }
        preview.shownId = candidateId
        preview.article = nil
        self.preview = preview
        showPreviewText()
        let base = preview.base
        Task { [weak self] in
            let fix = await Self.articleFix(before: group.range, in: base, candidate: candidate.text)
            guard let self, fix != nil, self.keeping == nil,
                  self.preview?.shownId == candidateId, self.preview?.base == base else { return }
            self.preview?.article = fix
            self.showPreviewText()
        }
    }

    private func showPreviewText() {
        guard let preview, let shown = shownText(preview) else { return }
        for storage in allStorages { storage.markdown = shown }
    }

    /// Keep the wording on show as one history step.
    func keepAlternative() async {
        while preview != nil || keeping != nil {
            startKeeping()
            await keeping?.value
        }
    }

    func startKeeping() {
        guard let preview, keeping == nil else { return }
        guard edits.isAccepting else { return restoreAlternative() }
        heldOver = shownText(preview)
        keeping = Task { await keep(preview) }
    }

    private func keep(_ shown: AlternativePreview) async {
        var kept: AlternativePreview?
        defer { replayHeldEdits(changing: patches(from: shown, to: kept)) }
        var preview = shown
        if preview.shownId != preview.startId, preview.article == nil,
           let group = preview.baseWriting.alternatives.first(where: { $0.id == preview.groupId }),
           let candidate = group.candidates.first(where: { $0.id == preview.shownId }) {
            preview.article = await Self.articleFix(before: group.range, in: preview.base, candidate: candidate.text)
        }
        guard preview.shownId != preview.startId, let choice = shownChoice(preview) else { return }
        await perform {
            guard try await session.applyWriting(
                expectedMarkdown: preview.base, replacing: choice.range, with: choice.text, writing: choice.state)
            else { throw AlternativeFailure.draftChanged }
            kept = preview
        }
    }

    private func patches(from shown: AlternativePreview, to kept: AlternativePreview?) -> [(range: NSRange, text: String)] {
        guard let group = shown.baseWriting.alternatives.first(where: { $0.id == shown.groupId }),
              let candidate = group.candidates.first(where: { $0.id == shown.shownId }) else { return [] }
        let base = shown.base as NSString
        var patches: [(range: NSRange, text: String)] = []
        var shift = 0
        if let article = shown.article ?? kept?.article {
            let text = shown.article?.text ?? base.substring(with: article.range)
            patches.append((
                NSRange(location: article.range.location, length: (text as NSString).length),
                kept?.article?.text ?? base.substring(with: article.range)))
            shift = (text as NSString).length - article.range.length
        }
        if kept == nil {
            patches.append((
                NSRange(location: group.range.location + shift, length: (candidate.text as NSString).length),
                base.substring(with: group.range)))
        }
        return patches
    }

    private func replayHeldEdits(changing known: [(range: NSRange, text: String)]) {
        let held = heldEdits
        let shown = heldOver
        heldEdits = []
        heldOver = nil
        keeping = nil
        preview = nil
        let current = edits.lastAcceptedMarkdown
        for (edit, origin) in held {
            let text = RectoTextStorage.replaying(
                edit.markdown, typedOver: shown ?? current, changing: known, onto: current)
            guard !(text as NSString).isEqual(to: edits.lastAcceptedMarkdown) else { continue }
            edits.accept(markdown: text, structural: edit.structural, origin: origin, takenBeforeFreeze: true)
        }
        showAcceptedText()
    }

    func applyRewrite(_ next: String, of markdown: String, origin: String) async throws -> String? {
        await edits.waitUntilDrained()
        guard edits.isAccepting else { throw SessionError.frozen }
        guard keeping == nil, preview == nil, (storage.markdown as NSString).isEqual(to: markdown) else { return nil }
        heldOver = markdown
        let commit = Task { () -> Result<String?, any Error> in
            defer { replayHeldEdits(changing: []) }
            let result: Result<String?, any Error>
            do {
                result = .success(try await session.applyRewrite(
                    expectedMarkdown: markdown, with: next, origin: origin))
            } catch {
                result = .failure(error)
            }
            if let updated = await session.currentState { adopt(updated) }
            return result
        }
        keeping = Task { _ = await commit.value }
        return try await commit.value.get()
    }

    /// Put back the wording that showed before the preview.
    func restoreAlternative() {
        guard preview != nil, keeping == nil else { return }
        preview = nil
        showAcceptedText()
    }

    func removeAlternative(_ candidateId: String, from groupId: String) async {
        await keepAlternative()
        await edits.waitUntilDrained()
        let markdown = storage.markdown
        guard let next = writing.removing(candidateId, from: groupId) else { return }
        await perform {
            guard try await session.applyWriting(expectedMarkdown: markdown, writing: next) else {
                throw AlternativeFailure.draftChanged
            }
        }
    }

    /// Revive the ghost at `range` if there is one, otherwise set the selection
    /// aside in place. One history step either way.
    func toggleGhost(_ range: NSRange) async {
        let shown = storage.markdown
        await keepAlternative()
        await edits.waitUntilDrained()
        let markdown = storage.markdown
        guard let range = range.carried(from: shown, to: markdown) else {
            actionError = "The draft changed. Select the text again."
            return
        }
        let current = writing
        let next: WritingState
        if let ghost = current.ghost(containing: range.location),
           range.length == 0 || NSMaxRange(range) <= ghost.location + ghost.length {
            next = current.reviving(ghost.id)
        } else if let ghosted = current.ghosting(range, newId: newId) {
            next = ghosted
        } else {
            actionError = "Select the text to ghost, or put the caret in a ghost to revive it."
            return
        }
        await perform {
            guard try await session.applyWriting(expectedMarkdown: markdown, writing: next) else {
                throw AlternativeFailure.draftChanged
            }
        }
    }

    /// Delete `cuts` of `base` as one history step, carrying alternatives and
    /// ghosts through each. False when the draft is no longer `base`.
    @discardableResult
    func applyCuts(_ cuts: [NSRange], on base: String) async -> Bool {
        await keepAlternative()
        await edits.waitUntilDrained()
        let ordered = cuts.filter { $0.length > 0 }.sorted { $0.location < $1.location }
        guard (storage.markdown as NSString).isEqual(to: base),
              let first = ordered.first, let last = ordered.last,
              NSMaxRange(last) <= (base as NSString).length,
              zip(ordered, ordered.dropFirst()).allSatisfy({ NSMaxRange($0) <= $1.location })
        else { return false }
        var text = base
        var state = writing
        for cut in ordered.reversed() {
            text = (text as NSString).replacingCharacters(in: cut, with: "")
            state = state.mapped(through: TextPatch(from: cut.location, to: NSMaxRange(cut), insert: ""), into: JSString(text))
        }
        let span = NSRange(location: first.location, length: NSMaxRange(last) - first.location)
        let removed = ordered.reduce(0) { $0 + $1.length }
        let replacement = (text as NSString).substring(with: NSRange(location: first.location, length: span.length - removed))
        var applied = false
        await perform {
            applied = try await session.applyWriting(
                expectedMarkdown: base, replacing: span, with: replacement, writing: state)
            guard applied else { throw AlternativeFailure.draftChanged }
        }
        return applied
    }

    /// The draft as readers get it: ghosted passages left out.
    var readerMarkdown: String { writing.readerMarkdown(storage.markdown) }

    enum AlternativeFailure: LocalizedError {
        case draftChanged
        var errorDescription: String? { "The draft changed while saving the alternative. Try again." }
    }

    var pendingEditCount: Int { edits.pendingCount }
    /// `pendingEditCount` as it changes. The queue is an `ObservableObject`,
    /// which Observation does not track, so a view that shows the count has to
    /// subscribe rather than read it in `body`.
    var pendingEditCounts: Published<Int>.Publisher { edits.$pendingCount }
    var editError: String? { edits.lastError ?? edits.lastTitleError ?? errorMessage }

    func accept(_ markdown: String) {
        accept(RectoEditorEdit(markdown: markdown, structural: false))
    }

    func accept(_ edit: RectoEditorEdit) {
        accept(edit, from: storage)
    }

    /// An edit typed into `source`. The other storages take it at once, on
    /// this turn, so a writer switching panes never types over stale text;
    /// then it joins the ordered queue like any edit.
    @discardableResult
    func accept(_ edit: RectoEditorEdit, from source: RectoTextStorage, origin: String? = nil) -> Bool {
        // A preview is not in the history; typing over it would record the
        // shown wording as an edit of the original. Keep or restore it first.
        if let shown = heldOver ?? preview.flatMap(shownText) {
            guard edits.isAccepting, keeping != nil else {
                source.markdown = heldEdits.last?.edit.markdown ?? shown
                if !edits.isAccepting { restoreAlternative() }
                return false
            }
            guard !(edit.markdown as NSString).isEqual(to: heldEdits.last?.edit.markdown ?? shown) else { return true }
            for sibling in allStorages where sibling !== source { sibling.markdown = edit.markdown }
            heldEdits.append((edit, origin))
            return true
        }
        let markdown = edit.markdown
        guard !(markdown as NSString).isEqual(to: source.markdown)
            || !(markdown as NSString).isEqual(to: state.markdown)
            || !(markdown as NSString).isEqual(to: edits.lastAcceptedMarkdown)
        else { return true }
        for sibling in allStorages where sibling !== source {
            sibling.markdown = markdown
        }
        let overflowInsertion = consumeOverflowDrag(markdown, into: source)
        guard edits.accept(markdown: markdown, structural: edit.structural || overflowInsertion, origin: origin) else {
            showAcceptedText()
            return false
        }
        return true
    }

    /// A storage for another pane on this document, starting where the others are.
    func makeMirror() -> RectoTextStorage {
        let mirror = RectoTextStorage(documentId: "\(localId)#\(UUID().uuidString)", markdown: storage.markdown)
        mirrors.append(mirror)
        return mirror
    }

    func removeMirror(_ mirror: RectoTextStorage) {
        mirrors.removeAll { $0 === mirror }
    }

    private var allStorages: [RectoTextStorage] { [storage] + mirrors }

    /// `:w`. Drain what the editor produced and force-commit the session's
    /// draft, the same thing closing the window does short of releasing it.
    func save() async {
        await edits.drain()
        do {
            try await session.flush()
            saveError = nil
        } catch {
            saveError = writerMessage(
                error, otherwise: "Recto couldn’t save this document. Copy your text to keep it safe.")
        }
    }

    /// `:w`, then wait for the sync state to reach `.synced`, polling the
    /// session's published state for at most `timeout`. `false` offline or on
    /// a sync failure, which leaves the server behind this Mac.
    func syncForExport(timeout: Duration = .seconds(5)) async -> Bool {
        await save()
        let deadline = ContinuousClock.now + timeout
        while ContinuousClock.now < deadline {
            if edits.pendingCount == 0, state.syncState == .synced { return true }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return edits.pendingCount == 0 && state.syncState == .synced
    }

    func undo() async {
        await performNavigation { try await session.undo() }
    }

    func takeBack(_ nodeId: String) async -> Bool? {
        await performNavigation { try await session.undo(only: nodeId) }
    }

    func redo() async {
        await performNavigation { try await session.redo() }
    }

    // MARK: - History panel

    func historyNodes() async -> [DocNode] {
        await session.historyNodes()
    }

    func markdown(at nodeId: String) async throws -> String {
        try await session.markdown(at: nodeId)
    }

    /// A pointer move to any node: the undo tree's click.
    func navigate(to nodeId: String) async {
        await performNavigation(ifNotMoved: "New text arrived, so Recto didn’t move in the history. Try again.") {
            try await session.navigate(to: nodeId)
        }
    }

    /// The web's additive restore (D9): the version's text becomes a new node
    /// on top of the current one, so nothing after it is lost.
    func restore(_ nodeId: String) async {
        do {
            let text = try await session.markdown(at: nodeId)
            actionError = nil
            await keepAlternative()
            for storage in allStorages { storage.markdown = text }
            guard accept(RectoEditorEdit(markdown: text, structural: true), from: storage) else {
                actionError = "Recto couldn’t restore this version. Your current text hasn’t changed."
                return
            }
            await save()
        } catch {
            actionError = writerMessage(
                error, otherwise: "Recto couldn’t restore this version. Your current text hasn’t changed.")
        }
    }

    func keepLocalBranch() async {
        await perform {
            try await session.resolveDivergenceKeepingLocal()
        }
    }

    func keepRemoteBranch() async {
        await perform {
            try await session.resolveDivergenceKeepingRemote()
        }
    }

    func close() async {
        guard !isClosed else { return }
        isClosed = true
        endOverflowDrag()
        stateTask?.cancel()
        await edits.freezeAndDrain()
        do {
            try await session.flush()
        } catch {
            actionError = writerMessage(
                error, otherwise: "Recto couldn’t save this document. Copy your text to keep it safe.")
        }
        if let ingressId {
            await registry.unregisterIngress(ingressId)
            self.ingressId = nil
        }
        await registry.release(localId)
    }

    @discardableResult
    private func performNavigation(
        ifNotMoved notMoved: String? = nil, _ action: () async throws -> Bool
    ) async -> Bool? {
        await keepAlternative()
        await edits.waitUntilDrained()
        do {
            let moved = try await action()
            if let updated = await session.currentState { adopt(updated) }
            saveError = nil
            actionError = moved ? nil : notMoved
            return moved
        } catch {
            actionError = writerMessage(
                error, otherwise: "Recto couldn’t move in the history. Your text hasn’t changed.")
            return nil
        }
    }

    private func perform(_ action: () async throws -> Void) async {
        await edits.waitUntilDrained()
        do {
            try await action()
            saveError = nil
            actionError = nil
        } catch {
            actionError = writerMessage(
                error, otherwise: "That didn’t work. Your text hasn’t changed. Try again.")
        }
        if let updated = await session.currentState { adopt(updated) }
    }

    private func adopt(_ updated: DocumentState) {
        guard updated.order > state.order else { return }
        state = updated
        showState()
    }

    private func showState() {
        guard edits.pendingCount == 0 else { return }
        edits.adoptAuthoritativeMarkdown(state.markdown, revision: state.textRevision)
        guard preview == nil, heldOver == nil else { return }
        showAcceptedText()
    }

    private func showAcceptedText() {
        let text = edits.lastAcceptedMarkdown
        for storage in allStorages where !(storage.markdown as NSString).isEqual(to: text) {
            storage.markdown = text
        }
    }
}

extension NSRange {
    func carried(from old: String, to new: String) -> NSRange? {
        let old = old as NSString
        let new = new as NSString
        guard upperBound <= old.length else { return nil }
        var start = 0
        while start < min(old.length, new.length), old.character(at: start) == new.character(at: start) { start += 1 }
        var end = 0
        while end < min(old.length, new.length),
              old.character(at: old.length - end - 1) == new.character(at: new.length - end - 1) { end += 1 }
        let moved: NSRange
        if start >= upperBound {
            moved = self
        } else if end >= old.length - location {
            moved = NSRange(location: location + new.length - old.length, length: length)
        } else {
            return nil
        }
        return Self.splitsWord(old, at: location) == Self.splitsWord(new, at: moved.location)
            && Self.splitsWord(old, at: upperBound) == Self.splitsWord(new, at: moved.upperBound) ? moved : nil
    }

    private static func splitsWord(_ text: NSString, at location: Int) -> Bool {
        guard location > 0, location < text.length else { return false }
        return [location - 1, location].allSatisfy { index in
            text.substring(with: text.rangeOfComposedCharacterSequence(at: index))
                .allSatisfy { $0.isLetter || $0.isNumber }
        }
    }

    func shifted(through patch: TextPatch) -> NSRange? {
        let delta = patch.insert.count - (patch.to - patch.from)
        if patch.to <= location { return NSRange(location: location + delta, length: length) }
        if patch.from >= upperBound { return self }
        if patch.from >= location, patch.to <= upperBound, length + delta > 0 {
            return NSRange(location: location, length: length + delta)
        }
        return nil
    }
}

// MARK: - RectoEditorHistory

extension CloudDocumentModel: RectoEditorHistory {
    /// `DocumentSession` is an actor, so the step cannot land inside the
    /// keystroke. It is started here and reaches the editor as the storage
    /// change `adopt` makes; vim then follows the caret the engine's patch
    /// mapping produces (near the change, not vim-exact) until B4 gives the
    /// session a synchronous head/parent cache (plan 024).
    func performHistory(_ direction: RectoHistoryDirection) -> RectoHistoryOutcome? {
        switch direction {
        case .undo: Task { await undo() }
        case .redo: Task { await redo() }
        }
        return nil
    }

    /// Every `onEdit` is its own session node until B4 groups them.
    func beginCommandGroup() {}

    func endCommandGroup() {}
}
