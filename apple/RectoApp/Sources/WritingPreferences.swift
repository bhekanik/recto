import Foundation
import RectoCoreJS

struct WritingPreferences: Equatable, Sendable {
    enum Variety: String, Codable, CaseIterable {
        case auto, american, british, australian, canadian, indian
    }

    enum Audience: String, Codable, CaseIterable {
        case general, informed, expert
    }

    @MainActor
    init(_ settings: StudioSettings) {
        spellcheck = settings.spellcheck
        lint = settings.lint
        lintCategories = Dictionary(uniqueKeysWithValues: LintCategory.allCases.map {
            ($0.rawValue, settings.lintCategories.contains($0))
        })
        englishVariety = settings.englishVariety
        readingAudience = settings.readingAudience
        dictionary = settings.dictionary
        checksOff = settings.checksOff
    }

    let spellcheck: Bool
    let lint: Bool
    let lintCategories: [String: Bool]
    let englishVariety: Variety
    let readingAudience: Audience
    let dictionary: [String]
    let checksOff: [String]

    func options() throws -> String {
        struct Options: Encodable {
            let correctness: Bool
            let style: [String: Bool]?
            let variety: Variety
            let audience: Audience
            let dictionary: [String]
            let checksOff: [String]
        }
        let value = Options(correctness: spellcheck, style: lint ? lintCategories : nil,
                            variety: englishVariety, audience: readingAudience, dictionary: dictionary, checksOff: checksOff)
        return String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }

    static func clean(_ entries: [String], dictionary: Bool) -> [String] {
        var seen = Set<String>()
        let words = entries.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && $0.utf16.count <= 64 && seen.insert($0).inserted }
        guard dictionary else { return Array(words.suffix(200)) }
        var room = 32 * 1024
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        return Array(words.suffix(1500).reversed().prefix { word in
            guard let data = try? encoder.encode(word) else { return false }
            room -= data.count + 1
            return room >= 0
        }.reversed())
    }
}
