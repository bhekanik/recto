import RectoCoreJS
import RectoEditor
import SwiftUI

struct WritingCheckSettings: View {
    @Bindable var settings: StudioSettings
    var showsDefaultLanguage = true
    @State private var word = ""

    var body: some View {
        if showsDefaultLanguage {
            Picker("Default language", selection: $settings.englishVariety) {
                ForEach(WritingPreferences.Variety.allCases, id: \.self) { variety in
                    Text(variety.displayLabel).tag(variety)
                }
            }
        }
        Picker("Written for", selection: $settings.readingAudience) {
            Text("Anyone").tag(WritingPreferences.Audience.general)
            Text("Readers who know the topic").tag(WritingPreferences.Audience.informed)
            Text("Experts").tag(WritingPreferences.Audience.expert)
        }
        DisclosureGroup("Dictionary (\(settings.dictionary.count))") {
            HStack {
                TextField("Word", text: $word)
                    .onSubmit(add)
                Button("Add", action: add)
                    .disabled(WritingPreferences.clean([word], dictionary: true).isEmpty)
            }
            ForEach(settings.dictionary, id: \.self) { entry in
                HStack {
                    Text(entry)
                    Spacer()
                    Button("Remove") { settings.dictionary.removeAll { $0 == entry } }
                }
            }
        }
        if !settings.checksOff.isEmpty {
            DisclosureGroup("Checks turned off") {
                ForEach(settings.checksOff, id: \.self) { rule in
                    HStack {
                        Text(Self.ruleLabel(for: rule))
                        Spacer()
                        Button("Turn on") { settings.checksOff.removeAll { $0 == rule } }
                    }
                }
            }
        }
    }

    static func ruleLabel(for rule: String) -> String {
        let hyphenReplaced = rule.replacingOccurrences(of: "-", with: " ")
            .replacingOccurrences(of: "_", with: " ")
        var words = ""
        var previous: Character?
        for character in hyphenReplaced {
            if let prev = previous,
               (prev.isLowercase || prev.isNumber),
               character.isUppercase {
                words.append(" ")
            }
            words.append(character)
            previous = character
        }
        let lowered = words.lowercased()
        guard let first = lowered.first else { return lowered }
        return first.uppercased() + lowered.dropFirst()
    }

    private func add() {
        guard !WritingPreferences.clean([word], dictionary: true).isEmpty else { return }
        settings.dictionary = WritingPreferences.clean(settings.dictionary + [word], dictionary: true)
        word = ""
    }
}

struct WritingCheckPanel: View {
    let check: ProseLint
    @Bindable var settings: StudioSettings
    @State private var pieceLanguage = ""
    @State private var savingLanguage = false

    private var currentPieceTag: String {
        check.pieceLanguage
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Writing check").font(.headline)
                Spacer()
                Button { check.step(-1) } label: { Image(systemName: "chevron.up") }
                    .help("Previous issue")
                    .accessibilityLabel("Previous issue")
                    .disabled(check.count == 0)
                Button { check.step(1) } label: { Image(systemName: "chevron.down") }
                    .help("Next issue (⌥⌘;)")
                    .accessibilityLabel("Next issue")
                    .disabled(check.count == 0)
                Button { close() } label: { Image(systemName: "xmark") }
                    .help("Close")
                    .accessibilityLabel("Close writing check")
                    .keyboardShortcut(.cancelAction)
            }
            HStack {
                Toggle("Spelling and grammar", isOn: $settings.spellcheck)
                Toggle("Style", isOn: $settings.lint)
            }
            VStack(alignment: .leading, spacing: 6) {
                if check.chrome != nil {
                    Picker("This piece", selection: Binding(
                        get: { pieceLanguage },
                        set: { next in
                            guard next != pieceLanguage, !savingLanguage else { return }
                            pieceLanguage = next
                            savingLanguage = true
                            Task { await applyPieceLanguage(next) }
                        }
                    )) {
                        Text("Default (\(settings.englishVariety.displayLabel))").tag("")
                        ForEach(WritingPreferences.Variety.explicit, id: \.self) { variety in
                            Text(variety.displayLabel).tag(variety.langTag)
                        }
                        if !pieceLanguage.isEmpty,
                           !WritingPreferences.Variety.explicit.contains(where: { $0.langTag == pieceLanguage }) {
                            Text("Other (\(pieceLanguage))").tag(pieceLanguage)
                        }
                    }
                    .disabled(savingLanguage)
                }
                Picker("Default language", selection: $settings.englishVariety) {
                    ForEach(WritingPreferences.Variety.allCases, id: \.self) { variety in
                        Text(variety.displayLabel).tag(variety)
                    }
                }
            }
            .onAppear { pieceLanguage = currentPieceTag }
            .onChange(of: currentPieceTag) { _, next in
                if !savingLanguage { pieceLanguage = next }
            }
            if !settings.spellcheck && !settings.lint {
                Button("Check this draft") {
                    settings.spellcheck = true
                    settings.lint = true
                }
            }
            if let undo = check.undoAction {
                Button("Undo") {
                    undo()
                    check.undoAction = nil
                }
            }
            if let notice = check.notice { Text(notice) }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        DisclosureGroup("Check settings") {
                            VStack(alignment: .leading) {
                                WritingCheckSettings(settings: settings, showsDefaultLanguage: false)
                                ForEach(LintCategory.allCases, id: \.self) { category in
                                    Toggle(WritingSettingsTab.lintLabel(category), isOn: Binding(
                                        get: { settings.lintCategories.contains(category) },
                                        set: { _ in settings.toggleLintCategory(category) }))
                                }
                            }
                        }
                        summary
                        if !check.dismissed.isEmpty {
                            Button("Show dismissed issues again") {
                                check.setDismissed([])
                                check.undoAction = nil
                            }
                        }
                        let groups = Dictionary(grouping: check.issues, by: \.group)
                        ForEach(check.issues.filter { groups[$0.group]?.first?.id == $0.id }
                            .sorted { $0.correctness && !$1.correctness }) { first in
                            let group = groups[first.group] ?? [first]
                            let issue = group.first { $0.id == check.selected } ?? first
                            card(issue, group: group).id(first.group)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .onChange(of: check.selected, initial: true) {
                    if let issue = check.issues.first(where: { $0.id == check.selected }) {
                        proxy.scrollTo(issue.group, anchor: .center)
                    }
                }
            }
        }
        .controlSize(.small)
        .padding()
        .frame(width: 320)
        .background(.regularMaterial)
        .overlay(alignment: .leading) { Divider() }
    }

    @ViewBuilder private var summary: some View {
        if check.busy {
            ProgressView("Checking…")
        } else if check.failed {
            Text("Some checks are unavailable.")
            Button("Try again") { check.retry += 1 }
        } else if check.report?.engine == "not-english" {
            Text("Recto checks English. For other languages, turn on spelling to use the Mac dictionary.")
        } else if check.report != nil {
            Text(check.count == 0 ? "Nothing to fix." : check.count == 1 ? "1 issue" : "\(check.count) issues").font(.headline)
        }
        if let stats = check.report?.stats {
            VStack(alignment: .leading) {
                if let grade = stats.grade { Text("Reading grade \(grade.formatted())").bold() }
                Text(check.report?.summary ?? "")
                Text("\(stats.sentences) sentences · \(stats.hard) hard · \(stats.veryHard) very hard")
                Text("\(stats.paragraphs) paragraphs · \(stats.words) words · \(stats.characters) characters")
            }
            .font(.callout)
        }
    }

    private func card(_ issue: WritingIssue, group: [WritingIssue]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Divider()
            HStack {
                Text(issue.label).font(.caption).foregroundStyle(.secondary)
                Spacer()
                if group.count > 1 {
                    Button("Show all (\(group.count))") {
                        let index = group.firstIndex { $0.id == check.selected } ?? -1
                        check.reveal(group[(index + 1) % group.count])
                    }
                }
            }
            Button { check.reveal(issue) } label: {
                Text(issue.text).bold().lineLimit(3).multilineTextAlignment(.leading)
            }
            .buttonStyle(.plain)
            .foregroundStyle(issue.id == check.selected ? Color.accentColor : Color.primary)
            Text(issue.message)
            if let example = issue.example {
                Text("\(example.before) → \(example.after)").foregroundStyle(.secondary)
            }
            ForEach(issue.fixes.indices, id: \.self) { index in
                let fix = issue.fixes[index]
                if index == 0 && issue.id == check.selected {
                    Button(fix.label) { check.apply([fix]) }.keyboardShortcut(.defaultAction)
                } else {
                    Button(fix.label) { check.apply([fix]) }
                }
            }
            if group.count > 1, issue.correctness, let suggestion = issue.fixes.first?.suggestion,
               group.allSatisfy({ $0.fixes.first?.suggestion.lowercased() == suggestion.lowercased() }) {
                Button("Change all (\(group.count))") { check.apply(group.compactMap { $0.fixes.first }) }
            }
            HStack {
                Button("Edit it") {
                    check.reveal(issue)
                    close()
                }
                Button("Dismiss") { check.hide([issue]) }
                Menu("More") {
                    if group.count > 1 { Button("Dismiss all") { check.hide(group) } }
                    if let word = issue.dictionaryWord {
                        Button("Add to dictionary") {
                            settings.dictionary = WritingPreferences.clean(settings.dictionary + [word], dictionary: true)
                        }
                    }
                    Button("Turn off “\(issue.ruleLabel)”") {
                        check.disableRule(issue.rule, in: settings)
                    }
                }
            }
        }
    }

    private func applyPieceLanguage(_ lang: String) async {
        defer { savingLanguage = false }
        guard let chrome = check.chrome else {
            pieceLanguage = currentPieceTag
            return
        }
        if let error = await chrome.setPieceLanguage(lang) {
            pieceLanguage = currentPieceTag
            check.notice = error
        } else {
            check.notice = nil
        }
    }

    private func close() {
        check.isOpen = false
        _ = check.chrome?.seam?.focus()
    }
}
