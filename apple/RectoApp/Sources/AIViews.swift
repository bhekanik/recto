import RectoEditor
import SwiftUI

/// The sheet the window's AI controller asks for.
struct AISheetView: View {
    let ai: AIController
    let settings: StudioSettings

    var body: some View {
        switch ai.sheet {
        case .consent: ConsentSheet(ai: ai)
        case .key: KeySheet(ai: ai)
        case .recovery(let prior): RecoverySheet(ai: ai, prior: prior)
        case .transform: TransformSheet(ai: ai, settings: settings)
        case nil: EmptyView()
        }
    }
}

/// `ai-consent-dialog.tsx`, word for word.
private struct ConsentSheet: View {
    let ai: AIController
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Turn on Assist?").font(.headline)
            Text("Assist uses AI models to rewrite, review and find related passages. Recto sends the text you select, or your draft, to OpenRouter and the company that runs the model. The full text sent and the full reply also go to LangSmith, where Recto traces problems and tests quality. Assist uses your own OpenRouter key if you saved one. Otherwise it uses Recto’s key, if your account has access to it. You can turn Assist off later.")
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button("Decline", action: ai.declineConsent).keyboardShortcut(.cancelAction).disabled(busy)
                Button(busy ? "Turning on…" : "Accept and turn on") {
                    busy = true
                    Task { await ai.acceptConsent(); busy = false }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(busy)
            }
        }
        .padding(20)
        .frame(width: 440)
    }
}

/// Bring your own key: the writer's OpenRouter key, stored encrypted on the server.
private struct KeySheet: View {
    let ai: AIController
    @State private var key = ""
    @State private var confirmsRemoval = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("OpenRouter key").font(.headline)
            if let suffix = ai.keyLast4 {
                HStack {
                    Text("Saved key ending in \(suffix)")
                    Spacer()
                    Button("Remove…", role: .destructive) { confirmsRemoval = true }
                }
            }
            Text("If you save a key, Assist uses your OpenRouter account. Recto encrypts the key on its server and uses it only for your requests.")
                .fixedSize(horizontal: false, vertical: true)
            if ai.keyLoaded {
                SecureField("sk-or-…", text: $key).textFieldStyle(.roundedBorder)
            } else if ai.keyBusy {
                ProgressView("Checking saved key…")
            } else {
                Button("Check saved key") { Task { await ai.loadKey(retry: true) } }
            }
            if let notice = ai.keyNotice {
                Text(notice).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Link("Get a key", destination: URL(string: "https://openrouter.ai/keys")!)
                Spacer()
                Button("Cancel") { ai.sheet = nil }.keyboardShortcut(.cancelAction)
                Button(ai.keyLast4 == nil ? "Save" : "Replace") { Task { await ai.saveKey(key) } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(!ai.keyLoaded || key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .task { await ai.loadKey() }
        .disabled(ai.keyBusy)
        .interactiveDismissDisabled(ai.keyBusy)
        .confirmationDialog("Remove the saved OpenRouter key?", isPresented: $confirmsRemoval, titleVisibility: .visible) {
            Button("Remove key", role: .destructive) { Task { await ai.removeKey() } }
        }
        .padding(20)
        .frame(width: 440)
    }
}

/// `ai-transform-popover.tsx`: a preset or your own instruction, then the
/// result, with the web's checks beside Keep and Reject in pending mode.
private struct TransformSheet: View {
    let ai: AIController
    let settings: StudioSettings
    @State private var instruction = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch ai.transformState {
            case .picking:
                Text("Rewrite selection").font(.headline)
                ForEach(TransformPreset.all) { preset in
                    Button {
                        Task { await ai.runTransform(instruction: preset.prompt, presetId: preset.id) }
                    } label: {
                        Text(preset.label).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
                TextField("Or describe the change…", text: $instruction)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit(runFreeText)
                HStack {
                    Text("\(ai.selection?.text.count ?? 0) characters selected · reversible — undo to reject")
                        .font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    Button("Cancel") { ai.sheet = nil }.keyboardShortcut(.cancelAction)
                    Button("Run", action: runFreeText).disabled(instruction.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            case .running:
                ProgressView("Rewriting…")
                    .frame(maxWidth: .infinity)
                HStack {
                    Spacer()
                    Button("Cancel") { ai.sheet = nil }.keyboardShortcut(.cancelAction)
                }
            case .unchanged:
                Text("Nothing changed").font(.headline)
                Text("The rewrite is the same as the text you selected.")
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Spacer()
                    Button("Close", action: ai.keep).keyboardShortcut(.defaultAction)
                }
            case .done(let output, let warnings, let awaitingDecision):
                Text("Suggested rewrite").font(.headline)
                ScrollView {
                    Text(output).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 280)
                if !warnings.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(warnings, id: \.self) { Text($0) }
                    }
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Checks on this suggestion")
                }
                HStack {
                    Spacer()
                    if awaitingDecision {
                        Button("Reject (undo)") { Task { await ai.reject() } }.keyboardShortcut(.cancelAction)
                        Button("Keep", action: ai.keep).keyboardShortcut(.defaultAction)
                    } else {
                        Button("Close", action: ai.keep).keyboardShortcut(.defaultAction)
                    }
                }
            }
        }
        .padding(20)
        .frame(width: 460)
    }

    private func runFreeText() {
        let text = instruction.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        Task { await ai.runTransform(instruction: text, presetId: nil) }
    }
}

/// `related-passages-panel.tsx` as a trailing panel.
struct RelatedPanel: View {
    let ai: AIController
    let theme: RectoEditorTheme
    let open: (AIClient.Passage) -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("Related passages").font(.system(size: 12, weight: .medium)).foregroundStyle(Color(nsColor: theme.ink2))
                Spacer()
                Button { ai.showsRelated = false } label: { Image(systemName: "xmark") }
                    .buttonStyle(.plain)
                    .foregroundStyle(Color(nsColor: theme.ink3))
                    .help("Close related passages")
                    .accessibilityLabel("Close related passages")
            }
            .padding(.horizontal, 12)
            .frame(height: 40)
            Color(nsColor: theme.line).frame(height: 1)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let passages = ai.passages {
                        if passages.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("No related passages found. Refresh related passages on your other drafts first.")
                                    .font(.system(size: 12)).foregroundStyle(Color(nsColor: theme.ink3))
                                Button("Refresh related passages", action: ai.reindex)
                                    .controlSize(.small)
                                    .disabled(ai.isBusy)
                            }
                        }
                        ForEach(passages) { passage in
                            Button { open(passage) } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack {
                                        Text(passage.title).font(.system(size: 12, weight: .medium)).lineLimit(1)
                                        Spacer()
                                        Text("\(Int((passage.score * 100).rounded()))%").font(.system(size: 10))
                                            .foregroundStyle(Color(nsColor: theme.ink3))
                                    }
                                    Text(passage.text.trimmingCharacters(in: .whitespacesAndNewlines))
                                        .font(.system(size: 12)).lineLimit(3)
                                        .foregroundStyle(Color(nsColor: theme.ink2))
                                }
                                .padding(8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color(nsColor: theme.raised), in: RoundedRectangle(cornerRadius: 6))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    } else {
                        ProgressView("Searching your past drafts…").frame(maxWidth: .infinity)
                    }
                }
                .padding(12)
            }
            Color(nsColor: theme.line).frame(height: 1)
            Text("Semantic matches from your own drafts · click to open")
                .font(.system(size: 10)).foregroundStyle(Color(nsColor: theme.ink3)).padding(8)
        }
        .frame(width: 320)
        .background(Color(nsColor: theme.sheet))
        .overlay(alignment: .leading) { Color(nsColor: theme.line).frame(width: 1) }
    }
}

struct AssistPanel: View {
    let ai: AIController
    let settings: StudioSettings
    let suggest: () -> Void

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text("Assist").font(.headline)
                    Spacer()
                    Button("Close", systemImage: "xmark", action: ai.toggleAssist).labelStyle(.iconOnly)
                }
                if settings.aiEnabled {
                    if ai.isBusy || ai.labState != .idle || ai.checkingRecovery {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.small)
                            Text(ai.checkingRecovery ? "Checking for an interrupted request…" : "Assist is working…")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(AIController.ReviewPass.allCases, id: \.self) { pass in
                            Button(pass.label) { ai.review(pass) }
                        }
                        Button("Review the whole draft", action: ai.critique)
                        Text("Shorten the draft").font(.headline)
                        HStack {
                            ForEach(AIController.trimPresets, id: \.target) { preset in
                                Button("\(preset.target)%") { ai.trim(target: preset.target) }
                                    .help(preset.label)
                                    .accessibilityLabel("\(preset.target)%, \(preset.label.lowercased())")
                            }
                        }
                        Divider()
                        Button("Rewrite selection…", action: ai.beginTransform)
                        Button("Suggest wordings", action: suggest)
                        Button("Find related passages", action: ai.findRelated)
                        Button("Refresh related passages", action: ai.reindex)
                        Divider()
                        Text("Interrupted requests").font(.headline)
                        Button("Check for a rewrite") { Task { await ai.checkRecovery(.transform) } }
                        Button("Check for a review") { Task { await ai.checkRecovery(.review) } }
                    }
                    .disabled(ai.isBusy || ai.labState != .idle || ai.checkingRecovery)
                    Toggle("Ask before a rewrite is kept", isOn: Binding(
                        get: { settings.aiTransformMode == .pending },
                        set: { settings.aiTransformMode = $0 ? .pending : .replace }))
                } else {
                    Text("Assist can review your draft, suggest cuts and find related passages.")
                }
                Divider()
                Button("Manage OpenRouter key…") { ai.manageKey() }
                Button(settings.aiEnabled ? "Turn off Assist" : "Turn on Assist", action: ai.toggle)
            }
            .padding(16)
        }
        .frame(width: 290)
    }
}

private struct RecoverySheet: View {
    let ai: AIController
    let prior: AIClient.Recovery

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(prior.kind == .transform ? "Earlier rewrite" : "Earlier draft review").font(.headline)
            if prior.status != "succeeded" {
                Text("The request may still finish. Check again before starting another one.")
            } else if prior.kind == .transform, let output = prior.output {
                Text("The original selection is unavailable. Copy any text you want to keep before you dismiss this rewrite.")
                ScrollView { Text(verbatim: output).textSelection(.enabled) }.frame(maxHeight: 260)
                Button("Copy rewrite") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(output, forType: .string)
                }
            } else if let summary = prior.summary {
                Text("Recto placed \(Int(summary.commentsPlaced)) comments and \(Int(summary.editsPlaced)) suggested edits.")
            } else {
                Text("Recto couldn’t read the result.")
            }
            if let notice = ai.recoveryNotice { Text(notice).foregroundStyle(.red) }
            HStack {
                Spacer()
                Button("Later") { ai.sheet = nil }.keyboardShortcut(.cancelAction)
                if prior.status == "succeeded" {
                    Button(prior.summary == nil ? "Dismiss result" : "Show review summary") {
                        Task { await ai.finishRecovery(prior) }
                    }
                } else {
                    Button("Check again") { Task { await ai.checkRecovery(prior.kind) } }
                }
            }
        }
        .disabled(ai.checkingRecovery)
        .interactiveDismissDisabled(ai.checkingRecovery)
        .padding(20)
        .frame(width: 460)
    }
}
