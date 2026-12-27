import AppKit
import RectoEditor
import SwiftUI

/// Under the draft while the Lab works or shows a proposal: how much the cuts
/// would take, and the choices the walkthrough video shows (make the cuts,
/// walk through them, or set the proposal aside).
struct LabBar: View {
    let ai: AIController
    let theme: RectoEditorTheme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            switch (ai.labState, ai.lab) {
            case let (.reading(target), _):
                ProgressView().controlSize(.small)
                Text("\(AIController.trimLabel(target)) · Reading the draft…")
            case let (.reviewing(pass), _):
                ProgressView().controlSize(.small)
                Text("\(pass.label) · Reading the draft…")
            case let (.idle, lab?):
                if let index = lab.walking {
                    walkthrough(lab, index)
                } else {
                    summary(lab)
                }
            case (.idle, nil):
                if let review = ai.labReview, let summary = review.summary {
                    MetaphorWalk(ai: ai, review: review, summary: summary)
                        .id(review.walk?.at)
                }
            }
            Spacer(minLength: 0)
        }
        .font(.system(size: 12))
        .foregroundStyle(Color(nsColor: theme.ink2))
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(Color(nsColor: theme.raised))
        .overlay(alignment: .top) { Color(nsColor: theme.line).frame(height: 1) }
    }

    private func summary(_ lab: AIController.LabProposal) -> some View {
        let before = lab.wordsBefore, after = lab.wordsAfter
        let percent = before == 0 ? 0 : Int((Double(before - after) / Double(before) * 100).rounded())
        return HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("\(AIController.trimLabel(lab.target)) · \(before) → \(after) words · −\(percent)%")
                    .foregroundStyle(Color(nsColor: theme.ink))
                Text(lab.dropped > 0
                     ? "Faded words would go. Click one to keep it. \(lab.dropped) suggestion\(lab.dropped == 1 ? "" : "s") could not be placed exactly and were left out."
                     : "Faded words would go. Click one to keep it.")
                    .foregroundStyle(Color(nsColor: theme.ink3))
            }
            Button("Make the cuts") { Task { await ai.makeCuts() } }
                .disabled(lab.cutRanges.isEmpty)
            Button("Walk through", action: ai.walkThrough)
            Button("Done", action: ai.dismissLab).keyboardShortcut(.cancelAction)
        }
    }

    private func walkthrough(_ lab: AIController.LabProposal, _ index: Int) -> some View {
        let cut = lab.cuts[index]
        let kept = lab.kept.contains(index)
        return HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Cut \(index + 1) of \(lab.cuts.count)\(kept ? " · kept" : "")")
                    .foregroundStyle(Color(nsColor: theme.ink))
                Text(cut.reason.isEmpty ? "No reason given." : cut.reason)
                    .foregroundStyle(Color(nsColor: theme.ink3))
            }
            Button("Keep the words") { ai.decideWalkingCut(keep: true) }
            Button("Cut them") { ai.decideWalkingCut(keep: false) }
            Button("Done", action: ai.dismissLab).keyboardShortcut(.cancelAction)
        }
    }
}

private struct MetaphorWalk: View {
    let ai: AIController
    let review: AIController.LabReview
    let summary: AIController.LabReview.Summary
    @State private var showsView = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let group = review.walk?.at, let answer = review.findings.first(where: { ($0.group ?? 0) == group }) {
                let choice = review.walk?.decided[group]
                let status = choice == "keep" ? " · kept" : choice == "rework" ? " · flagged" : ""
                let words = summary.phrases.map { "“\($0)”" }.joined(separator: " ")
                Text("\(summary.index + 1) of \(summary.count) · \(words)\(status)")
                    .fontWeight(.medium)
                if !answer.reason.isEmpty { Text("Taken literally: \(answer.reason)") }
                if showsView {
                    if let feeling = answer.feeling { Text("Feeling: \(feeling)") }
                    if let real = answer.real { Text("Could it happen? \(real)") }
                    Text("Assist’s view: \(viewOf(answer))")
                }
                Text("Does this picture do the job here?")
                HStack {
                    action("Keep it", .keep)
                    action("Flag to rework", .rework)
                    if summary.index > 0 { action("Back", .back) }
                }
                HStack {
                    if !showsView { Button("Show Assist’s view") { showsView = true } }
                    done
                }
            } else {
                if summary.left > 0 {
                    Text("Metaphors · \(summary.left) to look at")
                } else {
                    Text(summary.count == 0 ? "Metaphors · none to stop at" : "Metaphors · all \(summary.count) looked at")
                }
                if summary.kept + summary.flagged > 0 {
                    Text("\(summary.kept) kept · \(summary.flagged) flagged")
                    if summary.flagged > 0 { Text("Your flags are in Notes.") }
                }
                if summary.worn > 0 { Text("Faint marks without a stop · \(summary.worn)") }
                if review.dropped > 0 { Text("Phrases Recto could not place · \(review.dropped)") }
                Text("Assist can miss some metaphors.")
                HStack {
                    if summary.count > 0 { action(summary.left > 0 ? "Walk through" : "Walk through again", .start) }
                    done
                }
            }
        }
        .textSelection(.enabled)
        .controlSize(.small)
    }

    private var done: some View {
        Button("Done", action: ai.dismissReview).keyboardShortcut(.cancelAction)
    }

    private func action(_ title: String, _ action: AIController.LabReview.Action) -> some View {
        Button(title) { Task { await ai.moveMetaphor(action, seen: review) } }
            .disabled(ai.deciding)
    }

    private func viewOf(_ answer: AIClient.LabFinding) -> String {
        if let doubt = answer.doubt { return doubt }
        if answer.real?.range(of: #"(?i)^no\b"#, options: .regularExpression) != nil {
            return "It found no fault, but the picture could not happen. Look closely."
        }
        return "It sees no problem here."
    }
}
