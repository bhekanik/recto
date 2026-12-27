/// The palette's sections, in the web's `SECTION_ORDER`, plus Format, which
/// is native only: the web formats from its toolbar and Milkdown's chords,
/// the Mac from the palette too.
enum CommandSection: String, CaseIterable, Sendable {
    case documents = "Documents"
    case modes = "Writing view"
    case format = "Format"
    case panes = "Side by side"
    case navigate = "Find your way"
    case history = "History"
    case review = "Notes and review"
    case ai = "Assist"
    case copyExport = "Copy and export"
    case view = "Display"
    case theme = "Colours"
}

/// One entry of `lib/keyboard/actions.ts`: same id, label, aliases and
/// section; the shortcut is the web's mac hint written with macOS glyphs
/// (`Ctrl+⇧+R` → `⌃⇧R`), empty when the web has none.
struct CommandAction: Identifiable, Equatable, Sendable {
    let id: String
    let label: String
    let section: CommandSection
    let aliases: [String]
    let shortcut: String
    var toggle: ToggleLabels?

    struct ToggleLabels: Equatable, Sendable {
        let whenOff: String
        let whenOn: String
    }

    func title(isOn: Bool?) -> String {
        guard let toggle, let isOn else { return label }
        return isOn ? toggle.whenOn : toggle.whenOff
    }
}

/// The native subset of the web's `ACTIONS`: every action the Mac app can
/// carry out today, nothing stubbed. Add an entry when the capability lands,
/// with the web's id and label verbatim.
enum CommandRegistry {
    static let actions: [CommandAction] = [
        CommandAction(id: "new-document", label: "New document", section: .documents,
                      aliases: ["write", "blank", "create", "add"], shortcut: "⌘N"),
        CommandAction(id: "rename-document", label: "Rename document…", section: .documents,
                      aliases: ["title", "name"], shortcut: ""),
        CommandAction(id: "delete-document", label: "Delete document…", section: .documents,
                      aliases: ["remove", "trash", "bin"], shortcut: ""),
        CommandAction(id: "open-in-web", label: "Open in web app", section: .documents,
                      aliases: ["browser", "website"], shortcut: ""),
        CommandAction(id: "mode-rich", label: "Write in rich text", section: .modes,
                      aliases: ["formatted", "mode", "view", "switch", "wysiwyg", "rich"], shortcut: "⌃⇧R"),
        CommandAction(id: "mode-raw", label: "Write in Markdown", section: .modes,
                      aliases: ["mode", "view", "switch", "plain text", "markdown", "source", "raw"], shortcut: "⌃⇧M"),
        CommandAction(id: "mode-vim", label: "Write in Vim", section: .modes,
                      aliases: ["mode", "view", "switch", "keyboard", "modal"], shortcut: "⌃⇧V"),
        CommandAction(id: "mode-preview", label: "Preview", section: .modes,
                      aliases: ["mode", "view", "switch", "read", "rendered", "pv"], shortcut: "⌃⇧P"),
        CommandAction(id: "cycle-next", label: "Next writing view", section: .modes,
                      aliases: ["cycle mode forward"], shortcut: "⌃⇧]"),
        CommandAction(id: "cycle-prev", label: "Previous writing view", section: .modes,
                      aliases: ["cycle mode backward"], shortcut: "⌃⇧["),
    ] + formatActions + [
        CommandAction(id: "split-v", label: "Open side by side", section: .panes,
                      aliases: ["split", "two documents", "compare", "next to", "column", "right", "split pane — vertical"], shortcut: "⌘\\"),
        CommandAction(id: "split-h", label: "Open one above the other", section: .panes,
                      aliases: ["split", "stack", "row", "below", "split pane — horizontal"], shortcut: "⌘⇧\\"),
        CommandAction(id: "close-pane", label: "Close this side", section: .panes,
                      aliases: ["split", "pane", "close"], shortcut: "⌃⇧W"),
        CommandAction(id: "focus-next", label: "Go to the next side", section: .panes,
                      aliases: ["split", "pane", "focus next pane"], shortcut: ""),
        CommandAction(id: "focus-prev", label: "Go to the previous side", section: .panes,
                      aliases: ["split", "pane", "focus previous pane"], shortcut: ""),
        CommandAction(id: "focus-left", label: "Go to the pane to the left", section: .panes, aliases: ["focus left"], shortcut: "⌃⇧←"),
        CommandAction(id: "focus-right", label: "Go to the pane to the right", section: .panes, aliases: ["focus right"], shortcut: "⌃⇧→"),
        CommandAction(id: "focus-up", label: "Go to the pane above", section: .panes, aliases: ["focus up"], shortcut: "⌃⇧↑"),
        CommandAction(id: "focus-down", label: "Go to the pane below", section: .panes, aliases: ["focus down"], shortcut: "⌃⇧↓"),
        CommandAction(id: "go-to-heading", label: "Go to heading…", section: .navigate,
                      aliases: ["outline", "jump", "heading", "section", "toc"], shortcut: "⌃⇧O"),
        CommandAction(id: "toggle-outline", label: "Outline", section: .navigate,
                      aliases: ["headings", "structure", "outline", "table of contents", "toc", "sidebar", "toggle outline panel"], shortcut: "",
                      toggle: .init(whenOff: "Show outline", whenOn: "Hide outline")),
        CommandAction(id: "checkpoint", label: "Save a version…", section: .history,
                      aliases: ["version", "checkpoint", "name", "tag", "save", "snapshot", "create version / checkpoint"], shortcut: "⌘S"),
        CommandAction(id: "undo-tree", label: "Show all edits", section: .history,
                      aliases: ["undo tree", "timeline", "history", "branches", "open undo-tree visualizer"], shortcut: "⌃⇧U"),
        CommandAction(id: "version-history", label: "Show version history", section: .history,
                      aliases: ["restore", "older", "versions", "open version history"], shortcut: "⌃⇧H"),
        CommandAction(id: "undo", label: "Undo", section: .history,
                      aliases: [], shortcut: "⌘Z"),
        CommandAction(id: "redo", label: "Redo", section: .history,
                      aliases: [], shortcut: "⌘⇧Z"),
        CommandAction(id: "manage-sharing", label: "Share document…", section: .review,
                      aliases: ["people", "link", "share", "invite", "collaborate", "reviewer", "comment access", "manage sharing"], shortcut: ""),
        CommandAction(id: "review-surface", label: "Review suggestions…", section: .review,
                      aliases: ["review", "suggestions", "branches", "accept", "reject", "changes", "feedback"], shortcut: ""),
        CommandAction(id: "toggle-comments", label: "Comments", section: .review,
                      aliases: ["reviewers", "comments", "notes", "feedback", "annotations", "review", "toggle comments panel"], shortcut: "",
                      toggle: .init(whenOff: "Show comments", whenOn: "Hide comments")),
        CommandAction(id: "add-comment", label: "Comment on selection", section: .review,
                      aliases: ["comment", "annotate", "note", "leave a comment", "add comment on selection"], shortcut: ""),
        CommandAction(id: "add-flag", label: "Flag this spot…", section: .review,
                      aliases: ["flag", "tk", "placeholder", "missing", "note", "later", "todo"], shortcut: "⌘⇧X"),
        CommandAction(id: "toggle-overflow", label: "Overflow", section: .review,
                      aliases: ["scraps", "spare", "scratchpad", "notes", "overflow", "spare paragraphs", "toggle overflow"], shortcut: "",
                      toggle: .init(whenOff: "Show Overflow", whenOn: "Hide Overflow")),
        CommandAction(id: "stash-in-overflow", label: "Move selection to Overflow", section: .review,
                      aliases: ["stash", "set aside", "move to overflow", "scratchpad", "cut for later"], shortcut: "⌃⇧X"),
        CommandAction(id: "ghost", label: "Leave selection out, or put it back", section: .review,
                      aliases: ["exclude", "ghost", "dim", "set aside", "hide", "revive", "fade", "maybe cut"], shortcut: "⌃/"),
        CommandAction(id: "alternatives", label: "Try other wordings", section: .review,
                      aliases: ["alternative", "alternatives", "wordings", "synonyms", "other words", "variants", "compare", "alternatives for selection"], shortcut: "⌃⇧A"),
        CommandAction(id: "toggle-notes", label: "Notes", section: .review,
                      aliases: ["notes to self", "notes", "flags", "missing", "todo", "tk", "toggle notes panel"], shortcut: "⌃⇧N",
                      toggle: .init(whenOff: "Show notes", whenOn: "Hide notes")),
        CommandAction(id: "toggle-notes-pin", label: "Keep notes open", section: .review,
                      aliases: ["pin", "keep open", "revision", "notes", "flags", "pin notes panel open"], shortcut: ""),
        CommandAction(id: "ai-alternatives", label: "Suggest wordings", section: .ai,
                      aliases: ["suggest", "wordings", "synonyms", "alternatives", "other words", "ai", "ai alternatives for selection"], shortcut: "⌃⇧G"),
        CommandAction(id: "lab-opening", label: "Review the opening", section: .ai,
                      aliases: ["improve", "feedback", "lab", "opening", "intro", "hook", "first paragraph"], shortcut: ""),
        CommandAction(id: "lab-clarity", label: "Find confusing passages", section: .ai,
                      aliases: ["feedback", "lab", "clarity", "confusing", "unclear", "hard to follow"], shortcut: ""),
        CommandAction(id: "lab-voice", label: "Check voice and phrasing", section: .ai,
                      aliases: ["feedback", "style", "lab", "voice", "tone", "phrasing", "register", "cliche"], shortcut: ""),
        CommandAction(id: "lab-proofread", label: "Proofread", section: .ai,
                      aliases: ["lab", "proofread", "grammar", "spelling", "errors", "typos"], shortcut: ""),
        CommandAction(id: "lab-tone", label: "Check the tone", section: .ai,
                      aliases: ["lab", "tone", "sounds like", "formal", "friendly", "mood"], shortcut: ""),
        CommandAction(id: "lab-metaphors", label: "Find the metaphors", section: .ai,
                      aliases: ["lab", "metaphor", "simile", "imagery", "figurative", "idiom"], shortcut: ""),
        CommandAction(id: "lab-trim-10", label: "Shorten by a tenth", section: .ai,
                      aliases: ["trim", "tighten", "shorten", "cut", "10%", "lab", "lab: slight trim"], shortcut: ""),
        CommandAction(id: "lab-trim-20", label: "Shorten by a fifth", section: .ai,
                      aliases: ["trim", "tighten", "shorten", "cut", "20%", "lab", "lab: tighten more"], shortcut: ""),
        CommandAction(id: "lab-trim-30", label: "Shorten by a third", section: .ai,
                      aliases: ["trim", "tighten", "shorten", "cut", "30%", "lab", "lab: even sharper"], shortcut: ""),
        CommandAction(id: "lab-trim-50", label: "Shorten by half", section: .ai,
                      aliases: ["trim", "halve", "shorten", "cut", "50%", "lab"], shortcut: ""),
        CommandAction(id: "ai-transform", label: "Rewrite selection…", section: .ai,
                      aliases: ["improve", "change tone", "shorten", "rewrite", "tighten", "expand", "fix grammar", "edit", "ai", "transform selection with ai"], shortcut: "⌃⇧I"),
        CommandAction(id: "ai-critique", label: "Review the whole draft", section: .ai,
                      aliases: ["review", "feedback", "ai review", "comments", "critique", "notes", "ai"], shortcut: "⌃⇧J"),
        CommandAction(id: "ai-related", label: "Find related passages", section: .ai,
                      aliases: ["rag", "search drafts", "related", "similar", "ai", "related passages from past drafts"], shortcut: "⌃⇧K"),
        CommandAction(id: "ai-reindex", label: "Refresh related passages", section: .ai,
                      aliases: ["embed", "index", "reindex", "rag", "ai", "re-index this draft for search"], shortcut: ""),
        CommandAction(id: "toggle-assist", label: "Assist panel", section: .ai,
                      aliases: ["ai", "suggestions", "help", "OpenRouter key", "recover"], shortcut: "",
                      toggle: .init(whenOff: "Show Assist", whenOn: "Hide Assist")),
        CommandAction(id: "toggle-ai", label: "Assist", section: .ai,
                      aliases: ["artificial intelligence", "assistant", "enable ai", "disable ai", "ai off", "ai on", "toggle ai features"], shortcut: "",
                      toggle: .init(whenOff: "Turn on Assist", whenOn: "Turn off Assist")),
        CommandAction(id: "toggle-transform-mode", label: "Ask before a rewrite is kept", section: .ai,
                      aliases: ["transform mode", "pending", "replace", "confirm", "ai", "toggle ai transform mode (pending/replace)"], shortcut: ""),
        CommandAction(id: "copy-rich", label: "Copy as rich text", section: .copyExport,
                      aliases: ["html", "clipboard"], shortcut: "⌘⇧C"),
        CommandAction(id: "copy-markdown", label: "Copy as Markdown", section: .copyExport,
                      aliases: ["source"], shortcut: "⌘⌥C"),
        CommandAction(id: "export-md", label: "Export Markdown (.md)", section: .copyExport,
                      aliases: ["download", "save as", "file", "download markdown"], shortcut: "⌃⇧E"),
        CommandAction(id: "export-html", label: "Export web page (.html)", section: .copyExport,
                      aliases: ["download", "save as", "file", "rich text", "download html"], shortcut: "⌃⇧E"),
        CommandAction(id: "export-docx", label: "Export Word document (.docx)", section: .copyExport,
                      aliases: ["download", "save as", "file", "download docx", "word"], shortcut: "⌃⇧E"),
        CommandAction(id: "find-replace", label: "Find and replace…", section: .view,
                      aliases: ["search", "replace", "regex", "find"], shortcut: "⌘F"),
        CommandAction(id: "toggle-status", label: "Status bar", section: .view,
                      aliases: ["word count", "toggle word count / status bar"], shortcut: "⌃⇧S",
                      toggle: .init(whenOff: "Show status bar", whenOn: "Hide status bar")),
        CommandAction(id: "toggle-focus", label: "Full-screen writing", section: .view,
                      aliases: ["minimal", "hide everything", "focus", "distraction-free", "zen", "fullscreen", "toggle zen mode"], shortcut: "⌃⇧F",
                      toggle: .init(whenOff: "Write full screen", whenOn: "Leave full screen")),
        CommandAction(id: "toggle-font", label: "Serif typeface", section: .view,
                      aliases: ["reading font", "serif", "sans", "typeface", "font", "toggle body font (sans / serif)"], shortcut: "",
                      toggle: .init(whenOff: "Use a serif typeface", whenOn: "Use a sans-serif typeface")),
        CommandAction(id: "zoom-in", label: "Make text larger", section: .view,
                      aliases: ["increase", "zoom", "zoom in", "bigger text", "larger", "increase text size"], shortcut: ""),
        CommandAction(id: "zoom-out", label: "Make text smaller", section: .view,
                      aliases: ["decrease", "zoom", "zoom out", "smaller text", "decrease text size"], shortcut: ""),
        CommandAction(id: "zoom-reset", label: "Reset text size", section: .view,
                      aliases: ["zoom 100", "default size"], shortcut: ""),
        CommandAction(id: "toggle-spellcheck", label: "Spelling check", section: .view,
                      aliases: ["spellcheck", "typos", "spelling", "squiggles", "toggle spellcheck"], shortcut: "⌘;",
                      toggle: .init(whenOff: "Turn on spelling check", whenOn: "Turn off spelling check")),
        CommandAction(id: "writing-check", label: "Writing check", section: .review,
                      aliases: ["spelling", "grammar", "style", "readability", "grade", "dictionary", "proofread"], shortcut: "⇧⌘;",
                      toggle: .init(whenOff: "Show writing check", whenOn: "Hide writing check")),
        CommandAction(id: "next-issue", label: "Go to the next issue", section: .review,
                      aliases: ["next error", "next suggestion", "fix", "spelling", "grammar", "correct"], shortcut: "⌥⌘;"),
        CommandAction(id: "piece-lang-default", label: "Piece language: use default", section: .view,
                      aliases: ["language", "english", "spelling", "dialect", "variety", "piece"], shortcut: ""),
        CommandAction(id: "piece-lang-british", label: "Piece language: British English", section: .view,
                      aliases: ["language", "uk", "en-gb", "spelling", "dialect", "british"], shortcut: ""),
        CommandAction(id: "piece-lang-american", label: "Piece language: American English", section: .view,
                      aliases: ["language", "us", "en-us", "spelling", "dialect", "american"], shortcut: ""),
        CommandAction(id: "piece-lang-australian", label: "Piece language: Australian English", section: .view,
                      aliases: ["language", "au", "en-au", "spelling", "dialect", "australian"], shortcut: ""),
        CommandAction(id: "piece-lang-canadian", label: "Piece language: Canadian English", section: .view,
                      aliases: ["language", "ca", "en-ca", "spelling", "dialect", "canadian"], shortcut: ""),
        CommandAction(id: "piece-lang-indian", label: "Piece language: Indian English", section: .view,
                      aliases: ["language", "in", "en-in", "spelling", "dialect", "indian"], shortcut: ""),
        CommandAction(id: "default-lang-auto", label: "Default language: automatic", section: .view,
                      aliases: ["default language", "english", "spelling", "dialect", "auto"], shortcut: ""),
        CommandAction(id: "default-lang-british", label: "Default language: British English", section: .view,
                      aliases: ["default language", "uk", "en-gb", "spelling", "dialect", "british"], shortcut: ""),
        CommandAction(id: "default-lang-american", label: "Default language: American English", section: .view,
                      aliases: ["default language", "us", "en-us", "spelling", "dialect", "american"], shortcut: ""),
        CommandAction(id: "default-lang-australian", label: "Default language: Australian English", section: .view,
                      aliases: ["default language", "au", "en-au", "spelling", "dialect", "australian"], shortcut: ""),
        CommandAction(id: "default-lang-canadian", label: "Default language: Canadian English", section: .view,
                      aliases: ["default language", "ca", "en-ca", "spelling", "dialect", "canadian"], shortcut: ""),
        CommandAction(id: "default-lang-indian", label: "Default language: Indian English", section: .view,
                      aliases: ["default language", "in", "en-in", "spelling", "dialect", "indian"], shortcut: ""),
        CommandAction(id: "toggle-lint-passive", label: "Style check: passive voice", section: .view,
                      aliases: ["passive", "lint", "prose", "lint: toggle passive voice"], shortcut: "",
                      toggle: .init(whenOff: "Mark passive voice", whenOn: "Stop marking passive voice")),
        CommandAction(id: "toggle-lint-readability", label: "Style check: hard sentences", section: .view,
                      aliases: ["readability", "hard to read", "lint", "prose", "lint: toggle readability"], shortcut: "",
                      toggle: .init(whenOff: "Mark hard-to-read sentences", whenOn: "Stop marking hard-to-read sentences")),
        CommandAction(id: "toggle-lint-adverb", label: "Style check: adverbs", section: .view,
                      aliases: ["adverb", "lint", "prose", "lint: toggle adverbs"], shortcut: "",
                      toggle: .init(whenOff: "Mark adverbs", whenOn: "Stop marking adverbs")),
        CommandAction(id: "toggle-lint-weasel", label: "Style check: vague words", section: .view,
                      aliases: ["vague", "weasel", "lint", "prose", "lint: toggle weasel words"], shortcut: "",
                      toggle: .init(whenOff: "Mark vague words", whenOn: "Stop marking vague words")),
        CommandAction(id: "toggle-smart-paste", label: "Tidy pasted text", section: .view,
                      aliases: ["formatting", "html", "paste", "clean paste", "word", "google docs", "toggle smart paste (html → markdown)"], shortcut: "",
                      toggle: .init(whenOff: "Turn on tidy paste", whenOn: "Turn off tidy paste")),
        CommandAction(id: "toggle-toolbar", label: "Formatting toolbar", section: .view,
                      aliases: ["toolbar", "bold", "buttons", "top toolbar", "format bar", "toggle formatting toolbar"], shortcut: "",
                      toggle: .init(whenOff: "Show formatting toolbar", whenOn: "Hide formatting toolbar")),
        CommandAction(id: "toggle-typewriter", label: "Typewriter scrolling", section: .view,
                      aliases: ["typewriter", "center line", "scroll", "focus", "toggle typewriter scrolling"], shortcut: "⌃⇧T",
                      toggle: .init(whenOff: "Turn on typewriter scrolling", whenOn: "Turn off typewriter scrolling")),
        CommandAction(id: "toggle-focus-dim", label: "Dim other text", section: .view,
                      aliases: ["focus", "dim", "focus text", "highlight current", "spotlight", "toggle focus dimming"], shortcut: "⌃⇧D",
                      toggle: .init(whenOff: "Turn on text dimming", whenOn: "Turn off text dimming")),
        CommandAction(id: "toggle-focus-blur", label: "Blur other text", section: .view,
                      aliases: ["blur", "typewriter", "focus", "current line", "zen", "toggle focus blur"], shortcut: "⌃⇧B",
                      toggle: .init(whenOff: "Turn on text blur", whenOn: "Turn off text blur")),
        CommandAction(id: "toggle-quiet-chrome", label: "Fade the bars while typing", section: .view,
                      aliases: ["fade", "hide toolbar", "distraction", "quiet", "toggle quiet chrome while typing"], shortcut: "",
                      toggle: .init(whenOff: "Turn on fading bars", whenOn: "Turn off fading bars")),
        CommandAction(id: "cycle-dim-scope", label: "Dimming keeps the paragraph", section: .view,
                      aliases: ["sentence", "paragraph", "scope", "dim scope", "focus scope: sentence / paragraph"], shortcut: "",
                      toggle: .init(whenOff: "Dim all but this paragraph", whenOn: "Dim all but this sentence")),
        CommandAction(id: "edit-email-fields", label: "Edit title and email fields…", section: .view,
                      aliases: ["newsletter", "subject", "preheader", "subtitle", "preview text", "frontmatter"], shortcut: ""),
        CommandAction(id: "toggle-email-preview", label: "Email preview", section: .view,
                      aliases: ["mail", "email", "newsletter", "inbox", "preheader", "subject", "toggle email/inbox preview"], shortcut: "",
                      toggle: .init(whenOff: "Preview as an email", whenOn: "Preview as a document")),
        CommandAction(id: "set-goal", label: "Set a word goal…", section: .view,
                      aliases: ["daily", "target", "goal", "words", "ulysses", "scrivener", "streak"], shortcut: ""),
        CommandAction(id: "toggle-goal-style", label: "Goal as a bar", section: .view,
                      aliases: ["ring", "bar", "goal style", "progress", "toggle goal display (ring / bar)"], shortcut: ""),
        CommandAction(id: "toggle-goal-scope", label: "Goal for the day", section: .view,
                      aliases: ["daily goal", "document goal", "goal scope", "toggle goal scope (document / daily)"], shortcut: ""),
        CommandAction(id: "show-shortcuts", label: "Show keyboard shortcuts", section: .view,
                      aliases: ["keys", "hotkeys", "help", "commands"], shortcut: ""),
        CommandAction(id: "view-source", label: "View source on GitHub", section: .view,
                      aliases: ["code", "repository", "license"], shortcut: ""),
        CommandAction(id: "appearance-system", label: "Match system appearance", section: .theme,
                      aliases: ["mode", "auto", "light", "dark", "system", "os", "prefers-color-scheme"], shortcut: ""),
        CommandAction(id: "appearance-light", label: "Use light appearance", section: .theme,
                      aliases: ["mode", "theme", "light", "paper", "day", "white", "bright"], shortcut: ""),
        CommandAction(id: "appearance-dark", label: "Use dark appearance", section: .theme,
                      aliases: ["mode", "theme", "dark", "night", "twilight"], shortcut: ""),
        CommandAction(id: "theme-twilight", label: "Use Twilight colours", section: .theme,
                      aliases: ["theme", "indigo", "periwinkle", "calm", "appearance", "palette", "colour"], shortcut: ""),
        CommandAction(id: "theme-aurora", label: "Use Aurora colours", section: .theme,
                      aliases: ["theme", "teal", "aqua", "mint", "appearance", "palette", "colour"], shortcut: ""),
        CommandAction(id: "theme-dawn", label: "Use Dawn colours", section: .theme,
                      aliases: ["theme", "rose", "lavender", "appearance", "palette", "colour"], shortcut: ""),
        CommandAction(id: "theme-moonlit", label: "Use Moonlit colours", section: .theme,
                      aliases: ["theme", "silver", "cyan", "minimal", "appearance", "palette", "colour"], shortcut: ""),
    ]

    /// Mac-only commands: what the web does with a click or has no need of —
    /// the sidebar, Settings, the status bar's native toggles — so the whole
    /// app is reachable from the keyboard. Shortcuts are the menu's chords.
    static let nativeActions: [CommandAction] = [
        CommandAction(id: "go-to-documents", label: "Go to document list", section: .documents,
                      aliases: ["sidebar", "library", "files", "notes", "focus"], shortcut: "⌃⌘1"),
        CommandAction(id: "go-to-editor", label: "Go to editor", section: .documents,
                      aliases: ["text", "page", "write", "focus", "type"], shortcut: "⌃⌘2"),
        CommandAction(id: "search-documents", label: "Search documents", section: .documents,
                      aliases: ["find", "filter", "library", "sidebar"], shortcut: "⇧⌘F"),
        CommandAction(id: "toggle-sidebar", label: "Show or hide the document list", section: .documents,
                      aliases: ["library", "document list", "hide", "show", "toggle sidebar"], shortcut: "⌃⌘S"),
        CommandAction(id: "open-settings", label: "Settings…", section: .documents,
                      aliases: ["preferences", "markdown files", "default app"], shortcut: "⌘,"),
        CommandAction(id: "sign-out", label: "Sign out", section: .documents,
                      aliases: ["log out", "account", "switch account"], shortcut: ""),
        CommandAction(id: "toggle-lint", label: "Style check", section: .view,
                      aliases: ["passive voice", "adverbs", "weasel words", "readability", "grammar", "lint", "prose", "suggestions", "style", "toggle prose linter"], shortcut: "",
                      toggle: .init(whenOff: "Turn on style check", whenOn: "Turn off style check")),
        CommandAction(id: "toggle-compact-status", label: "Compact status bar", section: .view,
                      aliases: ["status bar", "display", "aa", "controls", "clutter", "toggle compact status bar"], shortcut: "",
                      toggle: .init(whenOff: "Make the status bar compact", whenOn: "Show every status bar control")),
        CommandAction(id: "toggle-sheet", label: "Page sheet", section: .view,
                      aliases: ["page", "paper", "atmosphere", "flat", "background", "toggle page sheet"], shortcut: "",
                      toggle: .init(whenOff: "Show the page as a sheet", whenOn: "Show the page without a sheet")),
    ]

    /// The formatting toolbar's buttons, in its order, as `format-<id>`: the
    /// web's `FORMAT_ACTIONS`, with Milkdown's chords, which the web uses.
    static let formatActions: [CommandAction] = FormatToolbarAction.all
        .map { action in
            CommandAction(
                id: "format-\(action.id)", label: action.label, section: .format,
                aliases: ["format", "markdown"], shortcut: action.shortcutGlyphs)
        }

    /// The web's actions and the Mac's own, each section's web entries first.
    static let allActions: [CommandAction] = CommandSection.allCases.flatMap { section in
        (actions + nativeActions).filter { $0.section == section }
    }

    /// Chords the Mac's menus add where the web has none.
    static let nativeShortcuts: [String: String] = [
        "zoom-in": "⌘=", "zoom-out": "⌘-", "zoom-reset": "⌘0",
    ]

    @MainActor
    static func title(_ id: String, settings: StudioSettings, editor: EditorHostController?) -> String {
        action(id)?.title(isOn: isOn(id, settings: settings, editor: editor)) ?? id
    }

    /// Whether a setting or panel is on; `nil` for a command that has no state.
    @MainActor
    static func isOn(_ id: String, settings: StudioSettings, editor: EditorHostController?) -> Bool? {
        switch id {
        case "toggle-outline": settings.showOutline
        case "toggle-notes": editor?.notes.isVisible(settings)
        case "toggle-notes-pin": settings.notesPinned
        case "toggle-assist": editor?.ai?.showsAssist()
        case "toggle-ai": settings.aiEnabled
        case "toggle-transform-mode": settings.aiTransformMode == .pending
        case "toggle-status": settings.showStatusBar
        case "toggle-compact-status": settings.compactStatusBar
        case "toggle-toolbar": settings.showToolbar
        case "toggle-sheet": settings.showsSheet
        case "toggle-focus": editor?.zen?.isOn
        case "toggle-font": settings.readingFont == .serif
        case "writing-check": editor?.checker?.isOpen
        case "toggle-spellcheck": settings.spellcheck
        case "toggle-smart-paste": settings.smartPaste
        case "toggle-lint": settings.lint
        case "toggle-lint-passive": settings.lintCategories.contains(.passive)
        case "toggle-lint-readability": settings.lintCategories.contains(.readability)
        case "toggle-lint-adverb": settings.lintCategories.contains(.adverb)
        case "toggle-lint-weasel": settings.lintCategories.contains(.weasel)
        case "toggle-typewriter": settings.typewriter
        case "toggle-focus-dim": settings.focusDim
        case "toggle-focus-blur": settings.focusBlur
        case "toggle-quiet-chrome": settings.quietChrome
        case "cycle-dim-scope": settings.focusDimScope == .paragraph
        case "toggle-email-preview": settings.previewVariant == .email && editor?.currentPresentation() == .preview
        case "toggle-goal-style": settings.goalStyle == .bar
        case "toggle-goal-scope": settings.goalScope == .daily
        default: nil
        }
    }

    /// The chord for a command, as the palette and tooltips print it, or "".
    static func shortcut(for id: String) -> String {
        let chord = action(id)?.shortcut ?? ""
        return chord.isEmpty ? nativeShortcuts[id] ?? "" : chord
    }

    /// A tooltip that teaches the chord: "Bold (⌘B)", or the text alone when
    /// the command has none.
    static func help(_ text: String, command id: String) -> String {
        let chord = shortcut(for: id)
        return chord.isEmpty ? text : "\(text) (\(chord))"
    }

    static func action(_ id: String) -> CommandAction? {
        allActions.first { $0.id == id }
    }

    static func actions(in section: CommandSection) -> [CommandAction] {
        allActions.filter { $0.section == section }
    }
}
