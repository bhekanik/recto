import RectoEditor
import RectoHistory
import SwiftUI

/// `components/review/review-surface.tsx`: the open suggestion branches, and
/// for the one picked its diff, accepted whole or change by change.
struct ReviewSurface: View {
    let review: ReviewSurfaceModel
    let settings: StudioSettings
    let theme: RectoEditorTheme
    let dismiss: () -> Void
    @State private var confirmingReject = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Review suggestions").font(.headline)
                Spacer()
                Button("Done", action: dismiss).keyboardShortcut(.cancelAction)
            }
            if review.loadFailed {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Recto couldn’t load the suggestions.")
                        .font(.callout).foregroundStyle(.secondary)
                    Button("Try again") { review.retry() }
                        .controlSize(.small)
                }
            } else if !review.hasLoaded {
                Text("Loading…").font(.callout).foregroundStyle(.secondary)
            } else if review.branches.isEmpty {
                Text("No open suggestions. Changes from reviewers and from “Review the whole draft” appear here.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            ForEach(review.branches) { branch in
                Button {
                    review.select(branch)
                } label: {
                    HStack {
                        Text(branch.reviewerName)
                        Spacer()
                        Text("^[\(Int(branch.nodeCount)) edit](inflect: true)").foregroundStyle(.secondary)
                        Text(HistoryPanel.time(branch.updatedAt)).foregroundStyle(.secondary)
                    }
                    .padding(8)
                    .background(review.selectedId == branch.id ? Color.accentColor.opacity(0.15) : .clear, in: RoundedRectangle(cornerRadius: 6))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if let preview = review.preview {
                diffArea(preview)
            } else if review.selectedId != nil {
                Text("Loading the changes…").font(.callout).foregroundStyle(.secondary)
            }
        }
        .padding(20)
        .frame(width: 620)
        .frame(minHeight: 260, alignment: .top)
        .onChange(of: settings.diffGranularity, initial: true) { review.granularity = $1 }
        .alert("Review", isPresented: Binding(
            get: { review.errorMessage != nil }, set: { if !$0 { review.errorMessage = nil } }
        )) {} message: {
            Text(review.errorMessage ?? "")
        }
        .confirmationDialog("Reject these suggestions?", isPresented: $confirmingReject, titleVisibility: .visible) {
            Button("Reject suggestions", role: .destructive) { Task { await review.reject() } }
        } message: {
            Text("Your document stays as it is. You can’t bring rejected suggestions back.")
        }
    }

    private func diffArea(_ preview: ReviewPreview) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider()
            if preview.diff.mergeable {
                HStack {
                    DiffRunsToggle(
                        settings: settings,
                        theme: theme,
                        wordsUnavailable: preview.wordsUnavailable,
                        showsLayout: !review.perHunk
                    )
                    Spacer()
                    if preview.hunks.count > 1 || preview.needsChoices || review.perHunk {
                        Toggle(review.perHunk ? "Reviewing each change" : "Review each change", isOn: Binding(
                            get: { review.perHunk }, set: { review.perHunk = $0 }))
                            .toggleStyle(.button)
                            .controlSize(.small)
                    }
                }
            }
            ForEach(review.notices, id: \.self) { notice in
                Label(notice, systemImage: "exclamationmark.triangle")
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if preview.diff.mergeable {
                ScrollView {
                    if review.perHunk {
                        changes(preview)
                    } else {
                        DiffRunsView(runs: preview.runs, layout: settings.diffLayout, theme: theme)
                    }
                }
                .frame(maxHeight: 360)
            }
            HStack {
                if review.perHunk && review.accepted.isEmpty && !preview.hunks.isEmpty {
                    Text("Select at least one change, or choose Reject.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("Reject…", role: .destructive) { confirmingReject = true }
                    .disabled(review.isPending)
                Button(acceptTitle(preview.hunks.count)) { Task { await review.accept() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!review.canAccept)
            }
        }
    }

    private func changes(_ preview: ReviewPreview) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if preview.hunks.isEmpty {
                Text("No changes are left. Your draft already has them.").foregroundStyle(.secondary)
            }
            ForEach(preview.hunks, id: \.index) { hunk in
                Toggle(isOn: Binding(get: { review.accepted.contains(hunk.index) }, set: { _ in review.toggle(hunk.index) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(DiffRunsView.attributed(preview.row(for: hunk), theme: theme))
                            .font(.system(size: 12))
                        if preview.diff.hasConflicts, preview.conflicts.contains(hunk.index) {
                            Text("Replaces text you also edited").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                .toggleStyle(.checkbox)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func acceptTitle(_ total: Int) -> String {
        guard review.perHunk, review.accepted.count < total else { return "Accept all" }
        return "Accept \(review.accepted.count) of \(total)"
    }
}
