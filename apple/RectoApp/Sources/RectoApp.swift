import AppKit
import RectoEditor
import SwiftUI

@main
enum RectoMain {
    /// Under XCTest the app is only a host. Its library window would open the
    /// writer's real mirror and start sign-in and sync, and its document group
    /// would open windows over the screen while the tests run.
    static func main() {
        if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil {
            RectoTestHost.main()
        } else {
            RectoApp.main()
        }
    }
}

/// The app's menus without its windows: tests read the real menu bar.
struct RectoTestHost: App {
    private let settings = StudioSettings.shared
    @State private var model = RectoApplicationModel()
    private let palette = CommandPaletteController(settings: .shared)

    @NSApplicationDelegateAdaptor private var launch: RectoTestHostLaunch

    var body: some Scene {
        Settings { EmptyView() }
            .commands { StudioCommands(settings: settings, palette: palette, model: model, editors: .shared) }
    }
}

/// The app arms appearance following when its first window appears; the host
/// has none, so it arms once the application object exists.
final class RectoTestHostLaunch: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        MainActor.assumeIsolated { StudioSettings.shared.followApplicationAppearance() }
    }
}

struct RectoApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @State private var model = RectoApplicationModel()
    private let settings = StudioSettings.shared
    private let palette = CommandPaletteController(settings: .shared)

    init() {
        #if !DEBUG
        AppUpdates.shared.start()
        #endif
    }

    var body: some Scene {
        Window("Recto", id: "cloud-library") {
            StudioAppearance(settings: settings) {
                CloudLibraryScene(model: model)
                    .background(LibraryWindowAnchor(editors: .shared))
                    .onChange(of: scenePhase) { _, phase in
                        Task {
                            if phase == .active {
                                await model.enterForeground()
                            } else {
                                await model.leaveActive()
                            }
                        }
                    }
            }
        }
        .defaultSize(width: 1_100, height: 760)
        .windowResizability(.contentMinSize)
        .commands { StudioCommands(settings: settings, palette: palette, model: model, editors: .shared) }

        DocumentGroup(newDocument: RectoDocument()) { configuration in
            StudioAppearance(settings: settings) {
                EditorHostView(
                    document: configuration.$document,
                    isEditable: configuration.isEditable,
                    settings: settings
                )
            }
        }
        .defaultSize(width: 1_000, height: 720)
        .windowResizability(.contentMinSize)

        Settings {
            StudioAppearance(settings: settings) {
                RectoSettingsView(settings: settings)
            }
        }
    }
}

/// Library window: receives `recto://document/<id>` and carries the web origin
/// into the status bar's globe button.
private struct CloudLibraryScene: View {
    let model: RectoApplicationModel
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        RectoCloudRootView(model: model)
            .environment(\.rectoWebOrigin, model.webURL)
            .onOpenURL { url in
                Task {
                    if await model.openDocument(from: url) {
                        openWindow(id: "cloud-library")
                    }
                }
            }
    }
}

/// Puts a window on the writer's chosen appearance so its chrome matches the
/// editor's palette. A view rather than a modifier in `App.body`, so the
/// settings read is observed.
private struct StudioAppearance<Content: View>: View {
    let settings: StudioSettings
    @ViewBuilder let content: () -> Content

    var body: some View {
        content()
            .preferredColorScheme(settings.preferredColorScheme)
            .onAppear(perform: settings.followApplicationAppearance)
    }
}

/// The View menu's studio entries: the ⌘K palette and the toggles. The web's
/// chords for the status bar and typewriter live here rather than on the
/// status-bar buttons, because hiding the bar would take the chord that brings
/// it back with it.
private struct StudioCommands: Commands {
    let settings: StudioSettings
    let palette: CommandPaletteController
    let model: RectoApplicationModel
    let editors: EditorHostRegistry
    @Environment(\.openWindow) private var openWindow
    @Environment(\.openSettings) private var openSettings
    @Environment(\.openURL) private var openURL

    @ObservedObject private var updates = AppUpdates.shared

    var body: some Commands {
        CommandGroup(after: .appInfo) {
            Button("Check for Updates…", action: updates.checkNow)
                .disabled(!updates.canCheck)
        }

        // The window toolbars no longer carry undo/redo (the web-parity
        // TopFormatToolbar already owns them), so the Edit menu answers ⌘Z
        // instead: the key window's host history where the host registered one,
        // else whatever the responder chain would have done with the key.
        CommandGroup(replacing: .undoRedo) {
            Button("Undo") {
                UndoRedoCommands.perform(.undo, keyWindow: NSApp.keyWindow, editors: editors)
            }
            .keyboardShortcut("z")
            Button("Redo") {
                UndoRedoCommands.perform(.redo, keyWindow: NSApp.keyWindow, editors: editors)
            }
            .keyboardShortcut("z", modifiers: [.command, .shift])
        }
        // Right after Save, so ⌘S reaches Save in a file document's window
        // (Save is enabled there and first) and the checkpoint in the synced
        // library's (where Save has no document and is disabled).
        // ⌘N makes what the palette's New document makes: a synced document
        // when signed in, a Markdown file otherwise; ⌥⌘N is always a file.
        CommandGroup(replacing: .newItem) {
            Button("New document") { perform("new-document") }
                .keyboardShortcut("n")
            Button("New Markdown file") { NSDocumentController.shared.newDocument(nil) }
                .keyboardShortcut("n", modifiers: [.command, .option])
        }
        // The web's document-scope copy and export chords.
        CommandGroup(after: .pasteboard) {
            Divider()
            Button("Copy as rich text") { perform("copy-rich") }
                .keyboardShortcut("c", modifiers: [.command, .shift])
            Button("Copy as Markdown") { perform("copy-markdown") }
                .keyboardShortcut("c", modifiers: [.command, .option])
            Button("Export…") { palette.open(library: library, query: "Export") }
                .keyboardShortcut("e", modifiers: [.control, .shift])
        }
        SidebarCommands()
        CommandGroup(after: .sidebar) {
            Button("Go to document list") {
                openWindow(id: "cloud-library")
                model.request(.focusDocuments)
            }
            .keyboardShortcut("1", modifiers: [.control, .command])
            .disabled(!isSignedIn)
            Button("Go to editor") {
                if isSignedIn, editors.libraryWindow === NSApp.keyWindow {
                    model.request(.focusEditor)
                } else {
                    editors.controller(in: NSApp.keyWindow)?.focusText()
                }
            }
            .keyboardShortcut("2", modifiers: [.control, .command])
            Button("Search documents") {
                openWindow(id: "cloud-library")
                model.request(.focusSearch)
            }
            .keyboardShortcut("f", modifiers: [.command, .shift])
            .disabled(!isSignedIn)
            Button("Go to heading…") { perform("go-to-heading") }
                .keyboardShortcut("o", modifiers: [.control, .shift])
        }
        CommandMenu("Format") {
            ForEach(FormatToolbarAction.all) { action in
                formatButton(action)
            }
        }
        CommandGroup(after: .saveItem) {
            Button(title("edit-email-fields")) { perform("edit-email-fields") }
                .disabled(editors.controller(in: NSApp.keyWindow) == nil)
            Button(title("checkpoint")) { editors.controller(in: NSApp.keyWindow)?.checkpoint?() }
                .keyboardShortcut("s")
        }
        CommandGroup(after: .toolbar) {
            Button(CommandPaletteController.placeholder) {
                palette.open(library: library)
            }
            .keyboardShortcut("k")
            Button("Open in web app") {
                model.openSelectedDocumentInWeb()
            }
            .disabled(!model.canOpenSelectedDocumentInWeb)
            Divider()
            // The ring's buttons carry these chords in-window; with the bar
            // hidden the ring is gone, and the menu is what answers them.
            Button(title("mode-rich")) { editors.choosePresentation(.rich, in: NSApp.keyWindow) }
                .keyboardShortcut("r", modifiers: [.control, .shift])
            Button(title("mode-raw")) { editors.choosePresentation(.raw, in: NSApp.keyWindow) }
                .keyboardShortcut("m", modifiers: [.control, .shift])
            Button(title("mode-vim")) { editors.choosePresentation(.vim, in: NSApp.keyWindow) }
                .keyboardShortcut("v", modifiers: [.control, .shift])
            Button(title("mode-preview")) { editors.choosePresentation(.preview, in: NSApp.keyWindow) }
                .keyboardShortcut("p", modifiers: [.control, .shift])
            Button(title("cycle-next")) { editors.controller(in: NSApp.keyWindow)?.cyclePresentation(by: 1) }
                .keyboardShortcut("]", modifiers: [.control, .shift])
            Button(title("cycle-prev")) { editors.controller(in: NSApp.keyWindow)?.cyclePresentation(by: -1) }
                .keyboardShortcut("[", modifiers: [.control, .shift])
            Divider()
            Button(title("split-v")) { editors.controller(in: NSApp.keyWindow)?.panes?.split(.columns) }
                .keyboardShortcut("\\", modifiers: .command)
            Button(title("split-h")) { editors.controller(in: NSApp.keyWindow)?.panes?.split(.rows) }
                .keyboardShortcut("\\", modifiers: [.command, .shift])
            Button(title("close-pane")) { editors.controller(in: NSApp.keyWindow)?.panes?.close() }
                .keyboardShortcut("w", modifiers: [.control, .shift])
            Button(title("focus-next")) { editors.controller(in: NSApp.keyWindow)?.panes?.focus(1) }
            Button(title("focus-prev")) { editors.controller(in: NSApp.keyWindow)?.panes?.focus(-1) }
            Button(title("focus-left")) { editors.controller(in: NSApp.keyWindow)?.panes?.directional(.left) }
                .keyboardShortcut(.leftArrow, modifiers: [.control, .shift])
            Button(title("focus-right")) { editors.controller(in: NSApp.keyWindow)?.panes?.directional(.right) }
                .keyboardShortcut(.rightArrow, modifiers: [.control, .shift])
            Button(title("focus-up")) { editors.controller(in: NSApp.keyWindow)?.panes?.directional(.up) }
                .keyboardShortcut(.upArrow, modifiers: [.control, .shift])
            Button(title("focus-down")) { editors.controller(in: NSApp.keyWindow)?.panes?.directional(.down) }
                .keyboardShortcut(.downArrow, modifiers: [.control, .shift])
            Divider()
            Button(title("undo-tree")) { editors.controller(in: NSApp.keyWindow)?.openHistory?(.tree) }
                .keyboardShortcut("u", modifiers: [.control, .shift])
            Button(title("version-history")) { editors.controller(in: NSApp.keyWindow)?.openHistory?(.versions) }
                .keyboardShortcut("h", modifiers: [.control, .shift])
            Divider()
            Button(title("toggle-assist")) { editors.controller(in: NSApp.keyWindow)?.ai?.toggleAssist() }
                .disabled(editors.controller(in: NSApp.keyWindow)?.ai == nil)
            Button(title("ai-transform")) { editors.controller(in: NSApp.keyWindow)?.ai?.transform() }
                .keyboardShortcut("i", modifiers: [.control, .shift])
                .disabled(!settings.aiEnabled)
            Button(title("ai-critique")) { editors.controller(in: NSApp.keyWindow)?.ai?.critique() }
                .keyboardShortcut("j", modifiers: [.control, .shift])
                .disabled(!settings.aiEnabled)
            Button(title("ai-related")) { editors.controller(in: NSApp.keyWindow)?.ai?.related() }
                .keyboardShortcut("k", modifiers: [.control, .shift])
                .disabled(!settings.aiEnabled)
            Divider()
            Button(title("toggle-focus")) { editors.controller(in: NSApp.keyWindow)?.toggleZen() }
                .keyboardShortcut("f", modifiers: [.control, .shift])
            Button(title("toggle-font"), action: settings.toggleReadingFont)
            Divider()
            Button(title("toggle-toolbar"), action: settings.toggleToolbar)
            Button(title("toggle-status"), action: settings.toggleStatusBar)
                .keyboardShortcut("s", modifiers: [.control, .shift])
            Button(title("toggle-quiet-chrome"), action: settings.toggleQuietChrome)
            Button(title("toggle-sheet"), action: settings.toggleSheet)
            Button(title("toggle-compact-status"), action: settings.toggleCompactStatusBar)
            Button(title("toggle-typewriter"), action: settings.toggleTypewriter)
                .keyboardShortcut("t", modifiers: [.control, .shift])
            Button(title("toggle-focus-dim"), action: settings.toggleFocusDim)
                .keyboardShortcut("d", modifiers: [.control, .shift])
            Button(title("toggle-focus-blur"), action: settings.toggleFocusBlur)
                .keyboardShortcut("b", modifiers: [.control, .shift])
            Button(title("writing-check")) { editors.controller(in: NSApp.keyWindow)?.checker?.isOpen.toggle() }
                .keyboardShortcut(";", modifiers: [.command, .shift])
            Button(title("next-issue")) { editors.controller(in: NSApp.keyWindow)?.checker?.step(1) }
                .keyboardShortcut(";", modifiers: [.command, .option])
            Button(title("toggle-lint"), action: settings.toggleLint)
            Divider()
            // Writing flags: a note at the caret, and the panel that lists them.
            Button("Flag this spot…") { editors.controller(in: NSApp.keyWindow)?.addFlag() }
                .keyboardShortcut("x", modifiers: [.command, .shift])
            Button(title("toggle-overflow")) { editors.controller(in: NSApp.keyWindow)?.toggleOverflow?() }
                .disabled(editors.controller(in: NSApp.keyWindow)?.toggleOverflow == nil)
            Button(title("stash-in-overflow")) { editors.controller(in: NSApp.keyWindow)?.stashInOverflow?() }
                .keyboardShortcut("x", modifiers: [.control, .shift])
                .disabled(editors.controller(in: NSApp.keyWindow)?.stashInOverflow == nil)
            Button(title("ai-alternatives")) { editors.controller(in: NSApp.keyWindow)?.suggestAlternatives?() }
                .keyboardShortcut("g", modifiers: [.control, .shift])
                .disabled(editors.controller(in: NSApp.keyWindow)?.suggestAlternatives == nil)
            Button(title("ghost")) { editors.controller(in: NSApp.keyWindow)?.toggleGhost?() }
                .keyboardShortcut("/", modifiers: [.control])
                .disabled(editors.controller(in: NSApp.keyWindow)?.toggleGhost == nil)
            Button(title("alternatives")) { editors.controller(in: NSApp.keyWindow)?.toggleAlternatives?() }
                .keyboardShortcut("a", modifiers: [.control, .shift])
                .disabled(editors.controller(in: NSApp.keyWindow)?.toggleAlternatives == nil)
            Button(title("toggle-notes")) { editors.controller(in: NSApp.keyWindow)?.notes.toggle(settings) }
                .keyboardShortcut("n", modifiers: [.control, .shift])
            Button(title("toggle-notes-pin"), action: settings.toggleNotesPinned)
            Divider()
            Button(title("toggle-spellcheck"), action: settings.toggleSpellcheck)
                .keyboardShortcut(";")
            Divider()
            // The system's zoom chords, as browsers and Pages use them.
            Button(title("zoom-in"), action: settings.zoomIn)
                .keyboardShortcut("=")
            Button(title("zoom-out"), action: settings.zoomOut)
                .keyboardShortcut("-")
            Button("Reset text size", action: settings.zoomReset)
                .keyboardShortcut("0")
        }
    }

    private func title(_ id: String) -> String {
        CommandRegistry.title(id, settings: settings, editor: editors.controller(in: NSApp.keyWindow))
    }

    /// A palette command from a menu chord, against the key window's editor.
    private func perform(_ id: String) {
        palette.perform(id, editor: editors.controller(in: NSApp.keyWindow), library: library)
    }

    private var isSignedIn: Bool {
        if case .signedIn = model.authStatus { true } else { false }
    }

    @ViewBuilder
    private func formatButton(_ action: FormatToolbarAction) -> some View {
        let button = Button(action.label) {
            FormatCommands.perform(action.command, keyWindow: NSApp.keyWindow, editors: editors)
        }
        if let (key, modifiers) = action.shortcut {
            button.keyboardShortcut(KeyEquivalent(key), modifiers: modifiers)
        } else {
            button
        }
    }

    /// The signed-in library for the palette's Documents section. Opening or
    /// creating there brings the library window forward, since ⌘K may have
    /// been pressed in a file document's window.
    private var library: PaletteLibrary {
        var commands = documentCommands
        commands.showSettings = { tab in
            if let tab { UserDefaults.standard.set(tab.rawValue, forKey: "settings.tab") }
            openSettings()
        }
        commands.viewSource = {
            if let url = URL(string: "https://github.com/bhekanik/recto") { openURL(url) }
        }
        return commands
    }

    private var documentCommands: PaletteLibrary {
        guard case .signedIn = model.authStatus else { return PaletteLibrary() }
        return PaletteLibrary(
            isSignedIn: true,
            documents: model.documents,
            open: { [model] localId in
                model.selectedDocumentId = localId
                openWindow(id: "cloud-library")
                model.request(.focusEditor)
            },
            create: { [model] in
                openWindow(id: "cloud-library")
                Task { await model.createDocument() }
            },
            openInWeb: { [model] in
                model.openSelectedDocumentInWeb()
            },
            canOpenInWeb: model.canOpenSelectedDocumentInWeb,
            focusDocuments: { [model] in
                openWindow(id: "cloud-library")
                model.request(.focusDocuments)
            },
            focusEditor: { [model] in model.request(.focusEditor) },
            toggleSidebar: { [model] in model.request(.toggleSidebar) },
            focusSearch: { [model] in
                openWindow(id: "cloud-library")
                model.request(.focusSearch)
            },
            selectedDocument: model.documents.first { $0.localId == model.selectedDocumentId },
            manage: { [model] action in
                openWindow(id: "cloud-library")
                model.present(action)
            },
            signOut: { [model] in
                openWindow(id: "cloud-library")
                model.isConfirmingSignOut = true
            }
        )
    }
}

/// The Edit menu's undo/redo dispatch: the key window's editor host owns the
/// history when there is one (the cloud document through its session, the file
/// document through its `GroupClosingUndoManager` — the same manager the
/// responder chain would find, so the standard path keeps working too); a
/// window without a host falls through to the responder chain, so undo in a
/// first-responder anything else (a Settings text field, say) is unchanged.
@MainActor
enum UndoRedoCommands {
    enum Direction {
        case undo
        case redo
    }

    /// The selectors the standard menu items send; kept nameable so a test can
    /// pin that the fallback is the stock chain, not a private path.
    static let undoSelector = #selector(UndoManager.undo)
    static let redoSelector = #selector(UndoManager.redo)

    /// `true` when a host's history handled the key, `false` when the action
    /// went to the responder chain.
    @discardableResult
    static func perform(
        _ direction: Direction, keyWindow: NSWindow?, editors: EditorHostRegistry
    ) -> Bool {
        if let chrome = editors.controller(in: keyWindow),
           chrome.ownsKeyboardUndo(in: keyWindow) {
            switch direction {
            case .undo: chrome.performUndo()
            case .redo: chrome.performRedo()
            }
            return true
        }
        let selector = direction == .undo ? undoSelector : redoSelector
        if keyWindow == nil || NSApp.keyWindow === keyWindow {
            if !NSApp.sendAction(selector, to: nil, from: nil) {
                let action = direction == .undo ? Selector(("undo:")) : Selector(("redo:"))
                if !NSApp.sendAction(action, to: nil, from: nil),
                   let manager = (keyWindow ?? NSApp.keyWindow)?.firstResponder?.undoManager {
                    switch direction {
                    case .undo: manager.undo()
                    case .redo: manager.redo()
                    }
                }
            }
        } else if let manager = keyWindow?.firstResponder?.undoManager {
            switch direction {
            case .undo: manager.undo()
            case .redo: manager.redo()
            }
        }
        return false
    }
}

@MainActor
enum FormatCommands {
    @discardableResult
    static func perform(
        _ command: RectoEditorCommand, keyWindow: NSWindow?, editors: EditorHostRegistry
    ) -> Bool {
        guard let chrome = editors.controller(in: keyWindow),
              chrome.ownsKeyboardFormat(in: keyWindow) else { return false }
        chrome.format(command)
        return true
    }
}
