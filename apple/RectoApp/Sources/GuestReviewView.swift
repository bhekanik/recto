import AppKit
import RectoEditor
import SwiftUI

struct GuestReviewView: View {
    let review: GuestReview
    var settings: StudioSettings = .shared
    @State private var seam: RectoTextView?
    @State private var decorations = RectoDecorationController()
    @State private var copyFailed = false
    @State private var showComments = false

    var body: some View {
        if let message = review.unavailable {
            ContentUnavailableView {
                Label("Document unavailable", systemImage: "doc.badge.ellipsis")
            } description: {
                Text(message)
            } actions: {
                Button("Try again") { review.open() }
            }
        } else if let storage = review.storage, let role = review.role {
            VStack(spacing: 0) {
                HStack {
                    Text(review.title).font(.headline).lineLimit(1)
                    Text(role.access).foregroundStyle(.secondary)
                    Spacer()
                    if role == .suggester {
                        Button(review.sending ? "Sending…" : review.hasChanges ? "Send suggestions" : "Up to date") {
                            Task { await review.submit() }
                        }
                        .disabled(review.sending || !review.hasChanges)
                    }
                    Button("Add comment", systemImage: "text.bubble") {
                        guard let seam else { return }
                        showComments = true
                        review.comments.startDraft(markdown: storage.markdown, selection: seam.selectedRange)
                    }
                    .labelStyle(.iconOnly)
                    .help("Add a comment on the selection")
                    Button("Comments") { showComments.toggle() }
                }
                .padding(12)
                if let draft = review.conflictingDraft {
                    HStack {
                        Text(copyFailed ? "Couldn’t copy. Try again." : "The document changed while you had unsent suggestions.")
                        Button("Copy unsent draft and continue") {
                            NSPasteboard.general.clearContents()
                            copyFailed = !NSPasteboard.general.setString(draft, forType: .string)
                            if !copyFailed { review.finishRecovery() }
                        }
                    }
                }
                if let error = review.backupError {
                    Text(error).foregroundStyle(.red)
                }
                if let error = review.saveError {
                    Text(error).foregroundStyle(.red).padding(.bottom, 8)
                }
                Divider()
                HStack(spacing: 0) {
                    if role == .suggester {
                        GuestSuggesterEditor(
                            review: review,
                            storage: storage,
                            settings: settings,
                            onOpenComment: { id in
                                showComments = true
                                review.comments.focusedId = id
                            },
                            onAttach: { view in
                                seam = view
                                applyCaret(storage)
                            }
                        )
                        .id(storage.documentId)
                    } else {
                        RectoEditorView(
                            storage: storage,
                            styler: settings.styler(presentation: .preview),
                            onAttach: { view in
                                seam = view
                                decorations.attach(to: view)
                                applyCaret(storage)
                            }
                        )
                        .disabled(review.conflictingDraft != nil)
                        .id(storage.documentId)
                        .onAppear {
                            decorations.onOpenComment = { id in
                                showComments = true
                                review.comments.focusedId = id
                            }
                        }
                        .onDisappear { decorations.onOpenComment = nil }
                        .background {
                            CommentHighlightTracker(storage: storage, comments: review.comments, decorations: decorations)
                        }
                    }
                    if showComments {
                        CommentsPanel(comments: review.comments, theme: settings.theme, jump: jump, close: {
                            showComments = false
                        })
                        .disabled(review.conflictingDraft != nil)
                        .id(storage.documentId)
                    }
                }
                .onChange(of: review.caret) { applyCaret(storage) }
            }
        } else {
            ProgressView("Opening shared document…")
        }
    }

    private func applyCaret(_ storage: RectoTextStorage) {
        guard seam != nil, let caret = review.caret else { return }
        review.caret = nil
        jump(NSRange(location: caret.location(in: storage.markdown), length: 0))
    }

    private func jump(_ range: NSRange) {
        seam?.selectedRange = range
        _ = seam?.scroll(range: range, position: .center)
        _ = seam?.focus()
    }
}

private struct GuestSuggesterEditor: View {
    let review: GuestReview
    let storage: RectoTextStorage
    let settings: StudioSettings
    let onOpenComment: (String) -> Void
    let onAttach: (RectoTextView?) -> Void
    @StateObject private var history: DocumentUndoHistory
    @State private var chrome: EditorHostController

    init(
        review: GuestReview,
        storage: RectoTextStorage,
        settings: StudioSettings,
        onOpenComment: @escaping (String) -> Void,
        onAttach: @escaping (RectoTextView?) -> Void
    ) {
        self.review = review
        self.storage = storage
        self.settings = settings
        self.onOpenComment = onOpenComment
        self.onAttach = onAttach
        _history = StateObject(wrappedValue: DocumentUndoHistory(storage: storage) { _ in review.changed() })
        _chrome = State(initialValue: EditorHostController(settings: settings))
    }

    private var presentation: Presentation {
        review.conflictingDraft == nil ? .rich : .preview
    }

    var body: some View {
        let styler = settings.styler(presentation: presentation)
        VStack(spacing: 0) {
            if settings.showToolbar {
                TopFormatToolbar(
                    theme: styler.theme,
                    presentation: presentation,
                    actions: chrome.formatToolbarActions
                )
            }
            RectoEditorView(
                storage: storage,
                styler: styler,
                onAttach: { view in
                    if view != nil { wire() }
                    chrome.attach(view)
                    onAttach(view)
                },
                onEdit: history.accept,
                writingController: chrome.writingController
            )
            .disabled(review.conflictingDraft != nil)
            .background(WritingControlsHost(controller: chrome.writingController))
            .background {
                CommentHighlightTracker(storage: storage, comments: review.comments, decorations: chrome.decorations)
            }
        }
        .onAppear { wire() }
        .onDisappear {
            review.flushBackup()
            chrome.decorations.onOpenComment = nil
            chrome.attach(nil)
            history.detach()
        }
        .onChange(of: review.title) { _, title in
            chrome.documentTitle = title
        }
        .onChange(of: presentation) { _, _ in
            chrome.applySettings()
        }
        .onChange(of: settings.focusDim) { chrome.applySettings() }
        .onChange(of: settings.focusDimScope) { chrome.applySettings() }
        .onChange(of: settings.theme) { chrome.applySettings() }
        .onChange(of: settings.typewriter) { chrome.applySettings() }
        .onChange(of: settings.focusBlur) { chrome.applySettings() }
    }

    private func wire() {
        history.attach(authoritativeMarkdown: storage.markdown)
        chrome.undo = { [history, review] in
            guard review.conflictingDraft == nil else { return }
            history.undoManager.undo()
        }
        chrome.redo = { [history, review] in
            guard review.conflictingDraft == nil else { return }
            history.undoManager.redo()
        }
        chrome.currentPresentation = { [review] in
            review.conflictingDraft == nil ? .rich : .preview
        }
        chrome.decorations.onOpenComment = onOpenComment
        chrome.documentTitle = review.title
        chrome.hooksChanged()
    }
}
