import SwiftUI

/// Settings › General: which app opens Markdown files, and the AI switch.
struct GeneralSettingsTab: View {
    @Bindable var settings: StudioSettings
    @State private var markdownHandler: MarkdownHandlerSettings

    init(settings: StudioSettings, workspace: any MarkdownHandlerWorkspace = LaunchServicesWorkspace()) {
        self.settings = settings
        _markdownHandler = State(initialValue: MarkdownHandlerSettings(workspace: workspace))
    }

    var body: some View {
        Form {
            UpdateSettings()

            Section {
                LabeledContent {
                    HStack(spacing: 10) {
                        if markdownHandler.isRectoDefault {
                            Label("Recto", systemImage: "checkmark.circle.fill")
                                .foregroundStyle(.green)
                                .accessibilityRepresentation { Text("Recto is the default") }
                        } else {
                            Text(markdownHandler.defaultApplicationName ?? "No app")
                                .foregroundStyle(.secondary)
                            Button("Use Recto") {
                                Task { await markdownHandler.makeRectoDefault() }
                            }
                            .disabled(markdownHandler.isUpdating)
                        }
                    }
                } label: {
                    SettingLabel(
                        title: "Opens Markdown files",
                        caption: "The app that opens a .md file from Finder.",
                        symbol: "doc.text", tint: .blue)
                }
                if let errorMessage = markdownHandler.errorMessage {
                    Text(errorMessage)
                        .font(.callout)
                        .foregroundStyle(.red)
                }
            } header: {
                Text("Markdown files")
            }

            Section {
                // Turning AI on asks for consent against a synced document, so
                // it starts from a document; here it can only be turned off.
                if settings.aiEnabled {
                    Toggle(isOn: $settings.aiEnabled) {
                        SettingLabel(
                            title: "Assist",
                            caption: "Rewrite a selection, review a draft and find related passages.",
                            symbol: "text.badge.checkmark", tint: .purple)
                    }
                    Toggle(isOn: reviewAIChanges) {
                        SettingLabel(
                            title: "Ask before a rewrite is kept",
                            caption: "Show each rewrite with Keep and Reject instead of applying it.",
                            symbol: "checkmark.rectangle.stack", tint: .purple)
                    }
                } else {
                    LabeledContent {
                        Text("Off").foregroundStyle(.secondary)
                    } label: {
                        SettingLabel(
                            title: "Assist",
                            caption: "Turn Assist on from any synced document: open Assist in the toolbar, or press ⌘K and choose “Turn on Assist”. Recto asks for consent first.",
                            symbol: "text.badge.checkmark", tint: .purple)
                    }
                }
            } header: {
                Text("Assist")
            }
        }
        .settingsForm()
    }

    private var reviewAIChanges: Binding<Bool> {
        Binding(
            get: { settings.aiTransformMode == .pending },
            set: { settings.aiTransformMode = $0 ? .pending : .replace })
    }
}
