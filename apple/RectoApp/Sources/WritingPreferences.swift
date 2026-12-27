import Foundation
import RectoCoreJS

struct WritingPreferences: Equatable, Sendable {
    enum Variety: String, Codable, CaseIterable {
        case auto, american, british, australian, canadian, indian

        static let explicit: [Variety] = [.american, .british, .australian, .canadian, .indian]

        var langTag: String {
            switch self {
            case .auto: ""
            case .american: "en-US"
            case .british: "en-GB"
            case .australian: "en-AU"
            case .canadian: "en-CA"
            case .indian: "en-IN"
            }
        }

        var displayLabel: String {
            switch self {
            case .auto: "Automatic"
            case .american: "American English"
            case .british: "British English"
            case .australian: "Australian English"
            case .canadian: "Canadian English"
            case .indian: "Indian English"
            }
        }

        static func normalizedPieceTag(_ raw: String?) -> String {
            let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return "" }
            let lower = trimmed.lowercased()
            if let direct = explicit.first(where: { $0.rawValue == lower }) {
                return direct.langTag
            }
            let normalized = trimmed.replacingOccurrences(of: "_", with: "-")
            let parts = normalized.split(separator: "-").map(String.init)
            if parts.first?.lowercased() == "en" {
                let region = parts.dropFirst().last { $0.count == 2 && $0.allSatisfy(\.isLetter) }?.uppercased()
                switch region {
                case nil, "US", "PH", "LR": return Variety.american.langTag
                case "AU": return Variety.australian.langTag
                case "CA": return Variety.canadian.langTag
                case "IN": return Variety.indian.langTag
                default: return Variety.british.langTag
                }
            }
            return normalized
        }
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
