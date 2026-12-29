import AppKit
import Foundation
import Observation
import RectoCore
import RectoCoreJS
import RectoEditor
import RectoHistory
import RectoSync

/// `lib/ai/instructions.ts`'s presets, verbatim.
struct TransformPreset: Identifiable, Equatable {
    let id: String
    let label: String
    let prompt: String

    static let all = [
        TransformPreset(id: "tighten", label: "Tighten",
                        prompt: "Tighten this prose. Cut redundancy and filler; keep the meaning, voice, and Markdown formatting intact."),
        TransformPreset(id: "rewrite", label: "Rewrite",
                        prompt: "Rewrite this passage to read more clearly and naturally, preserving its meaning and Markdown formatting."),
        TransformPreset(id: "expand", label: "Expand",
                        prompt: "Expand this passage with a little more detail and supporting texture, staying on topic and preserving Markdown formatting."),
        TransformPreset(id: "fix-grammar", label: "Fix grammar",
                        prompt: "Correct grammar, spelling, and punctuation only. Do not change wording, meaning, voice, or Markdown formatting beyond what the corrections require."),
    ]

    /// `instructionLabel`: the preset's label, or the first 24 characters of free text.
    static func label(presetId: String?, freeText: String) -> String {
        if let preset = all.first(where: { $0.id == presetId }) { return preset.label }
        let text = freeText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return "edit" }
        return text.count > 24 ? String(text.prefix(24)) + "…" : text
    }
}

/// One window's AI: the transform sheet, the review run, related passages and
/// re-indexing, with consent and the key asked for when the server wants them.
@MainActor
@Observable
final class AIController {
    enum Sheet: Equatable {
        case consent
        case key
        case recovery(AIClient.Recovery)
        case transform
    }

    /// What the writer selected when the transform opened.
    struct Selection: Equatable {
        let range: NSRange
        let text: String
        let markdown: String
    }

    enum TransformState: Equatable {
        case picking
        case running
        case unchanged
        /// Applied; in pending mode Keep or Reject decides.
        case done(output: String, warnings: [String], awaitingDecision: Bool)
    }

    var sheet: Sheet? {
        didSet { if sheet != .transform, transformState == .running { stopTransform() } }
    }
    private(set) var selection: Selection?

    /// The Lab's trim proposal: cuts shown faded over `base`, none applied
    /// until the writer makes them.
    struct LabProposal: Equatable {
        let target: Int
        let base: String
        let cuts: [AIClient.LabCut]
        let dropped: Int
        /// Cuts the writer chose to keep the text of.
        var kept: Set<Int> = []
        /// The cut the walkthrough is on, when walking through.
        var walking: Int?

        var cutRanges: [NSRange] { cuts.indices.filter { !kept.contains($0) }.map { cuts[$0].range } }
        var wordsBefore: Int { RectoWordCount.plainText(base) }
        var wordsAfter: Int {
            var text = base as NSString
            for range in cutRanges.sorted(by: { $0.location > $1.location }) {
                text = text.replacingCharacters(in: range, with: "") as NSString
            }
            return RectoWordCount.plainText(text as String)
        }
    }

    enum LabState: Equatable {
        case idle
        case reading(target: Int)
        case reviewing(ReviewPass)
    }

    enum ReviewPass: String, CaseIterable, Codable {
        case opening, clarity, voice, proofread, tone, metaphors
        var label: String {
            switch self {
            case .opening: "Review the opening"
            case .clarity: "Find confusing passages"
            case .voice: "Check voice and phrasing"
            case .proofread: "Proofread"
            case .tone: "Check the tone"
            case .metaphors: "Find the metaphors"
            }
        }
    }

    /// One editorial pass's result, its ranges kept in step with the text.
    struct LabReview: Codable, Equatable {
        typealias Finding = AIClient.LabFinding

        struct Walk: Codable, Equatable {
            let at: Int?
            let decided: [Int: String]
            let flags: [Int: AIClient.LabSpan]?
        }

        struct Summary: Codable, Equatable {
            struct Mark: Codable, Equatable {
                let kind: String
                let from: Int
                let to: Int
                let group: Int?
                var range: NSRange { NSRange(location: from, length: to - from) }
            }

            struct Stop: Codable, Equatable, Identifiable {
                let group: Int
                let phrases: [String]
                let reason: String
                let feeling: String?
                let real: String?
                let doubt: String?
                let choice: String?
                let from: Int
                let to: Int

                var id: Int { group }
                var range: NSRange { NSRange(location: from, length: max(0, to - from)) }
            }

            let count, worn, kept, flagged, index: Int
            let phrases: [String]
            let stops: [Stop]?
            let marks: [Mark]
            var left: Int { count - kept - flagged }
            var stopList: [Stop] { stops ?? [] }
        }

        enum Action: Equatable {
            case follow, start, back, next, close, keep, rework
            case select(Int)

            var wireValue: String {
                switch self {
                case .follow: "follow"
                case .start: "start"
                case .back: "back"
                case .next: "next"
                case .close: "close"
                case .keep: "keep"
                case .rework: "rework"
                case let .select(group): "select:\(group)"
                }
            }
        }

        let pass: ReviewPass
        let assessment: String
        var findings: [Finding]
        let opening: AIClient.LabSpan?
        let openings: [String]
        let dropped: Int
        let text: String
        var walk: Walk?
        var summary: Summary?

        func updating(_ action: Action, on markdown: String) async throws -> Self {
            let json = String(decoding: try JSONEncoder().encode(self), as: UTF8.self)
            let result = try await SharedRectoCore.core().labReview(json, markdown: markdown, action: action.wireValue)
            return try JSONDecoder().decode(Self.self, from: Data(result.utf8))
        }
    }

    @ObservationIgnored private var following: Task<Void, Never>?
    private(set) var deciding = false
    private(set) var labReview: LabReview?

    /// The passage AI wordings are being fetched for.
    private(set) var suggesting: NSRange?
    private(set) var lab: LabProposal?
    private(set) var labState: LabState = .idle
    private(set) var transformState: TransformState = .picking
    private(set) var isBusy = false
    private(set) var passages: [AIClient.Passage]?
    var showsRelated = false
    var message: (title: String, body: String, opensReview: Bool)?
    var errorMessage: String?
    /// Why the key sheet is open or still open, when the server refused a key.
    private(set) var keyNotice: String?

    @ObservationIgnored private var transformRun: UUID?
    @ObservationIgnored private var opening: Task<Void, Never>?
    @ObservationIgnored private var rewriteVersion: String?
    @ObservationIgnored private var afterConsent: (() -> Void)?
    @ObservationIgnored private let settings: StudioSettings
    @ObservationIgnored private let chrome: EditorHostController
    @ObservationIgnored private let model: CloudDocumentModel
    @ObservationIgnored private let storage: () -> RectoTextStorage

    init(settings: StudioSettings, chrome: EditorHostController, model: CloudDocumentModel, storage: @escaping () -> RectoTextStorage) {
        self.settings = settings
        self.chrome = chrome
        self.model = model
        self.storage = storage
    }

    private var client: AIClient? { chrome.cloud.map(AIClient.init(cloud:)) }

    // MARK: - Gates

    /// `toggle-ai`: turning it on asks for consent first, as the web does.
    func toggle() {
        if settings.aiEnabled {
            settings.aiEnabled = false
        } else {
            withConsent { [settings] in settings.aiEnabled = true }
        }
    }

    private func withConsent(_ action: @escaping () -> Void) {
        guard let client else {
            errorMessage = "Assist needs a synced document."
            return
        }
        Task {
            if (try? await client.hasConsent()) == true {
                action()
            } else {
                afterConsent = action
                sheet = .consent
            }
        }
    }

    func acceptConsent() async {
        guard let client else { return }
        do {
            try await client.acceptConsent()
            sheet = nil
            let next = afterConsent
            afterConsent = nil
            next?()
        } catch {
            errorMessage = writerMessage(
                error, otherwise: "That didn’t work. Check that you’re online, then try again.")
        }
    }

    func declineConsent() {
        afterConsent = nil
        sheet = nil
    }

    var showsAssist = false
    private(set) var keyLast4: String?
    private(set) var keyBusy = false
    private(set) var keyLoaded = false
    private(set) var checkingRecovery = false
    private(set) var recoveryNotice: String?

    func toggleAssist() { showsAssist.toggle() }

    func manageKey(notice: String? = nil) {
        guard client != nil else {
            errorMessage = "Sign in to manage your OpenRouter key."
            return
        }
        keyLoaded = false
        keyNotice = notice
        keyLast4 = nil
        sheet = .key
    }

    func loadKey(retry: Bool = false) async {
        guard let client, !keyBusy, !keyLoaded else { return }
        keyBusy = true
        if retry { keyNotice = nil }
        defer { keyBusy = false }
        do {
            keyLast4 = try await client.keyLast4()
            keyLoaded = true
        } catch {
            keyNotice = "Recto couldn’t check your saved key. Check your connection and try again."
        }
    }

    func saveKey(_ key: String) async {
        let value = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let client, !keyBusy, keyLoaded, !value.isEmpty else { return }
        keyBusy = true
        defer { keyBusy = false }
        do {
            keyLast4 = try await client.saveKey(value)
            sheet = nil
        } catch AIClient.Failure.keyRefused(let reason) {
            keyLoaded = false
            keyLast4 = nil
            keyNotice = reason
        } catch {
            keyNotice = AIClient.explainKey(error)
        }
    }

    func removeKey() async {
        guard let client, !keyBusy, keyLast4 != nil else { return }
        keyBusy = true
        defer { keyBusy = false }
        do {
            try await client.removeKey()
            keyLast4 = nil
            sheet = nil
        } catch {
            keyNotice = "Recto couldn’t remove your key. Check your connection and try again."
        }
    }

    func checkRecovery(_ kind: AIClient.RecoveryKind) async {
        guard !checkingRecovery else { return }
        guard let client, let id = client.cloud.convexId else {
            errorMessage = "Assist needs a synced document."
            return
        }
        checkingRecovery = true
        defer { checkingRecovery = false }
        recoveryNotice = nil
        let original = sheet
        do {
            let prior = try await client.latest(kind, documentId: id)
            guard sheet == original else { return }
            if let prior {
                sheet = .recovery(prior)
            } else {
                sheet = nil
                message = ("Assist", "There is no interrupted request for this version of the draft.", false)
            }
        } catch {
            if original == nil { fail(error) }
            else { recoveryNotice = "Recto couldn’t check the request. Try again." }
        }
    }

    func finishRecovery(_ prior: AIClient.Recovery) async {
        guard let client, !checkingRecovery, sheet == .recovery(prior), prior.status == "succeeded" else { return }
        checkingRecovery = true
        defer { checkingRecovery = false }
        do {
            guard try await client.acknowledge(prior.requestId) else { throw AIClient.Failure.stillRunning }
            sheet = nil
            if let summary = prior.summary { showReview(summary) }
        } catch {
            recoveryNotice = "Recto couldn’t close the request. Try again."
        }
    }

    private func fail(_ error: any Error) {
        switch AIClient.explain(error) {
        case let prior as AIClient.Recovery:
            recoveryNotice = nil
            sheet = .recovery(prior)
        case AIClient.Failure.consentRequired:
            sheet = .consent
        case AIClient.Failure.keyRequired:
            manageKey()
        case AIClient.Failure.keyRefused(let reason):
            manageKey(notice: reason)
        case let explained:
            errorMessage = writerMessage(
                explained, otherwise: "Assist couldn’t finish. Check that you’re online, then try again.")
        }
    }

    private func source(_ client: AIClient) async throws -> AIClient.Source {
        try await client.source(head: { model.state.head }, markdown: { storage().markdown })
    }

    // MARK: - Lab review

    /// Set by the host: open the alternatives panel on a passage.
    @ObservationIgnored var openAlternatives: (NSRange, AlternativeGroup.Scope) -> Void = { _, _ in }

    private func canUseLab() -> Bool {
        guard chrome.currentPresentation().isEditable else {
            errorMessage = "Switch to rich text, Markdown or Vim to use Assist."
            return false
        }
        return true
    }

    func review(_ pass: ReviewPass) {
        withConsent { [weak self] in Task { await self?.runReview(pass) } }
    }

    private func runReview(_ pass: ReviewPass) async {
        guard let client, labState == .idle, !deciding else { return }
        guard canUseLab() else { return }
        labState = .reviewing(pass)
        await model.keepAlternative()
        if pass == .metaphors { lab = nil }
        defer { labState = .idle }
        do {
            let source = try await source(client)
            let result = try await client.labReview(source, pass: pass.rawValue)
            let length = (source.markdown as NSString).length
            let findings = result.findings.filter { $0.from >= 0 && $0.to > $0.from && $0.to <= length }
            let review = LabReview(
                pass: pass, assessment: result.assessment, findings: findings,
                opening: result.opening.flatMap { $0.from >= 0 && $0.to > $0.from && $0.to <= length ? $0 : nil },
                openings: result.openings, dropped: Int(result.dropped) + result.findings.count - findings.count,
                text: source.markdown)
            if pass == .metaphors && findings.isEmpty {
                dismissReview()
                message = ("Metaphors", "Assist found no metaphors.", false)
                return
            }
            let next = try await review.updating(.follow, on: storage().markdown)
            following?.cancel()
            labReview = next
            followText(storage().markdown)
        } catch {
            fail(error)
        }
    }

    func dismissReview() {
        following?.cancel()
        labReview = nil
        chrome.focusText()
    }

    func moveMetaphor(_ action: LabReview.Action, seen: LabReview, reveal: Bool = true) async {
        guard !deciding, labState == .idle, labReview == seen, seen.pass == .metaphors else { return }
        guard canUseLab() else { return }
        deciding = true
        defer { deciding = false }
        let text = storage().markdown
        do {
            let next = try await seen.updating(action, on: text)
            guard labReview == seen, Self.isSame(text, storage().markdown) else {
                errorMessage = "The draft changed. Check the phrase and try again."
                return
            }
            if !Self.isSame(text, next.text) {
                let patch = computePatch(text, next.text)
                let writer = chrome.writingController
                guard let base = writer.markdown, Self.isSame(base, text), let insert = patch.insert.string,
                      writer.replace(NSRange(location: patch.from, length: patch.to - patch.from), with: insert,
                                     selection: NSRange(location: patch.from + patch.insert.count, length: 0),
                                     actionName: action == .keep ? "Resolve Flag" : "Flag") else {
                    errorMessage = "Open an editable draft to change this flag."
                    return
                }
            }
            following?.cancel()
            labReview = next
            if reveal {
                revealMetaphor(next)
            }
        } catch {
            errorMessage = "Recto could not update this metaphor. Check the passage and try again."
        }
    }

    func revealCurrentMetaphor() {
        guard let review = labReview else { return }
        revealMetaphor(review)
    }

    private func revealMetaphor(_ review: LabReview) {
        if let mark = review.summary?.marks.first(where: { $0.kind == "lab-metaphor-current" }) {
            _ = chrome.seam?.scroll(range: mark.range, position: .center)
        } else {
            chrome.focusText()
        }
    }

    func dismissFinding(at index: Int) {
        guard labReview?.findings.indices.contains(index) == true else { return }
        labReview?.findings.remove(at: index)
        followText(storage().markdown)
    }

    func showFinding(at index: Int) {
        guard let review = labReview, Self.isSame(review.text, storage().markdown),
              let finding = review.findings[safe: index] else { return }
        chrome.jump(to: finding.range)
    }

    /// Add the finding's suggestion as an AI wording of its passage and open
    /// the alternatives there, so it is compared in place, not applied.
    func compareFinding(at index: Int) async {
        guard let review = labReview, let finding = review.findings[safe: index],
              let suggestion = finding.suggestion else { return }
        await model.keepAlternative()
        guard labReview == review else { return }
        let scope = Self.scope(of: (review.text as NSString).substring(with: finding.range))
        await model.addSuggestedAlternatives([suggestion], at: finding.range, scope: scope, on: review.text)
        guard Self.isSame(review.text, storage().markdown), model.writing.group(covering: finding.range) != nil else { return }
        openAlternatives(finding.range, scope)
    }

    func compareOpenings() async {
        guard let review = labReview, let opening = review.opening?.range, !review.openings.isEmpty else { return }
        await model.keepAlternative()
        guard labReview == review else { return }
        await model.addSuggestedAlternatives(review.openings, at: opening, scope: .paragraph, on: review.text)
        guard Self.isSame(review.text, storage().markdown), model.writing.group(covering: opening) != nil else { return }
        openAlternatives(opening, .paragraph)
    }

    static func scope(of passage: String) -> AlternativeGroup.Scope {
        if passage.contains("\n") { return .paragraph }
        return passage.rangeOfCharacter(from: .whitespaces) == nil ? .word : .sentence
    }

    // MARK: - Alternatives

    /// Ask for other wordings of `range`; they join its alternatives marked as AI's.
    func suggestAlternatives(for range: NSRange, scope: AlternativeGroup.Scope) {
        let asked = storage().markdown
        withConsent { [weak self] in Task { await self?.runSuggestions(for: range, of: asked, scope: scope) } }
    }

    private func runSuggestions(for range: NSRange, of asked: String, scope: AlternativeGroup.Scope) async {
        guard let client, suggesting == nil else { return }
        await model.keepAlternative()
        suggesting = range
        defer { suggesting = nil }
        do {
            let source = try await source(client)
            let text = source.markdown as NSString
            guard let range = range.carried(from: asked, to: source.markdown) else {
                throw AIClient.Failure.message("The draft changed while Assist was suggesting. Try again.")
            }
            guard NSMaxRange(range) <= text.length, range.length > 0 else { return }
            let passage = text.substring(with: range)
            let wordings = try await client.alternatives(
                source, passage: passage, from: range.location, scope: scope.rawValue)
            guard !wordings.isEmpty else {
                message = ("Suggest wordings", "Assist had no other wordings for this passage.", false)
                return
            }
            await model.addSuggestedAlternatives(wordings, at: range, scope: scope, on: source.markdown)
        } catch {
            fail(error)
        }
    }

    // MARK: - Lab

    static let trimPresets: [(target: Int, label: String)] = [
        (10, "Shorten by a tenth"), (20, "Shorten by a fifth"), (30, "Shorten by a third"), (50, "Shorten by half"),
    ]

    static func trimLabel(_ target: Int) -> String {
        trimPresets.first { $0.target == target }?.label ?? "Shorten the draft"
    }

    /// Ask for cuts making the draft about `target` percent shorter. Nothing in
    /// the draft changes until the writer makes the cuts.
    func trim(target: Int) {
        withConsent { [weak self] in Task { await self?.runTrim(target: target) } }
    }

    private func runTrim(target: Int) async {
        guard let client, labState == .idle, !deciding else { return }
        guard canUseLab() else { return }
        labState = .reading(target: target)
        await model.keepAlternative()
        lab = nil
        if labReview?.pass == .metaphors { dismissReview() }
        defer { labState = .idle }
        do {
            let source = try await source(client)
            let result = try await client.trim(source, target: target)
            guard (storage().markdown as NSString).isEqual(to: source.markdown) else {
                throw AIClient.Failure.message("The draft changed during the review, so nothing is shown. Run it again.")
            }
            let length = (source.markdown as NSString).length
            let cuts = result.cuts.filter { $0.from >= 0 && $0.to > $0.from && Int($0.to) <= length }
            guard !cuts.isEmpty else {
                message = ("\(Self.trimLabel(target))", "Assist found nothing it would cut.", false)
                return
            }
            lab = LabProposal(target: target, base: source.markdown, cuts: cuts, dropped: Int(result.dropped))
        } catch {
            fail(error)
        }
    }

    /// A click in a faded cut keeps its words; a click on a kept one cuts them again.
    func toggleCut(at location: Int) {
        guard var lab, let index = lab.cuts.firstIndex(where: {
            $0.range.location <= location && location < NSMaxRange($0.range)
        }) else { return }
        if lab.kept.contains(index) { lab.kept.remove(index) } else { lab.kept.insert(index) }
        self.lab = lab
    }

    func walkThrough() {
        guard var lab else { return }
        lab.walking = lab.cuts.indices.first { !lab.kept.contains($0) } ?? 0
        self.lab = lab
        showWalkingCut()
    }

    /// Keep or cut the walkthrough's current cut, then move to the next.
    func decideWalkingCut(keep: Bool) {
        guard var lab, let index = lab.walking else { return }
        if keep { lab.kept.insert(index) } else { lab.kept.remove(index) }
        lab.walking = index + 1 < lab.cuts.count ? index + 1 : nil
        self.lab = lab
        showWalkingCut()
    }

    private func showWalkingCut() {
        guard let lab, let index = lab.walking else { return }
        chrome.jump(to: lab.cuts[index].range)
    }

    func makeCuts() async {
        guard let lab else { return }
        let ranges = lab.cutRanges
        self.lab = nil
        guard !ranges.isEmpty else { return }
        if !(await model.applyCuts(ranges, on: lab.base)) {
            errorMessage = "The draft changed since this review. Run it again."
        }
    }

    func dismissLab() { lab = nil }

    /// The proposal belongs to the text it was made for; any other text drops
    /// it. A review's findings follow the text instead.
    func followText(_ markdown: String) {
        if let lab, !(lab.base as NSString).isEqual(to: markdown) { self.lab = nil }
        following?.cancel()
        guard let review = labReview, !Self.isSame(review.text, markdown) else { return }
        following = Task {
            do {
                try await Task.sleep(for: .milliseconds(100))
                let next = try await review.updating(.follow, on: markdown)
                guard !Task.isCancelled, Self.isSame(storage().markdown, markdown) else { return }
                labReview = next
                if review.walk?.at != next.walk?.at { revealMetaphor(next) }
            } catch {
                guard !Task.isCancelled else { return }
                labReview = nil
                errorMessage = "Recto lost the review after an edit. Run it again."
            }
        }
    }

    // MARK: - Transform

    /// `ai-transform`: open on the selection.
    func beginTransform() {
        beginTransform(on: chrome.seam?.selectedRange ?? NSRange())
    }

    func beginTransform(on range: NSRange) {
        stopTransform()
        guard model.preview != nil else { return openTransform(on: range) }
        let shown = storage().markdown
        opening = Task {
            await model.keepAlternative()
            guard !Task.isCancelled else { return }
            guard let range = range.carried(from: shown, to: storage().markdown) else {
                errorMessage = "The document changed after you selected the text. Select it again."
                return
            }
            openTransform(on: range)
        }
    }

    private func openTransform(on range: NSRange) {
        let markdown = storage().markdown
        guard range.length > 0, NSMaxRange(range) <= (markdown as NSString).length else {
            errorMessage = "Select the text to rewrite."
            return
        }
        let opened = Selection(range: range, text: (markdown as NSString).substring(with: range), markdown: markdown)
        selection = opened
        withConsent { [weak self] in
            guard let self, selection == opened else { return }
            sheet = .transform
        }
    }

    private func stopTransform() {
        if transformState == .running, let version = rewriteVersion {
            Task { await self.takeBack(version) }
        }
        opening?.cancel()
        opening = nil
        selection = nil
        transformRun = nil
        rewriteVersion = nil
        transformState = .picking
    }

    func runTransform(instruction: String, presetId: String?) async {
        await opening?.value
        guard let client, let selection, transformState == .picking else { return }
        let label = TransformPreset.label(presetId: presetId, freeText: instruction)
        let run = UUID()
        transformRun = run
        transformState = .running
        do {
            let source = try await source(client)
            guard transformRun == run else { return }
            guard Self.isSame(source.markdown, selection.markdown) else {
                throw AIClient.Failure.message("The document changed after you selected the text. Select it again.")
            }
            let core = try await SharedRectoCore.core()
            let passage = try await core.passage(in: selection.markdown, range: selection.range)
            guard transformRun == run else { return }
            let (output, requestId) = try await client.transform(
                source, instruction: instruction, selection: passage, isWanted: { transformRun == run })
            guard transformRun == run else {
                _ = try? await client.acknowledge(requestId)
                return
            }
            let next: String
            if Self.isSame(output, passage) {
                next = selection.markdown
            } else {
                switch try await core.applyRewrite(output, to: selection.markdown, range: selection.range) {
                case .applied(let markdown): next = markdown
                case .refused(let refusal):
                    _ = try? await client.acknowledge(requestId)
                    throw AIClient.Failure.message(Self.explain(refusal))
                }
            }
            guard !Self.isSame(next, selection.markdown) else {
                _ = try await client.acknowledge(requestId)
                guard transformRun == run else { return }
                transformState = .unchanged
                return
            }
            let warnings = (try? await core.transformWarnings(
                original: passage, rewritten: output, presetId: presetId)) ?? []
            guard transformRun == run else {
                _ = try? await client.acknowledge(requestId)
                return
            }
            let committed: String?
            do {
                committed = try await model.applyRewrite(next, of: selection.markdown, origin: "ai:\(label)")
            } catch {
                throw AIClient.Failure.message("Recto couldn’t put the rewrite in the draft. Your text hasn’t changed.")
            }
            guard let version = committed else {
                throw AIClient.Failure.message("The document changed during the rewrite. Nothing was applied.")
            }
            guard transformRun == run else {
                await takeBack(version)
                _ = try? await client.acknowledge(requestId)
                return
            }
            rewriteVersion = version
            if (try? await client.acknowledge(requestId)) != true, transformRun == run {
                errorMessage = "The rewrite was saved, but Recto couldn’t close the request. Choose “Check for a rewrite” in Assist before rewriting again."
            }
            guard transformRun == run else { return }
            let pending = settings.aiTransformMode == .pending
            transformState = .done(output: output, warnings: warnings, awaitingDecision: pending)
            if !pending { sheet = nil }
        } catch {
            guard transformRun == run else { return }
            stopTransform()
            sheet = nil
            fail(error)
        }
    }

    private static func explain(_ refusal: RewriteResult.Refusal) -> String {
        switch refusal {
        case .empty: "Assist sent no text back. Try again."
        case .cannotSplice: "The rewrite would break the formatting around it, so it was not used. Try again."
        case .targetAdded:
            "The rewrite added or changed a link, an image, a note or HTML, so it was not used. Try again."
        }
    }

    private static func isSame(_ lhs: String, _ rhs: String) -> Bool { (lhs as NSString).isEqual(to: rhs) }

    /// Keep: the edit already landed; close.
    func keep() {
        sheet = nil
        stopTransform()
    }

    /// Reject: the AI edit is its own node, so undo takes it back.
    func reject() async {
        let version = rewriteVersion
        keep()
        if let version { await takeBack(version) }
    }

    private func takeBack(_ version: String) async {
        if await model.takeBack(version) == false {
            errorMessage = "The draft changed after the rewrite, so Recto didn’t undo it. The earlier text is in History."
        }
    }

    // MARK: - Review, related, re-index

    /// `ai-critique`: comments and a suggestion branch land on the server,
    /// where the comments panel and the review surface pick them up.
    func critique() {
        withConsent { [weak self] in Task { await self?.runCritique() } }
    }

    private func runCritique() async {
        guard let client else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            let summary = try await client.review(try await source(client))
            showReview(summary)
        } catch {
            fail(error)
        }
    }

    private func showReview(_ summary: AIClient.ReviewSummary) {
        let comments = Int(summary.commentsTotal), edits = Int(summary.editsTotal)
        var body = "Placed \(Int(summary.commentsPlaced)) of \(comments) comment\(comments == 1 ? "" : "s")"
        if edits > 0 { body += " and \(Int(summary.editsPlaced)) of \(edits) edit\(edits == 1 ? "" : "s") in a review branch" }
        message = ("Draft review", body + ".", summary.commentsPlaced > 0 || summary.editsPlaced > 0)
    }

    /// `ai-related`: passages from the writer's other drafts like the section
    /// at the caret.
    func findRelated() {
        withConsent { [weak self] in Task { await self?.runRelated() } }
    }

    private func runRelated() async {
        guard let client else { return }
        showsRelated = true
        passages = nil
        do {
            let source = try await source(client)
            let caret = chrome.seam?.selectedRange.location ?? 0
            let query = (try? await Self.section(at: caret, in: source.markdown)) ?? source.markdown
            passages = try await client.related(source, query: query)
        } catch {
            passages = []
            fail(error)
        }
    }

    /// `ai-reindex`.
    func reindex() {
        withConsent { [weak self] in Task { await self?.runReindex() } }
    }

    private func runReindex() async {
        guard let client else { return }
        isBusy = true
        defer { isBusy = false }
        do {
            let count = try await client.reindex(try await source(client))
            message = ("Re-indexed", "\(count) passage\(count == 1 ? "" : "s") of this draft can now be found from your other drafts.", false)
        } catch {
            fail(error)
        }
    }

    /// The web's `sectionAtOffset`: from the nearest heading at or before
    /// `offset` to the next heading of the same or a higher level.
    static func section(at offset: Int, in markdown: String) async throws -> String {
        let headings = try await SharedRectoCore.core().parseOutline(markdown)
        let text = markdown as NSString
        let current = headings.last { $0.offset <= offset }
        let next = current.map { current in headings.first { $0.offset > current.offset && $0.depth <= current.depth } }
            ?? headings.first
        let start = current?.offset ?? 0
        let end = next?.offset ?? text.length
        return text.substring(with: NSRange(location: start, length: max(0, end - start)))
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

extension Array {
    subscript(safe index: Int) -> Element? { indices.contains(index) ? self[index] : nil }
}
