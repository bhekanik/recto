import RectoEditor
import SwiftUI

struct GuestReviewView: View {
    let review: GuestReview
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
            let settings = StudioSettings.shared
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
                    RectoEditorView(
                        storage: storage, styler: settings.styler(presentation: role == .suggester ? .rich : .preview),
                        onAttach: { view in
                            seam = view
                            decorations.attach(to: view)
                            applyCaret(storage)
                        },
                        onTextChange: { _ in review.changed() }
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
                    .onChange(of: review.caret) { applyCaret(storage) }
                    .background {
                        CommentHighlightTracker(storage: storage, comments: review.comments, decorations: decorations)
                    }
                    if showComments {
                        CommentsPanel(comments: review.comments, theme: settings.theme, jump: jump, close: {
                            showComments = false
                        })
                        .disabled(review.conflictingDraft != nil)
                    .id(storage.documentId)
                    }
                }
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
