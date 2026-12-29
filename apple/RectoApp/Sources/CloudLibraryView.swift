import AppKit
import RectoAuth
import RectoEditor
import RectoStore
import SwiftUI

struct CloudLibraryView: View {
    let model: RectoApplicationModel
    @State private var layout = PaneLayout()
    @State private var owner: String?
    @State private var frames: [UUID: CGRect] = [:]
    @State private var documents = PaneDocuments()
    /// A citation to land on once its document opens.
    @State private var pendingJump: (localId: String, offset: Int)?
    @State private var columnVisibility = NavigationSplitViewVisibility.automatic
    /// What the sidebar was before zen hid it, to put it back after.
    @State private var visibilityBeforeZen: NavigationSplitViewVisibility?
    @FocusState private var documentsFocused: Bool
    /// The active pane's editor should take the keyboard once it is on
    /// screen. True at first, so opening the app lands in the text; a
    /// selection made by arrowing through the list leaves it false, so the
    /// list keeps the keyboard while the writer browses.
    @State private var editorWantsKeyboard = true
    @State private var searchQuery = ""
    @State private var search = LibrarySearchModel()
    @State private var submitTask: Task<Void, Never>?
    @FocusState private var searchFocused: Bool

    private var theme: RectoEditorTheme { StudioSettings.shared.theme }

    var body: some View {
        @Bindable var model = model
        NavigationSplitView(columnVisibility: $columnVisibility) {
            let groups = search.displayedGroups(documents: model.documents, query: searchQuery)
            let shared = (model.guests?.documents ?? []).filter {
                searchQuery.isEmpty || $0.title.localizedCaseInsensitiveContains(searchQuery)
            }
            List(selection: $model.librarySelection) {
                ForEach(groups, id: \.title) { group in
                    Section {
                        ForEach(group.documents, id: \.localId) { document in
                            documentRow(document)
                        }
                    } header: {
                        Text(group.title)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                }
                if !shared.isEmpty || model.guests?.failed == true {
                    Section("Shared with you") {
                        ForEach(shared) { document in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(document.title).lineLimit(1)
                                Text(document.role.access).font(.caption).foregroundStyle(.secondary)
                            }
                            .tag(LibrarySelection.guest(document.id))
                            .listRowBackground(
                                RoundedRectangle(cornerRadius: 6)
                                    .fill(Color(nsColor: theme.accent.withAlphaComponent(
                                        model.guests?.selected?.documentId == document.id ? 0.2 : 0)))
                                    .padding(.horizontal, 8)
                            )
                        }
                        if model.guests?.failed == true {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Shared documents didn’t load.")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                Button("Try again") { model.guests?.follow() }
                                    .controlSize(.small)
                            }
                        }
                    }
                }
            }
            .overlay {
                if groups.isEmpty, shared.isEmpty, model.guests?.failed != true,
                   !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                   !search.isAwaitingResults(for: searchQuery) {
                    ContentUnavailableView.search(text: searchQuery)
                } else if groups.isEmpty, shared.isEmpty, model.guests?.failed != true,
                          searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    ContentUnavailableView {
                        Text("No documents on this Mac yet")
                    } actions: {
                        Button("New document") { Task { await model.createDocument() } }
                    }
                }
            }
            .searchable(text: $searchQuery, placement: .sidebar, prompt: "Search")
            .searchFocused($searchFocused)
            .onChange(of: searchQuery) { _, query in
                submitTask?.cancel()
                submitTask = nil
                search.clearIfEmpty(query, documents: model.documents)
            }
            .onDisappear {
                submitTask?.cancel()
                submitTask = nil
            }
            .task(id: LibrarySearchModel.key(documents: model.documents, query: searchQuery)) {
                await search.run(documents: model.documents, query: searchQuery)
            }
            // Return in the search field opens the first match for writing.
            .onSubmit(of: .search) {
                submitTask?.cancel()
                submitTask = nil
                if search.isAwaitingResults(for: searchQuery) {
                    let query = searchQuery
                    submitTask = Task {
                        guard let current = await search.run(documents: model.documents, query: query, debounce: .zero),
                              !Task.isCancelled, searchQuery == query else { return }
                        let currentShared = (model.guests?.documents ?? []).filter {
                            query.isEmpty || $0.title.localizedCaseInsensitiveContains(query)
                        }
                        if let first = current.first?.documents.first {
                            model.librarySelection = .owned(first.localId)
                        } else if let first = currentShared.first {
                            model.librarySelection = .guest(first.id)
                        }
                        model.request(.focusEditor)
                    }
                    return
                }
                if let first = groups.first?.documents.first {
                    model.librarySelection = .owned(first.localId)
                } else if let first = shared.first {
                    model.librarySelection = .guest(first.id)
                }
                model.request(.focusEditor)
            }
            .scrollContentBackground(.hidden)
            .background(Color(nsColor: theme.canvas))
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if model.isOfflineSession {
                    HStack(spacing: 6) {
                        Image(systemName: "wifi.slash")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                        Text(model.isRetryingConnection ? "Reconnecting…" : "Offline")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer(minLength: 0)
                        Button("Retry") {
                            Task { await model.retryConnection() }
                        }
                        .controlSize(.small)
                        .disabled(model.isRetryingConnection)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color(nsColor: theme.canvas))
                    .overlay(alignment: .top) {
                        Color(nsColor: theme.line.withAlphaComponent(0.55)).frame(height: 1)
                    }
                }
            }
            .focused($documentsFocused)
            // Return opens the highlighted document for writing.
            .onKeyPress(.return) {
                model.request(.focusEditor)
                return .handled
            }
            .navigationSplitViewColumnWidth(min: 220, ideal: 260, max: 380)
            .navigationTitle("Documents")
            .toolbar {
                ToolbarItemGroup {
                    Button("New document", systemImage: "square.and.pencil") {
                        Task { await model.createDocument() }
                    }
                    .help(CommandRegistry.help("New document", command: "new-document"))
                    Button("Open copied link", systemImage: "link") {
                        Task {
                            if let text = NSPasteboard.general.string(forType: .string),
                               let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
                               await model.openDocument(from: url) { return }
                            model.errorMessage = "Copy a Recto document link, then try again."
                        }
                    }
                    .help("Open a copied Recto document link")
                    Menu("Account", systemImage: "person.crop.circle") {
                        Button("Delete account…", role: .destructive) { model.present(.deleteAccount) }
                        Button("Sign out…") { model.isConfirmingSignOut = true }
                    }
                    .help("Account")
                }
            }
        } detail: {
            Group {
                if let review = model.guests?.selected {
                    GuestReviewView(review: review).id(ObjectIdentifier(review))
                } else {
                    PaneTreeView(node: layout.root) { pane in
                        paneView(pane)
                    }
                }
            }
            // No title-bar fill: the document's backdrop runs up under it, so
            // the window is one surface rather than a grey band over the page.
            .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        }
        .onChange(of: documentIds, initial: true) { _, ids in
            guard let account = model.authStatus.userId, let ids else { return }
            if owner == nil {
                owner = account
                if var saved = PaneLayout.restore(owner: account) {
                    saved.reconcile(ids)
                    if model.pendingCaret != nil || model.keyboardRequest?.kind == .focusEditor {
                        saved.setActiveDocument(model.selectedDocumentId)
                    }
                    layout = saved
                    if model.guests?.selected == nil { model.selectedDocumentId = saved.activePane?.documentId }
                } else {
                    layout.setActiveDocument(model.selectedDocumentId)
                }
            } else if owner == account {
                let waiting = layout.activePane?.documentId == nil && layout.activePane?.serverId != nil
                layout.reconcile(ids)
                if waiting, model.guests?.selected == nil { model.selectedDocumentId = layout.activePane?.documentId }
            }
        }
        .onChange(of: layout) { _, current in
            guard let owner, owner == model.authStatus.userId, let documentIds else { return }
            var saved = current
            saved.reconcile(documentIds)
            saved.save(owner: owner)
        }
        .onChange(of: model.selectedDocumentId) { _, selected in
            // The sidebar and the palette open documents in the active pane.
            guard model.guests?.selected == nil, model.selectedDocumentId == selected, model.authStatus.userId == owner else { return }
            if layout.activePane?.documentId != selected { layout.setActiveDocument(selected) }
        }
        .onChange(of: layout.activePane?.documentId) { _, active in
            if model.guests?.selected == nil, model.selectedDocumentId != active { model.selectedDocumentId = active }
        }
        .onChange(of: model.keyboardRequest) { _, request in
            guard let request else { return }
            handle(request.kind)
        }
        .onPreferenceChange(ZenPreferenceKey.self) { isZen in
            if isZen {
                visibilityBeforeZen = visibilityBeforeZen ?? columnVisibility
                columnVisibility = .detailOnly
            } else if let previous = visibilityBeforeZen {
                columnVisibility = previous
                visibilityBeforeZen = nil
            }
        }
        .overlay(alignment: .bottom) {
            if let errorMessage = model.errorMessage {
                HStack(spacing: 10) {
                    Text(errorMessage).textSelection(.enabled)
                    Button("Dismiss", systemImage: "xmark") { model.errorMessage = nil }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                        .help("Dismiss")
                }
                .padding(10)
                .background(.regularMaterial, in: .rect(cornerRadius: 8))
                .padding()
            }
        }
        .sheet(item: $model.libraryPrompt) { prompt in
            LibraryActionSheet(model: model, prompt: prompt)
        }
        .confirmationDialog("Sign out of Recto?", isPresented: $model.isConfirmingSignOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { Task { await model.signOut() } }
        } message: {
            Text("This removes your synced documents from this Mac. They stay in your account. If a change hasn’t synced yet, Recto keeps you signed in.")
        }
    }
}

extension CloudLibraryView {
    private var documentIds: [String: String?]? {
        guard model.loadedLibraryOwner != nil else { return nil }
        return Dictionary(uniqueKeysWithValues: model.documents.map { ($0.localId, $0.convexId) })
    }

    private func documentRow(_ document: DocumentRecord) -> some View {
        let isSelected = document.localId == model.selectedDocumentId
        return HStack {
            DocumentRow(document: document)
            Button("Open beside", systemImage: "rectangle.split.2x1") {
                if layout.openBeside(document.localId) {
                    model.selectedDocumentId = document.localId
                    editorWantsKeyboard = true
                }
            }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
            .help(
                layout.panes.count >= PaneLayout.maxPanes
                    ? "Close a pane to open another beside it (up to \(PaneLayout.maxPanes))"
                    : "Open beside"
            )
            .disabled(layout.panes.count >= PaneLayout.maxPanes)
        }
            .tag(LibrarySelection.owned(document.localId))
            .contextMenu {
                Button("Rename document…") { model.present(.rename(document)) }
                Button("Delete document…", role: .destructive) { model.present(.remove(document)) }
            }
            .background(SystemSelectionHidden())
            // The design's accent wash instead of the system's solid
            // highlight, deeper while the list has the keyboard so the
            // writer can see where typing would go.
            .listRowBackground(
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(Color(nsColor: theme.accent.withAlphaComponent(
                        isSelected ? (documentsFocused ? 0.26 : 0.15) : 0)))
                    .padding(.horizontal, 8)
            )
    }

    private func handle(_ request: RectoApplicationModel.KeyboardRequest.Kind) {
        switch request {
        case .focusDocuments:
            editorWantsKeyboard = false
            if columnVisibility == .detailOnly { columnVisibility = .all }
            documentsFocused = true
        case .focusEditor:
            editorWantsKeyboard = true
        case .toggleSidebar:
            columnVisibility = columnVisibility == .detailOnly ? .all : .detailOnly
        case .focusSearch:
            editorWantsKeyboard = false
            if columnVisibility == .detailOnly { columnVisibility = .all }
            searchFocused = true
        }
    }

    private func openCitation(_ convexId: String, _ offset: Int) {
        guard let localId = model.documents.first(where: { $0.convexId == convexId })?.localId else {
            model.errorMessage = "That draft isn't on this Mac yet."
            return
        }
        pendingJump = (localId, offset)
        layout.setActiveDocument(localId)
    }

    private var commands: PaneCommands {
        PaneCommands(
            split: { axis in if layout.split(axis) { editorWantsKeyboard = true } },
            close: { layout.closeActive() },
            directional: { direction in
                layout.focus(direction, frames: frames)
                editorWantsKeyboard = true
            },
            focus: { step in
                layout.focus(by: step)
                editorWantsKeyboard = true
            }
        )
    }

    @ViewBuilder
    private func paneView(_ pane: PaneLayout.Pane) -> some View {
        let isActive = pane.id == layout.activePaneId
        let multiple = layout.panes.count > 1
        Group {
            if let localId = pane.documentId, model.documents.contains(where: { $0.localId == localId }),
               let registry = model.registry {
                CloudDocumentView(
                    localId: localId, registry: registry,
                    api: model.isOfflineSession ? nil : model.api,
                    imageAuth: model.auth,
                    isOffline: model.isOfflineSession,
                    panes: PaneContext(
                        documents: documents, paneId: pane.id, isActive: isActive,
                        activate: { layout.activate(pane.id) }, commands: commands,
                        state: pane,
                        update: { change in
                            var next = layout
                            next.update(pane.id, documentId: localId, change: change)
                            if next != layout { layout = next }
                        },
                        openDocument: openCitation,
                        pendingJump: isActive && pendingJump?.localId == localId ? pendingJump?.offset : nil,
                        clearJump: { pendingJump = nil },
                        pendingCaret: isActive && model.pendingCaret?.localId == localId
                            ? model.pendingCaret?.caret : nil,
                        clearCaret: { model.pendingCaret = nil },
                        wantsKeyboard: isActive && editorWantsKeyboard,
                        stillWantsKeyboard: {
                            editorWantsKeyboard && layout.activePaneId == pane.id
                                && layout.activePane?.documentId == localId && model.guests?.selected == nil
                        },
                        tookKeyboard: { editorWantsKeyboard = false }))
                    .id("\(pane.id)-\(localId)")
            } else {
                ContentUnavailableView {
                    Label("No document selected", systemImage: "doc.text")
                } description: {
                    Text(multiple
                        ? "Choose a document in the list to show it here."
                        : "Press ⌘N to start a document. ⌘K finds every command.")
                } actions: {
                    if !multiple {
                        Button("New document") { Task { await model.createDocument() } }
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { layout.activate(pane.id) }
            }
        }
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame in
            frames[pane.id] = frame
        }
        .onDisappear { frames.removeValue(forKey: pane.id) }
        // With more than one pane, the one the palette and menus act on is marked.
        .overlay {
            if multiple, isActive {
                Rectangle().strokeBorder(Color.accentColor.opacity(0.6), lineWidth: 2).allowsHitTesting(false)
            }
        }
    }
}

/// Title, then when and how long, in the sidebar's own type sizes. The sync
/// glyph appears only when something needs the writer: a synced or syncing
/// document is the normal case and would put an icon on every row.
private struct DocumentRow: View {
    let document: DocumentRecord

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Text(document.title.isEmpty ? "Untitled" : document.title)
                    .font(.system(size: 13, weight: .medium))
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let problem {
                    Image(systemName: problem.symbol)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(problem.color)
                        .accessibilityLabel(statusHelp)
                }
            }
            Text(meta)
                .font(.system(size: 11))
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .padding(.vertical, 4)
        .help(statusHelp)
    }

    private var meta: String {
        let edited = Date(timeIntervalSince1970: document.updatedAt / 1000)
            .formatted(.relative(presentation: .named, unitsStyle: .abbreviated))
        let words = document.wordCount == 1 ? "1 word" : "\(document.wordCount.formatted()) words"
        return "\(edited) · \(words)"
    }

    private var problem: (symbol: String, color: Color)? {
        switch document.syncState {
        case .synced, .pending, .syncing: nil
        case .diverged: ("arrow.triangle.branch", .orange)
        case .failed: ("exclamationmark.icloud", .red)
        }
    }

    private var statusHelp: String {
        switch document.syncState {
        case .synced: "Synced"
        case .pending: "Saved locally, waiting to sync"
        case .syncing: "Syncing"
        case .diverged: "Changed in another window or device. Open it to choose a version"
        case .failed: "Not synced yet. Your changes are safe on this Mac"
        }
    }
}

/// Turns off the sidebar table's own selection highlight so the row's
/// ``listRowBackground`` is the selection. macOS draws that highlight in the
/// system accent with white text on top, which no palette's accent carries at
/// a readable contrast; SwiftUI has no modifier for it, so this reaches the
/// table from inside a row.
private struct SystemSelectionHidden: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { Probe() }
    func updateNSView(_ view: NSView, context: Context) {}

    private final class Probe: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            var ancestor = superview
            while let view = ancestor, !(view is NSTableView) { ancestor = view.superview }
            if let table = ancestor as? NSTableView, table.selectionHighlightStyle != .none {
                table.selectionHighlightStyle = .none
            }
        }
    }
}

private struct LibraryActionSheet: View {
    let model: RectoApplicationModel
    let prompt: RectoApplicationModel.LibraryPrompt
    @State private var text = ""
    @State private var failure: String?
    @FocusState private var focused: Bool

    private var rename: Bool {
        if case .rename = prompt.action { return true }
        return false
    }

    private var buttonLabel: String {
        if model.isManagingLibrary { return rename ? "Renaming…" : "Deleting…" }
        if failure != nil { return "Try again" }
        switch prompt.action {
        case .rename: return "Rename"
        case .remove: return "Delete document"
        case .deleteAccount: return "Delete everything"
        }
    }

    private func liveDocument(_ document: DocumentRecord) -> DocumentRecord {
        model.documents.first { $0.localId == document.localId } ?? document
    }

    private var ready: Bool {
        switch prompt.action {
        case .rename: !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .remove(let document): model.isOnline && liveDocument(document).convexId != nil
        case .deleteAccount: model.isOnline && RectoAuth.Deletion.account(confirmation: text).confirmed
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            switch prompt.action {
            case .rename(let document):
                Text("Rename document").font(.headline)
                TextField("Title", text: $text).focused($focused)
                    .onAppear { text = document.title }
                    .onSubmit { if ready { submit() } }
            case .remove(let document):
                let current = liveDocument(document)
                Text("Delete “\(current.title)”?").font(.headline)
                Text("This permanently deletes the document, its edit history and versions from your account on every device. Export a copy first if you want to keep it.")
                if current.convexId == nil { Text("Waiting for this document to finish syncing…") }
            case .deleteAccount:
                Text("Delete account").font(.headline)
                Text("This permanently deletes all your documents, edit history, versions, comments, suggestions, uploaded images, writing stats, settings, saved layouts and sign-in. You cannot undo this. Export anything you want to keep first.")
                Text("Type **delete my account** to confirm.")
                TextField("Confirmation", text: $text).focused($focused)
                    .autocorrectionDisabled()
            }
            if !rename && !model.isOnline { Text("Connect to the internet to delete.") }
            if let failure { Text(failure).foregroundStyle(.red) }
            HStack {
                if model.isManagingLibrary { ProgressView().controlSize(.small) }
                Spacer()
                Button("Cancel") { model.libraryPrompt = nil }.keyboardShortcut(.cancelAction)
                Button(buttonLabel, role: rename ? nil : .destructive) { submit() }
                    .disabled(!ready)
            }
        }
        .padding(24)
        .frame(width: 440)
        .fixedSize(horizontal: false, vertical: true)
        .disabled(model.isManagingLibrary)
        .interactiveDismissDisabled(model.isManagingLibrary)
        .onAppear { focused = true }
    }

    private func submit() {
        Task { failure = await model.submit(prompt, text: text) }
    }
}
