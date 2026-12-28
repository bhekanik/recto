import RectoEditor
import SwiftUI

/// `components/review/comments-panel.tsx` as a trailing panel: the composer
/// for a new comment on the selection, then each thread with its replies.
struct CommentsPanel: View {
    let comments: CommentsModel
    let theme: RectoEditorTheme
    let jump: (NSRange) -> Void
    let close: () -> Void
    @State private var replies: [String: String] = [:]
    @State private var deletion: (comment: RemoteComment, replyCount: Int)?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Comments").font(.system(size: 12, weight: .medium)).foregroundStyle(Color(nsColor: theme.ink2))
                Spacer()
                Button(action: close) { Image(systemName: "xmark") }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color(nsColor: theme.ink3))
                    .help("Close comments")
                    .accessibilityLabel("Close comments")
            }
            .padding(.horizontal, 12)
            .frame(height: 40)
            Color(nsColor: theme.line).frame(height: 1)
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        composer
                        ForEach(comments.threads) { thread in
                            threadView(thread).id(thread.id)
                        }
                        if comments.loadFailed, comments.threads.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Recto couldn’t load the comments.")
                                    .font(.system(size: 12))
                                    .foregroundStyle(Color(nsColor: theme.ink3))
                                Button("Try again") { comments.retry() }
                                    .controlSize(.small)
                            }
                        } else if !comments.hasLoaded, comments.threads.isEmpty, comments.draft == nil {
                            Text("Loading…")
                                .font(.system(size: 12))
                                .foregroundStyle(Color(nsColor: theme.ink3))
                        } else if comments.hasLoaded, comments.threads.isEmpty, comments.draft == nil {
                            Text("No comments yet. Select text and add a comment.")
                                .font(.system(size: 12))
                                .foregroundStyle(Color(nsColor: theme.ink3))
                        }
                    }
                    .padding(12)
                }
                .onChange(of: comments.focusedId) { _, id in
                    if let id { withAnimation { proxy.scrollTo(id, anchor: .center) } }
                }
            }
        }
        .frame(width: 320)
        .background(Color(nsColor: theme.sheet))
        .overlay(alignment: .leading) { Color(nsColor: theme.line).frame(width: 1) }
        .alert("Comments", isPresented: Binding(
            get: { comments.errorMessage != nil }, set: { if !$0 { comments.errorMessage = nil } }
        )) {} message: {
            Text(comments.errorMessage ?? "")
        }
        .confirmationDialog(
            "Delete this comment?",
            isPresented: Binding(get: { deletion != nil }, set: { if !$0 { deletion = nil } }),
            titleVisibility: .visible,
            presenting: deletion
        ) { item in
            Button("Delete", role: .destructive) { Task { await comments.remove(item.comment) } }
        } message: { item in
            Text(
                item.replyCount == 0
                    ? "You can’t undo this."
                    : item.replyCount == 1
                        ? "Its reply is deleted too. You can’t undo this."
                        : "Its \(item.replyCount) replies are deleted too. You can’t undo this."
            )
        }
    }

    @ViewBuilder
    private var composer: some View {
        if let draft = comments.draft {
            VStack(alignment: .leading, spacing: 6) {
                quote(draft.anchor.quote)
                TextEditor(text: Binding(
                    get: { comments.draft?.body ?? "" }, set: { comments.draft?.body = $0 }))
                    .font(.system(size: 12))
                    .frame(minHeight: 60, maxHeight: 120)
                    .scrollContentBackground(.hidden)
                    .background(Color(nsColor: theme.canvas), in: RoundedRectangle(cornerRadius: 4))
                    .overlay(alignment: .topLeading) {
                        if (comments.draft?.body ?? "").isEmpty {
                            Text("Write a comment… (⌘Return to post)")
                                .font(.system(size: 12))
                                .foregroundStyle(Color(nsColor: theme.ink3))
                                .padding(6)
                                .allowsHitTesting(false)
                        }
                    }
                HStack {
                    Spacer()
                    Button("Cancel") { comments.draft = nil }
                        .disabled(comments.isPosting)
                    Button(comments.isPosting ? "Posting…" : "Comment") {
                        Task { await comments.post() }
                    }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(
                        comments.isPosting ||
                            (comments.draft?.body ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
                }
                .controlSize(.small)
            }
            .padding(8)
            .background(Color(nsColor: theme.raised), in: RoundedRectangle(cornerRadius: 6))
        }
    }

    private func threadView(_ thread: CommentsModel.Thread) -> some View {
        let root = thread.root
        let range = comments.located[root.id]
        return VStack(alignment: .leading, spacing: 6) {
            if range != nil {
                Button { if let range { comments.focusedId = root.id; jump(range) } } label: { quote(root.anchor.quote) }
                    .buttonStyle(.plain)
                    .help("Jump to highlighted text")
            } else {
                HStack(spacing: 4) {
                    quote(root.anchor.quote)
                    Text("No longer in the text").font(.system(size: 10)).foregroundStyle(Color(nsColor: theme.ink3))
                }
            }
            commentBody(root, isRoot: true, replyCount: thread.replies.count)
            ForEach(thread.replies) { reply in
                commentBody(reply, isRoot: false, replyCount: 0).padding(.leading, 12)
            }
            let isReplying = comments.replyingIds.contains(root.id)
            HStack(spacing: 6) {
                TextField("Reply…", text: Binding(get: { replies[root.id] ?? "" }, set: { replies[root.id] = $0 }))
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 12))
                    .disabled(isReplying)
                    .onSubmit { sendReply(root) }
                Button(isReplying ? "Posting…" : "Reply") { sendReply(root) }
                    .controlSize(.small)
                    .disabled(
                        isReplying ||
                            (replies[root.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
            }
        }
        .padding(8)
        .background(
            Color(nsColor: root.id == comments.focusedId ? theme.accent.withAlphaComponent(0.12) : theme.raised),
            in: RoundedRectangle(cornerRadius: 6))
    }

    private func sendReply(_ root: RemoteComment) {
        guard !comments.replyingIds.contains(root.id), let text = replies[root.id],
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        Task { if await comments.reply(to: root, body: text) { replies[root.id] = "" } }
    }

    private func commentBody(_ comment: RemoteComment, isRoot: Bool, replyCount: Int) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(comment.authorName).font(.system(size: 11, weight: .medium)).foregroundStyle(Color(nsColor: theme.ink2))
                Text(HistoryPanel.time(comment.createdAt)).font(.system(size: 10)).foregroundStyle(Color(nsColor: theme.ink3))
                if isRoot, comment.resolved {
                    Text("Resolved").font(.system(size: 10)).foregroundStyle(Color(nsColor: theme.ink3))
                }
                Spacer()
                if isRoot, comments.canManage(comment) {
                    Button { Task { await comments.setResolved(comment, !comment.resolved) } } label: {
                        Image(systemName: comment.resolved ? "arrow.uturn.backward" : "checkmark")
                    }
                    .buttonStyle(.plain)
                    .help(comment.resolved ? "Reopen" : "Resolve")
                    .accessibilityLabel(comment.resolved ? "Reopen" : "Resolve")
                }
                if comments.canManage(comment) {
                    Button { deletion = (comment, replyCount) } label: { Image(systemName: "trash") }
                        .buttonStyle(.plain)
                        .help("Delete")
                        .accessibilityLabel("Delete comment")
                }
            }
            .foregroundStyle(Color(nsColor: theme.ink3))
            Text(comment.body).font(.system(size: 12)).foregroundStyle(Color(nsColor: theme.ink)).textSelection(.enabled)
        }
    }

    private func quote(_ text: String) -> some View {
        Text("“\(text)”")
            .font(.system(size: 11))
            .italic()
            .lineLimit(2)
            .foregroundStyle(Color(nsColor: theme.ink3))
    }
}
