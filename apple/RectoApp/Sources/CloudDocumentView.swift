import AppKit
import RectoAuth
import RectoCore
import RectoEditor
import RectoHistory
import RectoStore
import RectoSync
import SwiftUI

struct CloudDocumentView: View {
    let localId: String
    let imageAuth: RectoAuth?
    let isOffline: Bool
    let registry: DocumentSessionRegistry
    let api: (any RectoAPI)?
    /// The window's shared documents and pane commands; `nil` outside panes.
    let panes: PaneContext?
    private let settings: StudioSettings
    @State private var model: CloudDocumentModel?
    /// What this view edits: the model's storage, or a mirror of it when
    /// another pane already shows the document.
    @State private var storage: RectoTextStorage?
    @State private var openingError: String?
    @State private var openAttempt = 0
    @State private var chrome: EditorHostController
    @State private var vim = VimHostState(isAccountText: true)
    @State private var zen = ZenMode()
    @State private var wordCount = DocumentWordCount()
    @State private var lint = ProseLint()
    @State private var historyView: HistoryView?
    @State private var history: DocumentHistoryModel?
    @State private var autoVersions = AutoVersioning()
    @State private var comments = CommentsModel()
    @State private var showsComments = false
    @State private var showsOverflow = false
    /// The passages the alternatives panel is open on.
    @State private var alternativesTargets: AlternativesTargets?
    /// What Preview shows while the draft has ghosts: the reader's text, which
    /// leaves them out. Read-only, so it never feeds the history.
    @State private var readerStorage: RectoTextStorage?
    @State private var overflow: OverflowModel?
    @State private var overflowOpenError: String?
    @State private var showsSharing = false
    @State private var review: ReviewSurfaceModel?
    @State private var ai: AIController?
    @Environment(\.rectoWebOrigin) private var webOrigin
    @AppStorage(PresentationPreference.key) private var storedPresentation: String?
    /// This window's lens. `nil` until it appears, when it takes the stored
    /// default; after that only the writer's own choice moves it.
    @State private var chosenPresentation: Presentation?
    /// The text view is attached and in a window, so it can take the keyboard.
    @State private var editorOnScreen = false
    @State private var viewport = PaneViewport()

    init(
        localId: String,
        registry: DocumentSessionRegistry,
        api: (any RectoAPI)? = nil,
        imageAuth: RectoAuth? = nil,
        isOffline: Bool = false,
        panes: PaneContext? = nil,
        settings: StudioSettings = .shared
    ) {
        self.localId = localId
        self.registry = registry
        self.api = api
        self.imageAuth = imageAuth
        self.isOffline = isOffline
        self.panes = panes
        self.settings = settings
        _chrome = State(initialValue: EditorHostController(settings: settings))
    }

    var body: some View {
        Group {
            if let model {
                editor(model)
            } else if let openingError {
                ContentUnavailableView {
                    Label("Could not open document", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(openingError)
                } actions: {
                    Button("Try again") { openAttempt += 1 }
                }
            } else {
                ProgressView("Opening…")
            }
        }
        .onAppear {
            if chosenPresentation == nil {
                chosenPresentation = panes?.state?.mode ?? PresentationPreference.choice(from: storedPresentation)
                if panes?.state?.mode == nil { panes?.update { $0.mode = chosenPresentation } }
            }
        }
        .task(id: "\(localId):\(openAttempt)") {
            await open()
        }
        .onDisappear {
            zen.leave()
            autoVersions.stop()
            comments.stop()
            closeReview()
            let closing = model
            let closingStorage = storage
            model = nil
            storage = nil
            if let documents = panes?.documents, closingStorage != nil {
                Task { await documents.release(localId, storage: closingStorage) }
            } else {
                Task { await closing?.close() }
            }
        }
    }

    private func paneStorage(_ model: CloudDocumentModel) -> RectoTextStorage {
        storage ?? model.storage
    }

    private func styler(_ model: CloudDocumentModel) -> MarkdownStyler {
        settings.styler(presentation: PresentationPreference.presentation(
            chosen: chosenPresentation,
            stored: storedPresentation,
            isEditable: model.isEditable
        ))
    }

    private func choose(_ presentation: Presentation) {
        chosenPresentation = presentation
        panes?.update { $0.mode = presentation }
        if PresentationPreference.isStorable(presentation) {
            storedPresentation = presentation.rawValue
        }
    }

    private func editor(_ model: CloudDocumentModel) -> some View {
        let styler = styler(model)
        return VStack(spacing: 0) {
            DocumentBanner(model: model)
            if settings.showToolbar, !zen.hidesChrome {
                toolbar(styler)
                    .modifier(QuietChromeFade(quiet: chrome.quiet, settings: settings))
            }
            if styler.presentation == .preview, settings.previewVariant == .email {
                EmailPreviewChrome(
                    frontmatter: paneStorage(model).frontmatter, fallbackTitle: model.state.title, theme: styler.theme)
            }
            page(model, styler)
            if let ai, ai.lab != nil || ai.labState != .idle {
                LabBar(ai: ai, theme: styler.theme)
            }
            if settings.showStatusBar, !zen.hidesChrome {
                statusBar(model, styler)
                    .modifier(QuietChromeFade(quiet: chrome.quiet, settings: settings, quietOpacity: 0.3))
            }
        }
        .modifier(ZenChrome(zen: zen, settings: settings, toolbar: toolbar(styler), statusBar: statusBar(model, styler)))
        // Under the title bar too, so the glow starts at the window's top edge.
        .background { DocumentBackdrop(theme: styler.theme, showsSheet: styler.showsSheet).ignoresSafeArea() }
        .background {
            // Synced documents only feed the day's total, as on the web, where
            // every document is synced; a local file's words are not credited.
            WordCountTracker(
                storage: paneStorage(model), count: wordCount,
                onCount: { words in WritingStatsModel.shared.noteLiveWords(words) })
        }
        .background {
            LintTracker(
                storage: paneStorage(model), settings: settings, decorations: chrome.decorations,
                result: lint, isLintable: styler.presentation != .preview && ai?.lab == nil && ai?.labReview == nil,
                chrome: chrome)
        }
        .onDisappear { WritingStatsModel.shared.flush() }
        .preference(key: ZenPreferenceKey.self, value: zen.isOn)
        .modifier(DocumentFieldsPresenter(editor: chrome))
        .onAppear { wire(model) }
        .background {
            CommentHighlightTracker(storage: paneStorage(model), comments: comments, decorations: chrome.decorations)
        }
        .sheet(isPresented: Binding(get: { ai?.sheet != nil }, set: { if !$0 { ai?.sheet = nil } })) {
            if let ai { AISheetView(ai: ai, settings: settings) }
        }
        .alert(ai?.message?.title ?? "", isPresented: Binding(
            get: { ai?.message != nil }, set: { if !$0 { ai?.message = nil } }
        )) {
            if ai?.message?.opensReview == true {
                Button("Open review") { chrome.review?.openReview(); showsComments = true }
            }
            Button("OK", role: .cancel) {}
        } message: {
            Text(ai?.message?.body ?? "")
        }
        .alert("Assist", isPresented: Binding(
            get: { ai?.errorMessage != nil }, set: { if !$0 { ai?.errorMessage = nil } }
        )) {} message: {
            Text(ai?.errorMessage ?? "")
        }
        .alert("Could not open Overflow", isPresented: Binding(
            get: { overflowOpenError != nil }, set: { if !$0 { overflowOpenError = nil } }
        )) {} message: { Text(overflowOpenError ?? "") }
        .sheet(isPresented: $showsSharing) {
            ShareSheet(title: model.state.title, cloud: chrome.cloud, dismiss: { showsSharing = false })
        }
        .sheet(isPresented: Binding(get: { review != nil }, set: { if !$0 { closeReview() } })) {
            if let review {
                ReviewSurface(review: review, settings: settings, theme: styler.theme, dismiss: closeReview)
            }
        }
        .modifier(DocumentChanges(model: model, react: { react($0, model) }, panesActive: panes?.isActive, historyView: historyView))
        // The linked document was already open here: no open event comes.
        .onChange(of: panes?.pendingCaret) { placeHandedOverCaret(model) }
        .onChange(of: settings.focusDim) { chrome.applySettings() }
        .onChange(of: settings.focusDimScope) { chrome.applySettings() }
        .onChange(of: settings.theme) { chrome.applySettings() }
        .onChange(of: settings.typewriter) { chrome.applySettings() }
        .onChange(of: settings.focusBlur) { chrome.applySettings() }
        .onChange(of: isOffline) { syncCloudContext(for: model) }
        .onChange(of: styler.presentation) { _, presentation in
            vim.sync(seam: paneStorage(model).textView, presentation: presentation)
            chrome.applySettings()
        }
        .modifier(DocumentNavigationTitle(model: model))
        .onChange(of: KeyboardHandoff(wanted: panes?.wantsKeyboard == true, ready: editorOnScreen), initial: true) {
            takeKeyboardIfWanted()
        }
        // No window-toolbar undo/redo: TopFormatToolbar owns the buttons (web
        // parity) and the Edit menu owns the chords, dispatched through
        // EditorHostRegistry so ⌘Z still undoes in this window.
    }


    private struct KeyboardHandoff: Equatable {
        let wanted: Bool
        let ready: Bool
    }

    /// The pane asked for the keyboard (the app opening, a new document,
    /// Return in the list, Go to editor): give it to the text once it is on
    /// screen, and tell the pane so the next document mounting there does not
    /// take it again.
    private func takeKeyboardIfWanted() {
        guard let panes, panes.wantsKeyboard, editorOnScreen else { return }
        chrome.focusTextWhenOnScreen(while: panes.stillWantsKeyboard, then: panes.tookKeyboard)
    }

    /// Hook the window's chrome up to this document.
    private func wire(_ model: CloudDocumentModel) {
        chrome.toggleOverflow = { showsOverflow.toggle() }
        chrome.toggleGhost = { [chrome, model] in
            guard chrome.currentPresentation().isEditable, model.isEditable,
                  let range = chrome.seam?.selectedRange else { return }
            Task { await model.toggleGhost(range) }
        }
        chrome.readerText = { [model] in model.readerMarkdown }
        chrome.suggestAlternatives = { [chrome, model] in
            guard settings.aiEnabled, chrome.currentPresentation().isEditable, model.isEditable,
                  let textView = chrome.seam?.nsTextView,
                  let targets = alternativesTargets ?? Self.alternativesTargets(in: textView, writing: model.writing),
                  let range = targets.ranges[targets.initial] else { return }
            alternativesTargets = targets
            ai?.suggestAlternatives(for: range, scope: targets.initial)
        }
        chrome.toggleAlternatives = { [chrome, model] in
            if alternativesTargets != nil {
                Task { await model.keepAlternative() }
                alternativesTargets = nil
                chrome.focusText()
                return
            }
            guard chrome.currentPresentation().isEditable, model.isEditable,
                  let textView = chrome.seam?.nsTextView else { return }
            alternativesTargets = Self.alternativesTargets(in: textView, writing: model.writing)
        }
        chrome.stashInOverflow = { [chrome, model] in
            // Preview is read-only, and a model that is not accepting edits must not move text.
            guard chrome.currentPresentation().isEditable, model.isEditable,
                  let range = chrome.seam?.selectedRange else { return }
            Task {
                await model.stashInOverflow(range)
                overflow?.refresh()
            }
        }
        if overflow == nil {
            do { overflow = try OverflowModel.open(store: registry.store, localId: localId) }
            catch { overflowOpenError = writerMessage(
                error, otherwise: "Recto couldn’t read these notes. Close the document, then open it again.") }
        }
        chrome.undo = { [model] in _ = model.performHistory(.undo) }
        chrome.redo = { [model] in _ = model.performHistory(.redo) }
        chrome.choosePresentation = choose
        chrome.currentPresentation = { [model] in self.styler(model).presentation }
        chrome.zen = zen
        chrome.panes = panes?.commands
        chrome.openHistory = { view in historyView = historyView == view ? nil : view }
        chrome.checkpoint = { [model] in checkpoint(model) }
        let activate = panes?.activate ?? {}
        chrome.onFocus = { [model, chrome] in
            // Back in the text: the wording on show is the one the writer chose.
            model.startKeeping()
            // A click in a faded cut keeps those words.
            if ai?.lab != nil, let caret = chrome.seam?.selectedRange,
               caret.length == 0, NSApp.currentEvent?.type == .leftMouseUp || NSApp.currentEvent?.type == .leftMouseDown {
                ai?.toggleCut(at: caret.location)
            }
            activate()
        }
        chrome.cloud = cloudContext(model, convexId: model.state.convexId)
        comments.follow(chrome.cloud)
        chrome.decorations.onOpenComment = { id in
            showsComments = true
            comments.focusedId = id
        }
        let controller = AIController(settings: settings, chrome: chrome, model: model, storage: { paneStorage(model) })
        ai = controller
        chrome.ai = AIHooks(
            toggle: controller.toggle, toggleAssist: controller.toggleAssist, showsAssist: { controller.showsAssist },
            transform: controller.beginTransform,
            critique: controller.critique, related: controller.findRelated, reindex: controller.reindex,
            trim: controller.trim(target:), review: controller.review)
        controller.openAlternatives = { [chrome, model] range, scope in
            guard let textView = chrome.seam?.nsTextView,
                  var targets = Self.alternativesTargets(in: textView, writing: model.writing) else { return }
            targets.ranges[scope] = range
            targets.initial = scope
            alternativesTargets = targets
        }
        chrome.review = ReviewHooks(
            openSharing: { showsSharing = true },
            openReview: {
                closeReview()
                let surface = ReviewSurfaceModel()
                surface.follow(chrome.cloud)
                review = surface
            },
            toggleComments: { showsComments.toggle() },
            addComment: { [model] in
                let storage = paneStorage(model)
                comments.startDraft(markdown: storage.markdown, selection: chrome.seam?.selectedRange ?? NSRange())
                if comments.draft != nil { showsComments = true }
            })
        chrome.documentTitle = model.state.title
        vim.controller.history = model
        vim.controller.onSave = { Task { await model.save() } }
        chrome.hooksChanged()
    }

    private func cloudContext(_ model: CloudDocumentModel, convexId: String?) -> CloudDocumentContext? {
        guard !isOffline, let api else { return nil }
        return CloudDocumentContext(api: api, convexId: convexId, syncForExport: { await model.syncForExport() })
    }

    private func syncCloudContext(for model: CloudDocumentModel, convexId: String? = nil) {
        chrome.cloud = cloudContext(model, convexId: convexId ?? model.state.convexId)
        history?.followVersions(chrome.cloud)
        comments.follow(chrome.cloud)
        review?.follow(chrome.cloud)
    }

    private func react(_ change: DocumentChanges.Change, _ model: CloudDocumentModel) {
        switch change {
        case .convexId(let convexId):
            syncCloudContext(for: model, convexId: convexId)
        case .title(let title):
            chrome.documentTitle = title
        case .head:
            if let history { Task { await history.reloadNodes() } }
            autoVersions.headMoved(
                to: model.state.head, isSynced: { [model] in model.state.syncState == .synced }, cloud: chrome.cloud)
        case .historyView(let view):
            if view == nil {
                history?.stop()
                history = nil
            } else if history == nil {
                let opened = DocumentHistoryModel(document: model)
                history = opened
                opened.followVersions(chrome.cloud)
                Task { await opened.reloadNodes() }
            }
        case .opened:
            if let offset = panes?.pendingJump {
                // A citation: land on it once the text is on screen.
                DispatchQueue.main.async { chrome.jump(to: NSRange(location: offset, length: 0)) }
                panes?.clearJump()
            }
            placeHandedOverCaret(model)
        case .activated:
            // Moved here by a command, not a click: give it the keyboard.
            if let textView = chrome.seam?.nsTextView, textView.window?.firstResponder !== textView {
                textView.window?.makeFirstResponder(textView)
            }
        }
    }

    /// Opened from the web's Open in Recto app: put the caret where the writer
    /// left it there, found in this Mac's copy of the text.
    private func placeHandedOverCaret(_ model: CloudDocumentModel) {
        guard let caret = panes?.pendingCaret else { return }
        let storage = paneStorage(model)
        panes?.clearCaret()
        DispatchQueue.main.async {
            chrome.jump(to: NSRange(location: caret.location(in: storage.markdown), length: 0))
        }
    }

    /// The passages around the caret, per scope. An existing passage under the
    /// caret opens on its own scope; a selection opens as a word or sentence
    /// depending on whether it spans words.
    static func alternativesTargets(in textView: NSTextView, writing: WritingState) -> AlternativesTargets? {
        let text = textView.string as NSString
        let selection = textView.selectedRange()
        let caret = selection.location
        var ranges: [AlternativeGroup.Scope: NSRange] = [:]

        let word = textView.selectionRange(
            forProposedRange: NSRange(location: caret, length: 0), granularity: .selectByWord)
        if word.length > 0, NSMaxRange(word) <= text.length,
           text.substring(with: word).rangeOfCharacter(from: .alphanumerics) != nil {
            ranges[.word] = word
        }
        let paragraph = trimmed(text.paragraphRange(for: NSRange(location: caret, length: 0)), in: text)
        if paragraph.length > 0 {
            ranges[.paragraph] = paragraph
            text.enumerateSubstrings(in: paragraph, options: [.bySentences, .substringNotRequired]) { _, range, _, stop in
                if range.location <= caret, caret <= NSMaxRange(range) {
                    ranges[.sentence] = trimmed(range, in: text)
                    stop.pointee = true
                }
            }
        }

        if let group = writing.group(containing: caret), selection.length == 0 || group.range == selection {
            ranges[group.scope] = group.range
            return AlternativesTargets(ranges: ranges, initial: group.scope)
        }
        if selection.length > 0 {
            let spansWords = text.substring(with: selection).rangeOfCharacter(from: .whitespacesAndNewlines) != nil
            let scope: AlternativeGroup.Scope = spansWords ? .sentence : .word
            ranges[scope] = selection
            return AlternativesTargets(ranges: ranges, initial: scope)
        }
        guard !ranges.isEmpty else { return nil }
        return AlternativesTargets(ranges: ranges, initial: ranges[.word] != nil ? .word : .sentence)
    }

    /// Without the surrounding whitespace and line break.
    private static func trimmed(_ range: NSRange, in text: NSString) -> NSRange {
        var start = range.location, end = NSMaxRange(range)
        let space = CharacterSet.whitespacesAndNewlines
        while start < end, let scalar = UnicodeScalar(text.character(at: start)), space.contains(scalar) { start += 1 }
        while end > start, let scalar = UnicodeScalar(text.character(at: end - 1)), space.contains(scalar) { end -= 1 }
        return NSRange(location: start, length: end - start)
    }

    private func previewsReader(_ model: CloudDocumentModel, _ styler: MarkdownStyler) -> Bool {
        styler.presentation == .preview && !model.writing.ghosts.isEmpty
    }

    private func readerStorage(_ model: CloudDocumentModel) -> RectoTextStorage {
        // Kept current by the `onChange` on `readerMarkdown`, not here: writing
        // to a storage while the view renders would be a side effect of rendering.
        if let readerStorage { return readerStorage }
        let created = RectoTextStorage(documentId: "\(model.localId)#reader", markdown: model.readerMarkdown)
        DispatchQueue.main.async { readerStorage = created }
        return created
    }

    private func alternativeMarks(_ model: CloudDocumentModel) -> [RectoDecorationController.AlternativeMark] {
        model.writing.alternatives.filter { !$0.detached }.map {
            RectoDecorationController.AlternativeMark(range: $0.range, count: $0.candidates.count, isOnOriginal: $0.isOnOriginal)
        }
    }

    /// The text, and the outline beside it when shown.
    private func page(_ model: CloudDocumentModel, _ styler: MarkdownStyler) -> some View {
        HStack(spacing: 0) {
            if let targets = alternativesTargets, !zen.hidesChrome {
                AlternativesPanel(
                    model: model, theme: styler.theme, targets: targets,
                    suggest: settings.aiEnabled ? ai.map { ai in { ai.suggestAlternatives(for: $0, scope: $1) } } : nil,
                    isSuggesting: ai?.suggesting != nil
                ) {
                    alternativesTargets = nil
                    chrome.focusText()
                }
            }
            RectoEditorView(
                storage: previewsReader(model, styler) ? readerStorage(model) : paneStorage(model),
                styler: styler,
                placeholder: "Start writing…   ⌘K for commands",
                onAttach: { seam in
                    viewport.attach(seam?.nsTextView, context: panes, reader: previewsReader(model, styler))
                    chrome.attach(seam)
                    vim.sync(seam: seam, presentation: styler.presentation)
                    DispatchQueue.main.async { editorOnScreen = chrome.seam != nil }
                },
                onEdit: { [storage = paneStorage(model)] edit in model.accept(edit, from: storage) },
                writingController: chrome.writingController
            )
            .modifier(DocumentImages(editor: chrome, auth: imageAuth, editable: styler.presentation.isEditable && model.isEditable))
            // Panes share the window, so each may be narrower than a window's page.
            .frame(minWidth: panes == nil ? 620 : 280, minHeight: panes == nil ? 500 : 200)
            .background(WritingControlsHost(controller: chrome.writingController))
            .onChange(of: previewsReader(model, styler) ? [] : alternativeMarks(model), initial: true) { _, marks in
                chrome.decorations.alternativeMarks = marks
            }
            .onChange(of: previewsReader(model, styler) ? [] : model.writing.ghosts.map(\.range), initial: true) { _, ranges in
                chrome.decorations.ghostRanges = ranges
            }
            .onChange(of: model.readerMarkdown) { _, text in readerStorage?.markdown = text }
            .onChange(of: ai?.lab?.cutRanges ?? [], initial: true) { _, ranges in
                chrome.decorations.proposedCuts = ranges
            }
            .onChange(of: styler.presentation == .preview ? nil : ai?.labReview, initial: true) { _, review in
                let marks = review?.summary?.marks
                chrome.decorations.findingRanges = marks == nil ? review?.findings.map(\.range) ?? [] : []
                chrome.decorations.metaphors = marks.map { marks in
                    RectoDecorationController.Metaphors(
                        passage: marks.first { $0.kind == "lab-passage" }?.range,
                        current: marks.filter { $0.kind == "lab-metaphor-current" }.map(\.range),
                        quiet: marks.filter { $0.kind == "lab-metaphor-quiet" }.map(\.range),
                        remaining: marks.filter { $0.kind == "lab-metaphor" }.map(\.range),
                        stops: marks.compactMap { mark in
                            mark.group.map { RectoDecorationController.MetaphorStopMark(group: $0, range: mark.range) }
                        }
                    )
                }
                let controller = ai
                chrome.decorations.onOpenMetaphor = review?.pass == .metaphors ? { [weak controller] group in
                    guard let controller, let current = controller.labReview, current.walk?.at != group else { return }
                    Task { await controller.moveMetaphor(.select(group), seen: current, reveal: false) }
                } : nil
            }
            .overlay {
                if let ai, ai.lab == nil, ai.labState == .idle,
                   let review = ai.labReview, review.pass == .metaphors,
                   let summary = review.summary, !zen.hidesChrome {
                    MetaphorMarginView(ai: ai, review: review, summary: summary, chrome: chrome, styler: styler)
                }
            }
            .onChange(of: model.storage.markdown) { _, text in ai?.followText(text) }
            if lint.isOpen, styler.presentation != .preview, !zen.hidesChrome {
                WritingCheckPanel(check: lint, settings: settings)
            }
            if let ai, ai.showsRelated, !zen.hidesChrome {
                RelatedPanel(ai: ai, theme: styler.theme) { passage in
                    panes?.openDocument(passage.documentId, Int(passage.charStart))
                }
            }
            if let ai, ai.showsAssist, !zen.hidesChrome {
                AssistPanel(ai: ai, settings: settings, suggest: { chrome.suggestAlternatives?() })
            }
            if let ai, let review = ai.labReview, review.pass != .metaphors, !zen.hidesChrome {
                FindingsPanel(ai: ai, review: review, theme: styler.theme)
            }
            if showsOverflow, let overflow, !zen.hidesChrome {
                OverflowPanel(model: overflow, theme: styler.theme, close: {
                    showsOverflow = false
                    chrome.focusText()
                }, onFocus: chrome.noteOverflowFocused, onDragBegan: { source, text in
                    model.beginOverflowDrag(from: source, text: text)
                }, onDragEnded: model.endOverflowDrag, onMoveIntoDraft: { [chrome] notesRange in
                    guard chrome.currentPresentation().isEditable, model.isEditable else { return }
                    // Insert at the caret; a selection left in the draft is not replaced.
                    let caret = chrome.seam?.selectedRange.location ?? (model.storage.markdown as NSString).length
                    let range = NSRange(location: caret, length: 0)
                    Task {
                        await model.moveFromOverflow(overflow, notesRange: notesRange, into: range)
                        overflow.refresh()
                    }
                })
            }
            if showsComments, !zen.hidesChrome {
                CommentsPanel(
                    comments: comments, theme: styler.theme,
                    jump: { [chrome] range in chrome.jump(to: range) },
                    close: { showsComments = false })
            }
            if chrome.notes.isVisible(settings), !zen.hidesChrome {
                notesPanel(storage: paneStorage(model), theme: styler.theme)
            }
            if let history, historyView != nil, !zen.hidesChrome {
                HistoryPanel(
                    history: history, settings: settings, theme: styler.theme, view: $historyView,
                    openReview: { chrome.review?.openReview() })
            }
            if settings.showOutline, !zen.hidesChrome {
                OutlinePanel(
                    storage: paneStorage(model),
                    theme: styler.theme,
                    jump: { [chrome] heading in chrome.jump(toHeading: heading) },
                    close: { [settings] in settings.toggleOutline() }
                )
            }
        }
    }

    private func notesPanel(storage: RectoTextStorage, theme: RectoEditorTheme) -> some View {
        NotesPanel(
            storage: storage, theme: theme, settings: settings,
            goTo: { [chrome] flag in chrome.goTo(flag) },
            resolve: { [chrome] flag in chrome.resolve(flag) },
            close: { [chrome, settings] in
                chrome.notes.setOpen(false, settings)
                chrome.focusText()
            })
    }

    private func toolbar(_ styler: MarkdownStyler) -> some View {
        HStack(spacing: 0) {
            TopFormatToolbar(
                theme: styler.theme,
                presentation: styler.presentation,
                actions: chrome.formatToolbarActions
            )
            if settings.aiEnabled, let ai {
                Menu {
                    ForEach(AIController.trimPresets, id: \.target) { preset in
                        Button(preset.label) { ai.trim(target: preset.target) }
                    }
                    Divider()
                    ForEach(AIController.ReviewPass.allCases, id: \.self) { pass in
                        Button(pass.label) { ai.review(pass) }
                    }
                } label: { Image(systemName: "flask") }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .foregroundStyle(Color(nsColor: styler.theme.ink3))
                .disabled(ai.labState != .idle)
                .help("Review or shorten the draft").accessibilityLabel("Review or shorten the draft")
            }
            Button { showsOverflow.toggle() } label: {
                Image(systemName: "tray.full")
            }
            .buttonStyle(.plain).focusable(false)
            .foregroundStyle(Color(nsColor: styler.theme.ink3))
            .padding(.horizontal, 12)
            .help("Overflow").accessibilityLabel("Overflow")
        }
    }

    private func statusBar(_ model: CloudDocumentModel, _ styler: MarkdownStyler) -> some View {
        EditorStatusBar(
            presentation: styler.presentation,
            isEditable: model.isEditable,
            wordCount: wordCount,
            settings: settings,
            theme: styler.theme,
            stats: .shared,
            onOpenGoalConfig: { [chrome] in GoalConfigController.shared.open(over: chrome.window) },
            vimController: vim.controller,
            lint: lint,
            zen: zen,
            onToggleZen: chrome.toggleZen,
            onSelect: choose
        ) {
            DocumentCloudStatus(
                model: model, store: registry.store, webOrigin: webOrigin, theme: styler.theme,
                isOffline: isOffline, openInWeb: openInWeb)
        }
    }

    private func closeReview() {
        review?.stop()
        review = nil
    }

    private func open() async {
        closeReview()
        if let documents = panes?.documents {
            await openShared(documents)
            return
        }
        await model?.close()
        model = nil
        openingError = nil
        do {
            let opened = try await CloudDocumentModel.open(
                localId: localId,
                registry: registry,
                waitForEditableHolder: true
            )
            if Task.isCancelled {
                await opened.close()
                return
            }
            model = opened
        } catch is CancellationError {
        } catch {
            openingError = writerMessage(
                error, otherwise: "Recto couldn’t read this document on this Mac. Try again.")
        }
    }

    /// Through the window's shared documents, so a second pane on this
    /// document mirrors the first instead of queuing behind it.
    private func openShared(_ documents: PaneDocuments) async {
        if let model {
            await documents.release(model.localId, storage: storage)
            self.model = nil
            storage = nil
        }
        openingError = nil
        do {
            let (opened, paneStorage) = try await documents.acquire(localId, registry: registry)
            if Task.isCancelled {
                await documents.release(localId, storage: paneStorage)
                return
            }
            storage = paneStorage
            model = opened
        } catch is CancellationError {
        } catch {
            openingError = writerMessage(
                error, otherwise: "Recto couldn’t read this document on this Mac. Try again.")
        }
    }

    /// The web's `handleCheckpoint`: name it, then tag the current node.
    private func checkpoint(_ model: CloudDocumentModel) {
        guard let label = TextPrompt.askVersionName() else { return }
        let tagger = history ?? DocumentHistoryModel(document: model)
        tagger.followVersions(chrome.cloud)
        Task {
            if !(await tagger.tagCurrent(label: label.isEmpty ? "Version" : label)), let message = tagger.errorMessage {
                ExportController.presentError("Couldn't save the version.", message)
            }
            if tagger !== history { tagger.stop() }
        }
    }

    private func openInWeb(convexId: String?) {
        guard let origin = webOrigin, let convexId,
              let url = DocumentLink.webURL(origin: origin, convexId: convexId)
        else { return }
        NSWorkspace.shared.open(url)
    }
}

private struct OpenInWebButton: View {
    let enabled: Bool
    let help: String
    let theme: RectoEditorTheme
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "globe")
                .font(.system(size: 12))
                .frame(width: 24, height: 24)
                .foregroundStyle(Color(nsColor: theme.ink3))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusable(false)
        .disabled(!enabled)
        .help(help)
        .accessibilityLabel("Open in web app")
    }
}

/// The document changes a synced host reacts to, as one modifier so the host's
/// body stays within what the type checker will take.
private struct DocumentChanges: ViewModifier {
    enum Change {
        case convexId(String?)
        case title(String)
        case head
        case historyView(HistoryView?)
        case activated
        case opened
    }

    let model: CloudDocumentModel
    let react: (Change) -> Void
    let panesActive: Bool?
    let historyView: HistoryView?

    func body(content: Content) -> some View {
        content
            .onChange(of: model.state.convexId) { _, id in react(.convexId(id)) }
            .onChange(of: model.state.title) { _, title in react(.title(title)) }
            .onChange(of: model.state.head) { react(.head) }
            .onChange(of: historyView) { _, view in react(.historyView(view)) }
            .onChange(of: panesActive) { _, active in if active == true { react(.activated) } }
            .onAppear { react(.opened) }
    }
}

/// The document's sync and edit problems, above the page. Its own view so the
/// state it reads, which the session replaces after every commit, re-renders
/// this strip and not the whole document view.
private struct DocumentBanner: View {
    let model: CloudDocumentModel

    var body: some View {
        if model.state.syncState == .diverged {
            divergenceBanner(model)
        } else if let block = model.state.syncBlock {
            blockedBanner(block)
        } else if let error = model.editError {
            statusBanner(error, color: .red)
        } else if model.state.syncState == .failed {
            statusBanner("Your latest changes aren’t synced yet. They’re safe on this Mac, and Recto keeps trying.", color: .orange)
        }
    }

    private func divergenceBanner(_ model: CloudDocumentModel) -> some View {
        HStack {
            message(
                "This document changed in another window or device. Both versions are safe.", problem: model.editError)
            Button("Keep this Mac’s version") {
                Task { await model.keepLocalBranch() }
            }
            Button("Use the other version") {
                Task { await model.keepRemoteBranch() }
            }
        }
        .padding(10)
        .background(.orange.opacity(0.18))
    }

    private func blockedBanner(_ block: SyncBlock) -> some View {
        HStack {
            message(block.writerMessage, problem: model.editError)
            Button("Export a copy…") {
                ExportController.exportMarkdown(
                    markdown: model.storage.markdown, title: model.state.title, window: nil)
            }
        }
        .padding(10)
        .background(.orange.opacity(0.18))
    }

    private func message(_ text: String, problem: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text)
            if let problem { Text(problem).fontWeight(.semibold) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    private func statusBanner(_ message: String, color: Color) -> some View {
        Text(message)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(10)
            .background(color.opacity(0.16))
            .textSelection(.enabled)
    }
}

extension SyncBlock {
    var writerMessage: String {
        switch self {
        case .tooLarge:
            "This document is too large to sync. Make it shorter and Recto syncs it again. Your text is safe on this Mac."
        case .documentDeleted:
            "This document was deleted in another window or device, so its changes can’t sync. Your version is still on this Mac."
        case .unsendable:
            "Recto can’t sync a change in this document. Your text is safe on this Mac."
        }
    }
}

/// The status bar's web and sync slots, scoped like ``DocumentBanner``.
private struct DocumentCloudStatus: View {
    let model: CloudDocumentModel
    let store: RectoStore
    let webOrigin: URL?
    let theme: RectoEditorTheme
    let isOffline: Bool
    let openInWeb: (String?) -> Void

    var body: some View {
        HStack(spacing: 8) {
            OpenInWebButton(
                enabled: WebHandoff.isEnabled(convexId: model.state.convexId, webOrigin: webOrigin),
                help: WebHandoff.disabledReason(convexId: model.state.convexId, webOrigin: webOrigin),
                theme: theme
            ) {
                openInWeb(model.state.convexId)
            }
            SyncIndicator(
                state: isSaving ? wait.shown(model.state.syncState, lastSettled: lastSettled) : model.state.syncState,
                pendingCount: wait == .slow ? pendingCount : 0,
                theme: theme,
                isBlocked: model.state.syncBlock != nil,
                isOffline: isOffline
            )
        }
        .onReceive(model.pendingEditCounts) { pendingCount = $0 }
        .onChange(of: isSaving ? nil : model.state.syncState, initial: true) { _, settled in
            if let settled { lastSettled = settled }
        }
        .task(id: isSaving) {
            wait = .brief
            guard isSaving else { return }
            try? await Task.sleep(for: Self.savingDelay)
            guard !Task.isCancelled else { return }
            wait = .slow
            var progress = SaveProgress(now: .now)
            while !Task.isCancelled {
                let document = try? await store.document(localId: model.localId)
                guard !Task.isCancelled else { return }
                wait = progress.wait(acceptedAt: document?.serverBodySeenAt, now: .now)
                try? await Task.sleep(for: Self.savingDelay)
            }
        }
    }

    /// Every keystroke saves and syncs within a moment, so an honest label
    /// flips Saving ↔ Saved several times a second while the writer types.
    /// "Saving" shows only once a save has taken this long; failures and
    /// divergence still show at once.
    static let savingDelay: Duration = .seconds(1)

    @State private var wait = SaveWait.brief
    @State private var lastSettled = SyncState.synced
    @State private var pendingCount = 0

    private var isSaving: Bool {
        guard pendingCount == 0 else { return true }
        switch model.state.syncState {
        case .pending, .syncing: return true
        case .synced, .failed, .diverged: return false
        }
    }
}

/// The window title, scoped like ``DocumentBanner``.
private struct DocumentNavigationTitle: ViewModifier {
    let model: CloudDocumentModel

    func body(content: Content) -> some View {
        content.navigationTitle(model.state.title)
    }
}
