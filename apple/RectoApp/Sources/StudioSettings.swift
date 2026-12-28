import AppKit
import Observation
import RectoCoreJS
import RectoEditor
import RectoHistory
import RectoSync
import SwiftUI

/// The writer's studio knobs, after the web app's `useStudioSettings`: one
/// app-wide value, remembered across documents and launches.
///
/// Anything unreadable falls back to the web's default.
@MainActor
@Observable
final class StudioSettings {
    /// Light/dark axis. `system` follows the OS (web ADR-20). Ordered as the
    /// web's `APPEARANCES`, which is the cycle order of the status-bar control.
    enum Appearance: String, CaseIterable {
        case system, light, dark

        var label: String {
            switch self {
            case .system: "System"
            case .light: "Light"
            case .dark: "Dark"
            }
        }

        /// SF Symbol for the web's lucide `Monitor` / `Sun` / `Moon`.
        var symbol: String {
            switch self {
            case .system: "desktopcomputer"
            case .light: "sun.max"
            case .dark: "moon"
            }
        }

        var next: Appearance {
            let all = Appearance.allCases
            let index = all.firstIndex(of: self) ?? 0
            return all[(index + 1) % all.count]
        }
    }

    enum ResolvedAppearance: Equatable {
        case light, dark
    }

    /// The web's `THEMES`: soft dark palettes, in cycle order. They apply only
    /// while the appearance resolves to dark; light is always Paper (ADR-20).
    enum Palette: String, CaseIterable {
        case twilight, aurora, dawn, moonlit

        var label: String { rawValue.capitalized }

        @MainActor var colors: RectoEditorTheme {
            switch self {
            case .twilight: .twilight
            case .aurora: .aurora
            case .dawn: .dawn
            case .moonlit: .moonlit
            }
        }

        var next: Palette {
            let all = Palette.allCases
            return all[((all.firstIndex(of: self) ?? 0) + 1) % all.count]
        }
    }

    /// The preview presentation's render, `PreviewVariant` in
    /// `settings-schema.ts`: the rendered Markdown, or the inbox chrome around
    /// it. A variant of preview, not a fifth mode (plan 008).
    enum PreviewVariant: String, CaseIterable {
        case rendered, email
    }

    /// How an accepted AI transform lands: shown with Keep / Reject, or applied.
    enum AITransformMode: String {
        case pending, replace
    }

    /// How a compare lays out, `DiffLayout` on the web.
    enum DiffLayout: String {
        case inline
        case sideBySide = "side-by-side"
    }

    enum Key {
        static let appearance = "studio.appearance"
        static let palette = "studio.theme"
        static let readingFont = "studio.readingFont"
        static let smartPaste = "studio.smartPaste"
        static let focusDim = "studio.focusDim"
        static let diffGranularity = "studio.diffGranularity"
        static let aiEnabled = "studio.aiEnabled"
        static let aiTransformMode = "studio.aiTransformMode"
        static let diffLayout = "studio.diffLayout"
        static let focusDimScope = "studio.focusDimScope"
        static let lint = "studio.lint"
        static func lintCategory(_ category: LintCategory) -> String { "studio.lint.\(category.rawValue)" }
        static let previewVariant = "studio.previewVariant"
        static let wordGoalTarget = "studio.wordGoalTarget"
        static let dailyGoalTarget = "studio.dailyGoalTarget"
        static let wordGoalKind = "studio.wordGoalKind"
        static let goalScope = "studio.goalScope"
        static let goalStyle = "studio.goalStyle"
        static let readingScale = "studio.readingScale"
        static let spellcheck = "studio.spellcheck"
        static let typewriter = "studio.typewriter"
        static let showToolbar = "studio.topToolbar"
        static let showStatusBar = "studio.statusBar"
        static let showOutline = "studio.outline"
        static let quietChrome = "studio.quietChrome"
        static let notesPinned = "studio.notesPinned"
        static let showsSheet = "studio.sheet"
        static let compactStatusBar = "studio.compactStatusBar"
        static let focusBlur = "studio.focusBlur"
        static let englishVariety = "studio.englishVariety"
        static let readingAudience = "studio.readingAudience"
        static let dictionary = "studio.dictionary"
        static let checksOff = "studio.checksOff"
    }

    /// The web's zoom steps: `READING_SCALE_MIN/MAX/STEP` in `settings-schema.ts`.
    static let readingScaleMin = 0.8
    static let readingScaleMax = 2.0
    static let readingScaleStep = 0.1
    static let readingScaleDefault = 1.0

    /// Created from `RectoApp`'s stored properties, which run before
    /// `NSApplication.shared` exists, so nothing here can observe the app yet;
    /// each window root arms that through ``followApplicationAppearance()``.
    static let shared = StudioSettings()

    var appearance: Appearance {
        didSet { defaults.set(appearance.rawValue, forKey: Key.appearance) }
    }

    var palette: Palette {
        didSet { storeSynced(palette.rawValue, key: Key.palette) }
    }

    /// Serif by default on the Mac, unlike the web's sans: Source Serif 4 is
    /// what the native editor was designed around, and changing a writer's
    /// face on update is not this setting's job.
    var readingFont: ReadingFont {
        didSet { storeSynced(readingFont.rawValue, key: Key.readingFont) }
    }

    /// AI is opt-in, off until the writer turns it on and accepts the notice.
    var aiEnabled: Bool {
        didSet { storeSynced(aiEnabled, key: Key.aiEnabled) }
    }

    var aiTransformMode: AITransformMode {
        didSet { storeSynced(aiTransformMode.rawValue, key: Key.aiTransformMode) }
    }

    /// Compare splits by word or by line.
    var diffGranularity: DiffGranularity {
        didSet { storeSynced(diffGranularity.rawValue, key: Key.diffGranularity) }
    }

    var diffLayout: DiffLayout {
        didSet { storeSynced(diffLayout.rawValue, key: Key.diffLayout) }
    }

    /// Dim everything but the sentence or paragraph being written (plan 003).
    var focusDim: Bool {
        didSet { storeSynced(focusDim, key: Key.focusDim) }
    }

    var focusDimScope: FocusDimScope {
        didSet { storeSynced(focusDimScope.rawValue, key: Key.focusDimScope) }
    }

    /// The prose linter's master switch; off until the writer wants it (plan 004).
    var lint: Bool {
        didSet { storeSynced(lint, key: Key.lint) }
    }

    /// Per-category switches, all on, so turning the linter on shows everything.
    private(set) var lintCategories: Set<LintCategory> {
        didSet {
            if sync != nil || applying {
                syncedSettingChanged()
                return
            }
            for category in LintCategory.allCases {
                defaults.set(lintCategories.contains(category), forKey: Key.lintCategory(category))
            }
        }
    }

    /// Rich paste turns HTML (Word, Docs, the web) into Markdown (plan 007).
    var smartPaste: Bool {
        didSet { storeSynced(smartPaste, key: Key.smartPaste) }
    }

    var previewVariant: PreviewVariant {
        didSet { storeSynced(previewVariant.rawValue, key: Key.previewVariant) }
    }

    /// Per-document word goal. 0 = no goal, which hides the widget.
    private(set) var wordGoalTarget: Int {
        didSet { storeSynced(wordGoalTarget, key: Key.wordGoalTarget) }
    }

    /// Daily word goal. 0 = no daily goal.
    private(set) var dailyGoalTarget: Int {
        didSet { storeSynced(dailyGoalTarget, key: Key.dailyGoalTarget) }
    }

    /// Direction of both goals.
    var wordGoalKind: GoalKind {
        didSet { storeSynced(wordGoalKind.rawValue, key: Key.wordGoalKind) }
    }

    var goalScope: GoalScope {
        didSet { storeSynced(goalScope.rawValue, key: Key.goalScope) }
    }

    var goalStyle: GoalStyle {
        didSet { storeSynced(goalStyle.rawValue, key: Key.goalStyle) }
    }

    /// Text-zoom multiplier for the reading column, 0.8…2.0.
    private(set) var readingScale: Double {
        didSet { defaults.set(readingScale, forKey: Key.readingScale) }
    }

    var englishVariety: WritingPreferences.Variety {
        didSet { storeSynced(englishVariety.rawValue, key: Key.englishVariety) }
    }

    var readingAudience: WritingPreferences.Audience {
        didSet { storeSynced(readingAudience.rawValue, key: Key.readingAudience) }
    }

    var dictionary: [String] {
        didSet { storeSynced(dictionary, key: Key.dictionary) }
    }

    var checksOff: [String] {
        didSet { storeSynced(checksOff, key: Key.checksOff) }
    }

    var spellcheck: Bool {
        didSet { storeSynced(spellcheck, key: Key.spellcheck) }
    }

    var typewriter: Bool {
        didSet { storeSynced(typewriter, key: Key.typewriter) }
    }

    var showToolbar: Bool {
        didSet { defaults.set(showToolbar, forKey: Key.showToolbar) }
    }

    var showStatusBar: Bool {
        didSet { defaults.set(showStatusBar, forKey: Key.showStatusBar) }
    }

    /// The web's outline panel ships hidden (`outlineOpen` in
    /// `settings-schema.ts`).
    var showOutline: Bool {
        didSet { defaults.set(showOutline, forKey: Key.showOutline) }
    }

    /// The toolbar and status bar fade while the writer types and come back
    /// when the pointer moves.
    var quietChrome: Bool {
        didSet { storeSynced(quietChrome, key: Key.quietChrome) }
    }

    /// The notes (writing flags) panel stays open through Go to and document
    /// switches, for a revision pass. The web's `notesPinned`; off by default.
    var notesPinned: Bool {
        didSet { defaults.set(notesPinned, forKey: Key.notesPinned) }
    }

    /// The writing column as a sheet on the palette's atmosphere (design
    /// §2's signature), or the sheet colour edge to edge. Native only; off by
    /// default: the writer preferred the flat page to a card with a shadow.
    var showsSheet: Bool {
        didSet { defaults.set(showsSheet, forKey: Key.showsSheet) }
    }

    /// The status bar with the display controls behind one Display button, rather
    /// than lined up along it. Native only; on by default.
    var compactStatusBar: Bool {
        didSet { defaults.set(compactStatusBar, forKey: Key.compactStatusBar) }
    }

    /// Focus blur: the caret's line sharp and centred, every other line
    /// blurred more the further away it is. Brings typewriter scrolling with
    /// it while on.
    var focusBlur: Bool {
        didSet { storeSynced(focusBlur, key: Key.focusBlur) }
    }

    /// What the OS is showing right now; only consulted while `appearance` is
    /// `.system`.
    private(set) var systemAppearance: ResolvedAppearance

    @ObservationIgnored private var sync: StudioSettingsSync?
    @ObservationIgnored private var applying = false
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let readSystemAppearance: @MainActor () -> ResolvedAppearance
    @ObservationIgnored private var appearanceObservation: NSKeyValueObservation?

    /// - Parameter systemAppearance: Where "what is the OS showing" comes from.
    ///   Injected so a test can flip it without touching the machine.
    init(
        defaults: UserDefaults = .standard,
        systemAppearance: @escaping @MainActor () -> ResolvedAppearance = StudioSettings.applicationAppearance
    ) {
        self.defaults = defaults
        readSystemAppearance = systemAppearance
        self.systemAppearance = systemAppearance()
        appearance = defaults.string(forKey: Key.appearance).flatMap(Appearance.init(rawValue:)) ?? .system
        palette = defaults.string(forKey: Key.palette).flatMap(Palette.init(rawValue:)) ?? .twilight
        readingFont = defaults.string(forKey: Key.readingFont).flatMap(ReadingFont.init(rawValue:)) ?? .serif
        smartPaste = defaults.object(forKey: Key.smartPaste) as? Bool ?? true
        focusDim = defaults.object(forKey: Key.focusDim) as? Bool ?? false
        aiEnabled = defaults.object(forKey: Key.aiEnabled) as? Bool ?? false
        aiTransformMode = defaults.string(forKey: Key.aiTransformMode).flatMap(AITransformMode.init(rawValue:)) ?? .pending
        diffGranularity = defaults.string(forKey: Key.diffGranularity).flatMap(DiffGranularity.init(rawValue:)) ?? .word
        diffLayout = defaults.string(forKey: Key.diffLayout).flatMap(DiffLayout.init(rawValue:)) ?? .inline
        focusDimScope = defaults.string(forKey: Key.focusDimScope).flatMap(FocusDimScope.init(rawValue:)) ?? .sentence
        lint = defaults.object(forKey: Key.lint) as? Bool ?? false
        lintCategories = Set(LintCategory.allCases.filter {
            defaults.object(forKey: Key.lintCategory($0)) as? Bool ?? true
        })
        previewVariant = defaults.string(forKey: Key.previewVariant)
            .flatMap(PreviewVariant.init(rawValue:)) ?? .rendered
        wordGoalTarget = (defaults.object(forKey: Key.wordGoalTarget) as? NSNumber)
            .map { WritingGoals.clampTarget($0.doubleValue) } ?? 0
        dailyGoalTarget = (defaults.object(forKey: Key.dailyGoalTarget) as? NSNumber)
            .map { WritingGoals.clampTarget($0.doubleValue) } ?? 0
        wordGoalKind = defaults.string(forKey: Key.wordGoalKind).flatMap(GoalKind.init(rawValue:)) ?? .atLeast
        goalScope = defaults.string(forKey: Key.goalScope).flatMap(GoalScope.init(rawValue:)) ?? .document
        goalStyle = defaults.string(forKey: Key.goalStyle).flatMap(GoalStyle.init(rawValue:)) ?? .ring
        readingScale = (defaults.object(forKey: Key.readingScale) as? Double)
            .map(Self.clampScale) ?? Self.readingScaleDefault
        englishVariety = defaults.string(forKey: Key.englishVariety)
            .flatMap(WritingPreferences.Variety.init(rawValue:)) ?? .auto
        readingAudience = defaults.string(forKey: Key.readingAudience)
            .flatMap(WritingPreferences.Audience.init(rawValue:)) ?? .general
        dictionary = WritingPreferences.clean(defaults.stringArray(forKey: Key.dictionary) ?? [], dictionary: true)
        checksOff = WritingPreferences.clean(defaults.stringArray(forKey: Key.checksOff) ?? [], dictionary: false)
        // Off until asked for: no squiggles while drafting, ⌘; for a checking pass.
        spellcheck = defaults.object(forKey: Key.spellcheck) as? Bool ?? false
        typewriter = defaults.object(forKey: Key.typewriter) as? Bool ?? false
        showToolbar = defaults.object(forKey: Key.showToolbar) as? Bool ?? true
        showStatusBar = defaults.object(forKey: Key.showStatusBar) as? Bool ?? true
        showOutline = defaults.object(forKey: Key.showOutline) as? Bool ?? false
        quietChrome = defaults.object(forKey: Key.quietChrome) as? Bool ?? true
        notesPinned = defaults.object(forKey: Key.notesPinned) as? Bool ?? false
        showsSheet = defaults.object(forKey: Key.showsSheet) as? Bool ?? false
        compactStatusBar = defaults.object(forKey: Key.compactStatusBar) as? Bool ?? true
        focusBlur = defaults.object(forKey: Key.focusBlur) as? Bool ?? false
    }

    // MARK: - Appearance

    var resolvedAppearance: ResolvedAppearance {
        switch appearance {
        case .system: systemAppearance
        case .light: .light
        case .dark: .dark
        }
    }

    var theme: RectoEditorTheme {
        resolvedAppearance == .dark ? palette.colors : .paper
    }

    /// `THEMES.find(...).label` on the web; Paper while light, like the web's
    /// status bar reports.
    var themeLabel: String {
        resolvedAppearance == .dark ? palette.label : "Paper"
    }

    /// The dark palettes only exist while dark, so the control does nothing in light.
    var canCyclePalette: Bool { resolvedAppearance == .dark }

    func cyclePalette() {
        guard canCyclePalette else { return }
        palette = palette.next
    }

    /// For `.preferredColorScheme` at each window's root, so the chrome follows
    /// the editor. `nil` leaves the window on the OS setting.
    var preferredColorScheme: ColorScheme? {
        switch appearance {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }

    func cycleAppearance() {
        appearance = appearance.next
    }

    /// Re-read the OS appearance. The shared instance calls this from KVO; a
    /// test calls it after changing what its provider answers.
    func refreshSystemAppearance() {
        let current = readSystemAppearance()
        guard current != systemAppearance else { return }
        systemAppearance = current
    }

    /// The application's effective appearance, which tracks the OS as long as
    /// no window forces its own — which is why the roots use
    /// `.preferredColorScheme` rather than `NSApp.appearance`.
    static func applicationAppearance() -> ResolvedAppearance {
        let appearance = NSApp?.effectiveAppearance ?? NSAppearance.currentDrawing()
        return appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? .dark : .light
    }

    /// Start tracking the OS appearance through `NSApp.effectiveAppearance`.
    /// Idempotent, and a no-op until the application object exists, so a root
    /// view can call it on every appearance. Also re-reads the OS at once: the
    /// value taken at init may predate the application.
    func followApplicationAppearance() {
        guard appearanceObservation == nil, let application = NSApp else { return }
        appearanceObservation = application.observe(\.effectiveAppearance) { [weak self] _, _ in
            MainActor.assumeIsolated { self?.refreshSystemAppearance() }
        }
        refreshSystemAppearance()
    }

    var isFollowingApplicationAppearance: Bool { appearanceObservation != nil }

    // MARK: - Text size

    var zoomPercent: Int { Int((readingScale * 100).rounded()) }
    var canZoomIn: Bool { readingScale < Self.readingScaleMax }
    var canZoomOut: Bool { readingScale > Self.readingScaleMin }

    func zoomIn() {
        readingScale = Self.clampScale(readingScale + Self.readingScaleStep)
    }

    func zoomOut() {
        readingScale = Self.clampScale(readingScale - Self.readingScaleStep)
    }

    func zoomReset() {
        readingScale = Self.readingScaleDefault
    }

    /// The Settings slider's setter: any value, clamped like a zoom step.
    func setReadingScale(_ value: Double) {
        readingScale = Self.clampScale(value)
    }

    /// `clampScale` in `settings-schema.ts`: clamp, then round to two places so
    /// the displayed percentage never shows float drift.
    static func clampScale(_ value: Double) -> Double {
        guard value.isFinite else { return readingScaleDefault }
        let clamped = min(readingScaleMax, max(readingScaleMin, value))
        return (clamped * 100).rounded() / 100
    }

    // MARK: - Toggles

    func toggleSpellcheck() { spellcheck.toggle() }
    func toggleReadingFont() { readingFont = readingFont == .serif ? .sans : .serif }
    func toggleSmartPaste() { smartPaste.toggle() }
    func toggleFocusDim() { focusDim.toggle() }
    func toggleAITransformMode() { aiTransformMode = aiTransformMode == .pending ? .replace : .pending }
    func toggleDiffGranularity() { diffGranularity = diffGranularity == .word ? .line : .word }
    func toggleDiffLayout() { diffLayout = diffLayout == .inline ? .sideBySide : .inline }
    func cycleFocusDimScope() { focusDimScope = focusDimScope == .sentence ? .paragraph : .sentence }
    func toggleLint() { lint.toggle() }

    func toggleLintCategory(_ category: LintCategory) {
        if lintCategories.contains(category) {
            lintCategories.remove(category)
        } else {
            lintCategories.insert(category)
        }
    }
    func togglePreviewVariant() { previewVariant = previewVariant == .email ? .rendered : .email }
    func toggleGoalStyle() { goalStyle = goalStyle.next }
    func toggleGoalScope() { goalScope = goalScope.next }

    /// `clampGoalTarget`: a typed goal can never persist negative or fractional.
    func setWordGoalTarget(_ value: Double) { wordGoalTarget = WritingGoals.clampTarget(value) }
    func setDailyGoalTarget(_ value: Double) { dailyGoalTarget = WritingGoals.clampTarget(value) }
    func toggleTypewriter() { typewriter.toggle() }
    func toggleToolbar() { showToolbar.toggle() }
    func toggleStatusBar() { showStatusBar.toggle() }
    func toggleOutline() { showOutline.toggle() }
    func toggleQuietChrome() { quietChrome.toggle() }
    func toggleNotesPinned() { notesPinned.toggle() }
    func toggleSheet() { showsSheet.toggle() }
    func toggleCompactStatusBar() { compactStatusBar.toggle() }
    func toggleFocusBlur() { focusBlur.toggle() }

    // MARK: - Styler

    /// The editor's rendering for one document at the current settings.
    func styler(presentation: Presentation) -> MarkdownStyler {
        MarkdownStyler(
            presentation: presentation,
            theme: theme,
            typography: .forPresentation(presentation, scale: readingScale, readingFont: readingFont),
            readingFont: readingFont,
            spellChecking: false,
            undo: .external,
            convertsPastedHTML: smartPaste,
            showsSheet: showsSheet
        )
    }
}

extension StudioSettings {
    private func storeSynced(_ value: Any, key: String) {
        guard !applying else { return }
        if sync != nil { syncedSettingChanged() }
        else { defaults.set(value, forKey: key) }
    }

    func syncedSettingChanged() {
        guard !applying else { return }
        sync?.changed()
    }

    func follow(owner: String, api: any RectoAPI) {
        if sync?.owner == owner, sync?.api === api { return }
        stopFollowing()
        let session = StudioSettingsSync(settings: self, defaults: defaults, owner: owner, api: api)
        sync = session
        applySynced(["dictionary": [String](), "checksOff": [String]()])
        session.start()
    }

    func forgetAccount(_ owner: String) {
        if sync?.owner == owner { stopFollowing() }
        defaults.removeObject(forKey: "studio.account.\(owner)")
        defaults.removeObject(forKey: "workspace.v1.\(owner)")
    }

    func stopFollowing() {
        guard let sync else { return }
        sync.stop()
        self.sync = nil
        applySynced(sync.local)
    }

    var syncedValues: [String: Any] {
        [
            "englishVariety": englishVariety.rawValue, "readingAudience": readingAudience.rawValue,
            "dictionary": dictionary, "checksOff": checksOff,
            "theme": palette.rawValue, "readingFont": readingFont.rawValue,
            "spellcheck": spellcheck, "smartPaste": smartPaste,
            "diffGranularity": diffGranularity.rawValue, "diffLayout": diffLayout.rawValue,
            "wordGoalTarget": wordGoalTarget, "wordGoalKind": wordGoalKind.rawValue,
            "dailyGoalTarget": dailyGoalTarget, "goalStyle": goalStyle.rawValue, "goalScope": goalScope.rawValue,
            "typewriter": typewriter, "focusDim": focusDim, "focusDimScope": focusDimScope.rawValue,
            "focusBlur": focusBlur, "quietChrome": quietChrome,
            "lint": lint, "lintCategories": Dictionary(uniqueKeysWithValues: LintCategory.allCases.map {
                ($0.rawValue, lintCategories.contains($0))
            }),
            "previewVariant": previewVariant.rawValue, "aiEnabled": aiEnabled, "aiTransformMode": aiTransformMode.rawValue
        ]
    }

    fileprivate func applySynced(_ values: [String: Any]) {
        applying = true
        defer { applying = false }
        func choice<T: RawRepresentable>(_ key: String, _ property: ReferenceWritableKeyPath<StudioSettings, T>) where T.RawValue == String {
            if let raw = values[key] as? String, let value = T(rawValue: raw) { self[keyPath: property] = value }
        }
        func boolean(_ value: Any?) -> Bool? {
            guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
            return n.boolValue
        }
        func goal(_ key: String) -> Int? {
            guard let n = values[key] as? NSNumber, boolean(n) == nil, n.doubleValue < Double(Int.max) else { return nil }
            return WritingGoals.clampTarget(n.doubleValue)
        }
        choice("theme", \.palette)
        choice("readingFont", \.readingFont)
        choice("diffGranularity", \.diffGranularity)
        choice("diffLayout", \.diffLayout)
        choice("wordGoalKind", \.wordGoalKind)
        choice("goalStyle", \.goalStyle)
        choice("goalScope", \.goalScope)
        choice("focusDimScope", \.focusDimScope)
        choice("previewVariant", \.previewVariant)
        choice("aiTransformMode", \.aiTransformMode)
        if let target = goal("wordGoalTarget") { wordGoalTarget = target }
        if let target = goal("dailyGoalTarget") { dailyGoalTarget = target }
        if let value = boolean(values["spellcheck"]) { spellcheck = value }
        if let value = boolean(values["smartPaste"]) { smartPaste = value }
        if let value = boolean(values["typewriter"]) { typewriter = value }
        if let value = boolean(values["focusDim"]) { focusDim = value }
        if let value = boolean(values["focusBlur"]) { focusBlur = value }
        if let value = boolean(values["quietChrome"]) { quietChrome = value }
        if let value = boolean(values["lint"]) { lint = value }
        if let value = boolean(values["aiEnabled"]) { aiEnabled = value }
        if let categories = values["lintCategories"] as? [String: Any] {
            for category in LintCategory.allCases {
                guard let enabled = boolean(categories[category.rawValue]) else { continue }
                if enabled { lintCategories.insert(category) } else { lintCategories.remove(category) }
            }
        }
        choice("englishVariety", \.englishVariety)
        choice("readingAudience", \.readingAudience)
        if let words = values["dictionary"] as? [Any] {
            dictionary = WritingPreferences.clean(words.compactMap { $0 as? String }, dictionary: true)
        }
        if let rules = values["checksOff"] as? [Any] {
            checksOff = WritingPreferences.clean(rules.compactMap { $0 as? String }, dictionary: false)
        }
    }
}

@MainActor
private final class StudioSettingsSync {
    struct Row: Decodable {
        let json: String
        let updatedAt: Double
    }

    struct Result: Decodable {
        let saved: Bool
        let json: String?
        let updatedAt: Double?
    }

    let owner: String
    let api: any RectoAPI
    let local: [String: Any]
    private weak var settings: StudioSettings?
    private let defaults: UserDefaults
    private var key: String { "studio.account.\(owner)" }
    private var previous: [String: Any] = [:]
    private var dirty: Set<String> = []
    private var remote: [String: Any]?
    private var stamp: Double?
    private var subscription: Task<Void, Never>?
    private var writer: Task<Void, Never>?

    init(settings: StudioSettings, defaults: UserDefaults, owner: String, api: any RectoAPI) {
        self.settings = settings
        self.defaults = defaults
        self.owner = owner
        self.api = api
        local = settings.syncedValues
    }

    func start() {
        if let cache = defaults.dictionary(forKey: key), let values = cache["values"] as? [String: Any] {
            dirty = Set(cache["dirty"] as? [String] ?? []).intersection(local.keys)
            settings?.applySynced(values)
        }
        previous = settings?.syncedValues ?? local
        subscription = Task { [weak self, api, owner] in
            while !Task.isCancelled {
                let rows: AsyncThrowingStream<Row?, any Error> = await api.subscribe(
                    "settings:get", args: ["expectedUserId": .string(owner)])
                do {
                    for try await row in rows {
                        guard !Task.isCancelled, let self else { return }
                        try receive(row)
                    }
                } catch {}
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    func stop() {
        subscription?.cancel()
        subscription = nil
        writer?.cancel()
    }

    deinit {
        subscription?.cancel()
        writer?.cancel()
    }

    func changed() {
        guard let settings else { return }
        let current = settings.syncedValues
        for (key, value) in current where (value as? NSObject)?.isEqual(previous[key]) != true {
            dirty.insert(key)
        }
        previous = current
        persist()
        schedule()
    }

    private func persist() {
        defaults.set(["values": previous, "dirty": Array(dirty)], forKey: key)
    }

    private func receive(_ row: Row?) throws {
        if let stamp, (row?.updatedAt ?? 0) <= stamp { return }
        if let row {
            guard let fields = try JSONSerialization.jsonObject(with: Data(row.json.utf8)) as? [String: Any] else {
                throw CocoaError(.propertyListReadCorrupt)
            }
            remote = fields
            stamp = row.updatedAt
            settings?.applySynced(fields.filter { !dirty.contains($0.key) })
            previous = settings?.syncedValues ?? previous
        } else {
            remote = [:]
        }
        persist()
        schedule()
    }

    private func schedule() {
        guard subscription != nil, writer == nil, (!dirty.isEmpty || stamp == nil), remote != nil else { return }
        writer = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let self else { return }
            defer {
                writer = nil
                schedule()
            }
            do {
                try await save()
            } catch {
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func save() async throws {
        guard var payload = remote else { return }
        let edits = previous.filter { stamp == nil || dirty.contains($0.key) }
        for (name, value) in edits {
            if name == "lintCategories", let old = payload[name] as? [String: Any], let new = value as? [String: Any] {
                payload[name] = old.merging(new) { _, value in value }
            } else {
                payload[name] = value
            }
        }
        for name in ["appearance", "readingScale", "formattingToolbar", "sideTool"] { payload[name] = nil }
        let data = try JSONSerialization.data(withJSONObject: payload)
        let result: Result = try await api.mutation("settings:save", args: [
            "expectedUserId": .string(owner),
            "expectedUpdatedAt": stamp.map(ConvexValue.number) ?? .null,
            "json": .string(String(decoding: data, as: UTF8.self))
        ])
        try Task.checkCancellation()
        if result.saved, let updated = result.updatedAt {
            for (name, value) in edits where (value as? NSObject)?.isEqual(previous[name]) == true {
                dirty.remove(name)
            }
            if (stamp ?? 0) <= updated {
                stamp = updated
                remote = payload
            } else if let remote {
                settings?.applySynced(remote.filter { !dirty.contains($0.key) })
                previous = settings?.syncedValues ?? previous
            }
            persist()
        } else if let json = result.json, let updated = result.updatedAt {
            try receive(Row(json: json, updatedAt: updated))
        }
    }
}
