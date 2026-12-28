import AppKit
import Observation
import RectoCoreJS
import RectoEditor
import RectoSync
import SwiftUI

/// The AI actions a synced host carries out.
struct AIHooks {
    var toggle: () -> Void
    var toggleAssist: () -> Void
    var showsAssist: () -> Bool
    var transform: () -> Void
    var critique: () -> Void
    var related: () -> Void
    var reindex: () -> Void
    /// The Lab's trim pass, for a reduction of about this many percent.
    var trim: (Int) -> Void = { _ in }
    /// One of the Lab's editorial passes.
    var review: (AIController.ReviewPass) -> Void = { _ in }
}

/// The review actions a synced host carries out.
struct ReviewHooks {
    var openSharing: () -> Void
    var openReview: () -> Void
    var toggleComments: () -> Void
    var addComment: () -> Void
}

/// What a synced document's editor can say to the server beyond sync: the
/// function-call surface and the document's server id, which stays `nil`
/// until the first sync publishes it.
struct CloudDocumentContext {
    let api: any RectoAPI
    let convexId: String?
    var syncForExport: @MainActor () async -> Bool = { true }
}

/// What one editor host owns around the text: the writing controls, find,
/// typewriter scrolling, the settings that live on the text view itself, and
/// the targets the formatting toolbar dispatches to.
@MainActor
final class EditorHostController {
    let settings: StudioSettings
    let writingController = RectoWritingController()
    weak var checker: ProseLint?
    let find = RectoFindController()
    let decorations = RectoDecorationController()
    let typewriter: RectoTypewriterController
    /// Set by the host: the file document undoes through its `UndoManager`,
    /// the cloud document through its session.
    var undo: () -> Void = {}
    var redo: () -> Void = {}
    var toggleOverflow: (() -> Void)?
    /// Set by the synced host: move the selection to Overflow as one undo step.
    var stashInOverflow: (() -> Void)?
    /// Set by the synced host: open or close the alternatives for the passage at the caret.
    var toggleAlternatives: (() -> Void)?
    /// Set by the synced host: open the alternatives and ask the AI for wordings.
    var suggestAlternatives: (() -> Void)?
    /// Set by the synced host: ghost the selection, or revive the ghost at the caret.
    var toggleGhost: (() -> Void)?
    var readerText: (() -> String)?

    func noteOverflowFocused() {
        registry.noteFocused(self)
        onFocus()
    }

    func performUndo() {
        if let text = window?.firstResponder as? OverflowTextView { text.undoManager?.undo() }
        else { undo() }
    }

    func performRedo() {
        if let text = window?.firstResponder as? OverflowTextView { text.undoManager?.redo() }
        else { redo() }
    }

    func ownsKeyboardUndo(in window: NSWindow?) -> Bool {
        guard let first = window?.firstResponder else { return true }
        if let textView = seam?.nsTextView, first === textView { return true }
        if first is OverflowTextView { return true }
        return !(first is NSText)
    }

    func ownsKeyboardFormat(in window: NSWindow?) -> Bool {
        guard let first = window?.firstResponder else { return true }
        if let textView = seam?.nsTextView, first === textView { return true }
        return !(first is NSText)
    }

    weak var imageTransferHandler: (any RectoImageTransferHandler)? {
        didSet { seam?.installImageTransferHandler(imageTransferHandler) }
    }
    /// Set by the host: the lens is this window's own, so a mode switch from
    /// the palette lands on the window it was pressed in.
    var choosePresentation: (Presentation) -> Void = { _ in }
    /// Set by the synced host. `nil` for a file document, which is local.
    var cloud: CloudDocumentContext?
    /// Set by the host: the lens this window shows right now.
    var currentPresentation: () -> Presentation = { .rich }
    /// Set by the host.
    var zen: ZenMode?
    /// Set by the synced host: open the history panel on a view, and tag a
    /// version. File documents have AppKit undo and no history panel.
    var openHistory: ((HistoryView) -> Void)?
    var checkpoint: (() -> Void)?
    /// Set by the synced host: sharing, comments and suggestions.
    var review: ReviewHooks?
    var ai: AIHooks?
    /// The window's panes, when this editor is one of them.
    var panes: PaneCommands?
    /// The notes (writing flags) panel's open state and the note being
    /// written; see `WritingFlags.swift`.
    let notes = NotesPanelState()
    let documentFields = DocumentFieldsState()
    var notePopover: FlagNotePopover?
    /// The writer moved into this editor: a click or a caret move while it is
    /// first responder. Pane hosts use it to track the active pane.
    var onFocus: () -> Void = {}
    private var focusObserver: NSObjectProtocol?

    /// `cycle-next` / `cycle-prev`.
    func cyclePresentation(by step: Int) {
        choosePresentation(PresentationPreference.cycled(from: currentPresentation(), by: step))
    }

    func toggleZen() {
        zen?.toggle(in: window)
    }

    /// The document's title, for export filenames and the HTML `<title>`:
    /// the synced document's server title, or the file document's derived one.
    /// Set by the host alongside `cloud`.
    var documentTitle: String = ""
    private(set) var seam: RectoTextView?
    private let registry: EditorHostRegistry

    init(settings: StudioSettings, registry: EditorHostRegistry = .shared) {
        self.settings = settings
        self.registry = registry
        typewriter = RectoTypewriterController(isEnabled: settings.typewriter)
        typewriter.glideDuration = 0.16
    }

    /// `RectoEditorView.onAttach`.
    func attach(_ seam: RectoTextView?) {
        if self.seam?.nsTextView !== seam?.nsTextView {
            self.seam?.installImageTransferHandler(nil)
        }
        self.seam = seam
        seam?.installImageTransferHandler(imageTransferHandler)
        find.attach(to: seam)
        typewriter.attach(to: seam)
        blur.attach(to: seam)
        decorations.attach(to: seam)
        quiet.follow(seam?.nsTextView)
        applySettings()
        if let focusObserver { NotificationCenter.default.removeObserver(focusObserver) }
        focusObserver = nil
        if let textView = seam?.nsTextView {
            focusObserver = NotificationCenter.default.addObserver(
                forName: NSTextView.didChangeSelectionNotification, object: textView, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, textView.window?.firstResponder === textView else { return }
                    self.registry.noteFocused(self)
                    self.onFocus()
                    self.openNoteIfFlagClicked(in: textView)
                    if NSApp.currentEvent?.type == .leftMouseDown, textView.selectedRange().length == 0 {
                        self.checker?.pick(at: textView.selectedRange().location)
                    }
                }
            }
        }
        if seam == nil { registry.remove(self) } else { registry.add(self) }
    }

    /// Tell the menu bar this editor's command hooks were (re)wired.
    func hooksChanged() { registry.changed() }

    /// Focus blur over the text, see ``RectoFocusBlurController``.
    let blur = RectoFocusBlurController()

    /// Whether the writer is typing, for the chrome to step back.
    let quiet = QuietChrome()

    /// Give the text the keyboard, from a menu, the palette or a window
    /// opening. `false` when the editor is not on screen yet.
    @discardableResult
    func focusText() -> Bool {
        guard let textView = seam?.nsTextView, let window = textView.window else { return false }
        if window.firstResponder !== textView { window.makeFirstResponder(textView) }
        return true
    }

    /// ``focusText()`` once the text view is in its window. On a window's
    /// first appearance that is several turns after the editor attaches, so
    /// this waits for it, briefly (about a second), then gives up.
    func focusTextWhenOnScreen(while wanted: @escaping () -> Bool = { true }, then done: @escaping () -> Void = {}) {
        Task { @MainActor [weak self] in
            for _ in 0..<60 {
                guard let self, wanted() else { return }
                if self.focusText() {
                    done()
                    return
                }
                try? await Task.sleep(for: .milliseconds(16))
            }
        }
    }

    /// The window this editor is on screen in, while it is.
    var window: NSWindow? { seam?.nsTextView?.window }

    /// The document as the editor holds it. Markers are hidden by font size,
    /// not removed, so the view's string is the Markdown source in every
    /// presentation.
    var markdown: String? { seam?.text }

    /// What exports and rich copies use: the reader's text where a host
    /// provides one, otherwise the source.
    var readerMarkdown: String? { readerText?() ?? markdown }

    /// The web's `onJumpToHeading`: place the caret at the heading's offset —
    /// UTF-16 source units, which is what the outline reports and the editor
    /// speaks — and bring it on screen through the engine's scroll path, the
    /// one TextKit 2 route plan 024 allows. The typewriter layer hears the
    /// selection change and centers the line itself when it is on.
    func jump(toHeading heading: OutlineHeading) {
        jump(to: NSRange(location: heading.offset, length: 0))
    }

    /// Select `range` and bring it to the middle of the view.
    func jump(to range: NSRange) {
        guard let seam else { return }
        seam.selectedRange = range
        _ = seam.scroll(range: range, position: .center)
        _ = seam.focus()
    }

    /// Push the settings that reach into the live text view. Run on attach and
    /// whenever typewriter settings change.
    func applySettings() {
        // Focus blur is typewriter mode with the other lines blurred: the
        // caret line has to stay put for the blur to read as focus.
        typewriter.isEnabled = settings.typewriter || settings.focusBlur
        blur.isEnabled = settings.focusBlur && currentPresentation() != .preview
        blur.lineHighlight = settings.theme.accent.withAlphaComponent(settings.theme.isLight ? 0.08 : 0.1)
        decorations.theme = settings.theme
        decorations.tintsFlags = currentPresentation().showsSource
        // Nothing to dim around in a read-only preview, as on the web.
        decorations.focusDim = settings.focusDim && currentPresentation() != .preview
            ? settings.focusDimScope : nil
    }

    func useSystemSpelling(_ enabled: Bool) {
        guard let textView = seam?.nsTextView else { return }
        // The engine reads its spellcheck policy once, when it builds the view,
        // and from then on keeps a snapshot it takes after each of NSTextView's
        // toggle actions; a caret leaving a code span restores that snapshot,
        // not the launch default. The view's live value is not the snapshot —
        // inside a span the engine has forced it off — so the toggles run
        // whether or not the view already agrees: twice when it does, which
        // leaves the view as it was and the snapshot equal to the setting.
        Self.drive(textView.isContinuousSpellCheckingEnabled, to: enabled) {
            textView.toggleContinuousSpellChecking(nil)
        }
        Self.drive(textView.isGrammarCheckingEnabled, to: enabled) {
            textView.toggleGrammarChecking(nil)
        }
    }

    private static func drive(_ current: Bool, to wanted: Bool, toggle: () -> Void) {
        toggle()
        if current == wanted { toggle() }
    }

    /// A toolbar button. Link needs a destination, so it opens the same
    /// popover the selection bar uses; everything else runs directly.
    func format(_ command: RectoEditorCommand) {
        if case .link = command {
            WritingControlsHost.showLinkInput(for: writingController)
        } else {
            writingController.perform(command)
        }
    }

    @discardableResult
    func setPieceLanguage(_ lang: String) async -> String? {
        guard let source = markdown else { return "The document is no longer open." }
        do {
            var fields = try await SharedRectoCore.core().documentFields(source)
            fields.lang = lang
            let prefix = try await SharedRectoCore.core().updatedHeader(source, fields: fields)
            guard let seam, seam.text.utf8.elementsEqual(source.utf8),
                  let view = seam.nsTextView, !view.hasMarkedText() else {
                return "The draft changed. Choose the language again."
            }
            if !prefix.utf8.elementsEqual(fields.frontmatter.utf8) {
                let previous = fields.frontmatter.utf16.count
                let range = seam.selectedRange
                let selection = range.location >= previous
                    ? NSRange(location: range.location - previous + prefix.utf16.count, length: range.length)
                    : NSRange(location: prefix.utf16.count, length: 0)
                guard writingController.replace(
                    NSRange(location: 0, length: previous), with: prefix,
                    selection: selection, actionName: "Set piece language")
                else {
                    return "Couldn’t update the piece language."
                }
            }
            return nil
        } catch {
            return "Couldn’t update the piece language."
        }
    }

    var formatToolbarActions: FormatToolbarActions {
        FormatToolbarActions(
            undo: { [weak self] in self?.performUndo() },
            redo: { [weak self] in self?.performRedo() },
            format: { [weak self] command in self?.format(command) }
        )
    }

    /// The web's ⌘F opens find & replace; the find bar's replace field is the
    /// native form of that, when the text can be edited.
    func showFindAndReplace() {
        let action: NSTextFinder.Action = find.validateTextFinderAction(.showReplaceInterface)
            ? .showReplaceInterface
            : .showFindInterface
        find.performTextFinderAction(action)
    }
}

/// The editors currently on screen, so an app-wide surface (the command
/// palette) can find the one in a given window. Weak: a host that goes away
/// without detaching costs nothing.
@MainActor
@Observable
final class EditorHostRegistry {
    static let shared = EditorHostRegistry()

    @ObservationIgnored private let controllers = NSHashTable<EditorHostController>.weakObjects()

    /// Bumped whenever the editor a command would reach may have changed. The
    /// menu bar disables its editor commands by asking `controller(in:)`, and
    /// neither the key window nor this table is observable: after a launch
    /// that restored a document, the menu (and its ⌃⇧X, ⌃/, ⌃⇧A and ⌃⇧G
    /// chords) stayed disabled until something unrelated re-rendered it.
    private(set) var revision = 0
    @ObservationIgnored private var keyWindowObservers: [NSObjectProtocol] = []

    init() {
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            keyWindowObservers.append(NotificationCenter.default.addObserver(
                forName: name, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.changed() }
            })
        }
    }

    /// The editor's commands changed (its hooks were wired up).
    func changed() { revision &+= 1 }

    func add(_ controller: EditorHostController) {
        controllers.add(controller)
        changed()
    }

    func remove(_ controller: EditorHostController) {
        controllers.remove(controller)
        changed()
    }

    /// The editor in `window` that commands act on: the one holding the
    /// keyboard, else the one that last did (a pane window has several).
    func controller(in window: NSWindow?) -> EditorHostController? {
        _ = revision
        guard let window else { return nil }
        let inWindow = controllers.allObjects.filter { $0.window === window }
        if let typing = inWindow.first(where: { $0.seam?.nsTextView.map { window.firstResponder === $0 } ?? false }) {
            return typing
        }
        if let last = lastFocused, inWindow.contains(where: { $0 === last }) { return last }
        return inWindow.first
    }

    @ObservationIgnored private weak var lastFocused: EditorHostController?

    func noteFocused(_ controller: EditorHostController) {
        // Every caret move lands here; only a different editor changes commands.
        guard lastFocused !== controller else { return }
        lastFocused = controller
        changed()
    }

    /// The window `Window("Recto", id: "cloud-library")` is on screen in, for
    /// surfaces that need a home when the key window has no editor.
    @ObservationIgnored weak var libraryWindow: NSWindow?

    /// The View menu's mode chords: switch the lens of the editor in `window`.
    func choosePresentation(_ presentation: Presentation, in window: NSWindow?) {
        controller(in: window)?.choosePresentation(presentation)
    }

    /// The window an app-wide surface should sit over when `keyWindow` is key:
    /// the window itself when it holds an editor; its host when it is a child
    /// (the link-input popover, the selection bar); else the library window;
    /// else nothing.
    func surfaceWindow(for keyWindow: NSWindow?) -> NSWindow? {
        var candidate = keyWindow
        while let window = candidate {
            if controller(in: window) != nil { return window }
            candidate = window.parent
        }
        return libraryWindow
    }
}

/// Records the window the library root lands in, for
/// ``EditorHostRegistry/libraryWindow``.
struct LibraryWindowAnchor: NSViewRepresentable {
    let editors: EditorHostRegistry

    func makeNSView(context: Context) -> AnchorView {
        AnchorView(editors: editors)
    }

    func updateNSView(_ nsView: AnchorView, context: Context) {}

    final class AnchorView: NSView {
        private let editors: EditorHostRegistry

        init(editors: EditorHostRegistry) {
            self.editors = editors
            super.init(frame: .zero)
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { editors.libraryWindow = window }
        }
    }
}
