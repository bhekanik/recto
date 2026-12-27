import CryptoKit
import Foundation
import RectoCoreJS
import RectoSync

/// The Mac side of `convex/ai`: consent, the writer's key, and the four AI
/// features. Every AI call runs against the server's own copy of the
/// document: the request names the server's current node and the SHA-256 of
/// its Markdown, and `verifySource` refuses anything else. So this Mac's edits
/// are pushed and settled first.
@MainActor
struct AIClient {
    /// Where an AI request starts: the synced head and its exact text.
    struct Source: Equatable {
        let documentId: String
        let nodeId: String
        let markdown: String
        var hash: String { AIClient.sha256(markdown) }
    }

    struct TransformResult: Decodable, Sendable {
        let output: String
    }

    /// One proposed deletion, in UTF-16 offsets of the source it was made for.
    struct LabCut: Decodable, Sendable, Equatable {
        let from: Double
        let to: Double
        let reason: String

        init(from: Double, to: Double, reason: String) {
            self.from = from
            self.to = to
            self.reason = reason
        }
        var range: NSRange { NSRange(location: Int(from), length: Int(to - from)) }
    }

    struct LabFinding: Codable, Sendable, Equatable {
        let from: Int
        let to: Int
        let reason: String
        let suggestion: String?
        var group: Int?
        var worn: Bool?
        var feeling: String?
        var real: String?
        var doubt: String?
        var range: NSRange { NSRange(location: from, length: to - from) }
    }

    struct LabSpan: Codable, Sendable, Equatable {
        let from: Int
        let to: Int
        var range: NSRange { NSRange(location: from, length: to - from) }
    }

    struct ReviewResult: Decodable, Sendable, Equatable {
        let assessment: String
        let findings: [LabFinding]
        let openings: [String]
        let opening: LabSpan?
        let dropped: Double
    }

    struct LabResult: Decodable, Sendable, Equatable {
        let cuts: [LabCut]
        let dropped: Double
    }

    /// `AiReviewSummary`.
    struct ReviewSummary: Decodable, Sendable, Equatable {
        let commentsPlaced: Double
        let commentsTotal: Double
        let editsPlaced: Double
        let editsTotal: Double
    }

    struct Passage: Decodable, Sendable, Equatable, Identifiable {
        let documentId: String
        let title: String
        let text: String
        let charStart: Double
        let charEnd: Double
        let score: Double
        var id: String { "\(documentId)-\(Int(charStart))" }
    }

    enum Failure: LocalizedError, Equatable {
        case notSynced
        case consentRequired
        case keyRequired
        case keyRefused(String)
        case stillRunning
        case message(String)

        var errorDescription: String? {
            switch self {
            case .notSynced: "Some changes haven't synced yet. Assist works on the synced draft. Try again once it has."
            case .consentRequired: "Accept the Assist notice first."
            case .keyRequired: "Add your OpenRouter key to use Assist."
            case .stillRunning:
                "Assist is still working on this document. If it never finishes, you can start again about half an hour after it began."
            case .keyRefused(let text), .message(let text): text
            }
        }
    }

    let cloud: CloudDocumentContext
    /// Identifies these calls in the server's runs and traces.
    static let platform = "mac"

    nonisolated static func sha256(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    // MARK: - Consent and key

    func hasConsent() async throws -> Bool {
        struct Consent: Decodable { let version: Double; let acceptedAt: Double? }
        let consent: Consent = try await cloud.api.query(ConvexFunction.aiConsentGet, args: [:])
        return consent.acceptedAt != nil
    }

    func acceptConsent() async throws {
        struct Consent: Decodable { let version: Double }
        let current: Consent = try await cloud.api.query(ConvexFunction.aiConsentGet, args: [:])
        let _: ConvexVoid = try await cloud.api.mutation(ConvexFunction.aiConsentAccept, args: ["version": .number(current.version)])
    }

    func keyLast4() async throws -> String? {
        struct Status: Decodable { let configured: Bool; let last4: String? }
        let status: Status = try await cloud.api.query(ConvexFunction.aiCredentialsStatus, args: [:])
        return status.configured ? status.last4 : nil
    }

    func saveKey(_ key: String) async throws -> String {
        struct Result: Decodable { let saved: Bool; let last4: String? }
        let result: Result = try await cloud.api.action(ConvexFunction.aiCredentialsSaveKey, args: ["apiKey": .string(key)])
        guard result.saved, let last4 = result.last4 else {
            throw Failure.keyRefused("Another key change took priority. Reopen the key settings to check the saved key.")
        }
        return last4
    }

    func removeKey() async throws {
        let _: ConvexVoid = try await cloud.api.mutation(ConvexFunction.aiCredentialsRemove, args: [:])
    }

    // MARK: - Requests

    /// Push this Mac's edits and name the synced head. `markdown` is what the
    /// editor holds; it must be what the server holds too.
    func source(head: () -> String, markdown: () -> String) async throws -> Source {
        guard let documentId = cloud.convexId, await cloud.syncForExport() else { throw Failure.notSynced }
        return Source(documentId: documentId, nodeId: head(), markdown: markdown())
    }

    enum RecoveryKind: String, Decodable, Sendable {
        case transform, review
    }

    struct Recovery: Decodable, Error, Equatable {
        let requestId: String
        let kind: RecoveryKind
        let status: String
        let output: String?

        var summary: ReviewSummary? {
            guard kind == .review, status == "succeeded", let output else { return nil }
            return try? JSONDecoder().decode(ReviewSummary.self, from: Data(output.utf8))
        }
    }

    func latest(_ kind: RecoveryKind, documentId: String) async throws -> Recovery? {
        try await cloud.api.query(
            ConvexFunction.aiRunsLatestRecoverable, args: ["documentId": .string(documentId), "kind": .string(kind.rawValue)])
    }

    private func clearLabRun(documentId: String) async throws {
        struct Run: Decodable { let requestId: String }
        let run: Run? = try await cloud.api.query(
            ConvexFunction.aiRunsLatestRecoverable, args: ["documentId": .string(documentId), "kind": .string("lab")])
        guard let run else { return }
        guard try await acknowledge(run.requestId) else { throw Failure.stillRunning }
    }

    func acknowledge(_ requestId: String) async throws -> Bool {
        struct Ack: Decodable { let acknowledged: Bool }
        let ack: Ack = try await cloud.api.mutation(ConvexFunction.aiRunsAcknowledge, args: ["requestId": .string(requestId)])
        return ack.acknowledged
    }

    /// `ai/transform:run`, then acknowledge so the result is this Mac's to apply.
    func transform(
        _ source: Source, instruction: String, selection: String, isWanted: () -> Bool
    ) async throws -> String {
        if let prior = try await latest(.transform, documentId: source.documentId) { throw prior }
        guard isWanted() else { throw CancellationError() }
        let requestId = UUID().uuidString
        let result: TransformResult = try await cloud.api.action(ConvexFunction.aiTransformRun, args: [
            "requestId": .string(requestId), "documentId": .string(source.documentId),
            "sourceNodeId": .string(source.nodeId), "sourceHash": .string(source.hash),
            "instruction": .string(instruction), "selection": .string(selection),
            "platform": .string(Self.platform), "traceContent": true,
        ])
        guard try await acknowledge(requestId) else {
            throw Failure.message("The rewrite did not arrive. Try again.")
        }
        return result.output
    }

    /// `ai/lab:run`'s trim pass: exact cuts proposed for `source`, never applied
    /// on the server. A leftover run is only a proposal, so clearing it loses nothing.
    func trim(_ source: Source, target: Int) async throws -> LabResult {
        try await clearLabRun(documentId: source.documentId)
        let requestId = UUID().uuidString
        let result: LabResult = try await cloud.api.action(ConvexFunction.aiLabRun, args: [
            "requestId": .string(requestId), "documentId": .string(source.documentId),
            "sourceNodeId": .string(source.nodeId), "sourceHash": .string(source.hash),
            "target": .number(Double(target)), "platform": .string(Self.platform), "traceContent": true,
        ])
        guard try await acknowledge(requestId) else {
            throw Failure.message("The suggested cuts did not arrive. Try again.")
        }
        return result
    }

    /// `ai/lab:alternatives`: other wordings for `passage`, which sits at
    /// `from` (UTF-16) in `source`.
    func alternatives(_ source: Source, passage: String, from: Int, scope: String) async throws -> [String] {
        struct Result: Decodable { let alternatives: [String] }
        try await clearLabRun(documentId: source.documentId)
        let requestId = UUID().uuidString
        let result: Result = try await cloud.api.action(ConvexFunction.aiLabAlternatives, args: [
            "requestId": .string(requestId), "documentId": .string(source.documentId),
            "sourceNodeId": .string(source.nodeId), "sourceHash": .string(source.hash),
            "passage": .string(passage), "passageFrom": .number(Double(from)), "scope": .string(scope),
            "platform": .string(Self.platform), "traceContent": true,
        ])
        guard try await acknowledge(requestId) else {
            throw Failure.message("The suggested wordings did not arrive. Try again.")
        }
        return result.alternatives
    }

    /// `ai/lab:review`: an assessment and exact findings for one editorial pass.
    func labReview(_ source: Source, pass: String) async throws -> ReviewResult {
        try await clearLabRun(documentId: source.documentId)
        let requestId = UUID().uuidString
        let result: ReviewResult = try await cloud.api.action(ConvexFunction.aiLabReview, args: [
            "requestId": .string(requestId), "documentId": .string(source.documentId),
            "sourceNodeId": .string(source.nodeId), "sourceHash": .string(source.hash),
            "pass": .string(pass), "platform": .string(Self.platform), "traceContent": true,
        ])
        guard try await acknowledge(requestId) else {
            throw Failure.message("The review did not arrive. Try again.")
        }
        return result
    }

    /// `ai/review:run`: comments and a suggestion branch land on the server.
    func review(_ source: Source) async throws -> ReviewSummary {
        if let prior = try await latest(.review, documentId: source.documentId) { throw prior }
        let requestId = UUID().uuidString
        let summary: ReviewSummary = try await cloud.api.action(ConvexFunction.aiReviewRun, args: [
            "requestId": .string(requestId), "documentId": .string(source.documentId),
            "sourceNodeId": .string(source.nodeId), "sourceHash": .string(source.hash),
            "text": .string(source.markdown), "platform": .string(Self.platform), "traceContent": true,
        ])
        _ = try? await acknowledge(requestId)
        return summary
    }

    /// Embeddings, 16 texts per run as on the web. The request id is derived
    /// from the batch, so a retried batch is the same request.
    func embed(_ source: Source, texts: [String], purpose: String) async throws -> [[Double]] {
        var vectors: [[Double]] = []
        for offset in stride(from: 0, to: texts.count, by: 16) {
            let batch = Array(texts[offset..<min(offset + 16, texts.count)])
            let identity = [purpose, source.documentId, source.nodeId, source.hash, String(offset)] + batch
            let requestId = "embed:\(purpose):\(Self.sha256(identity.joined(separator: "\u{1F}")))"
            let result: [[Double]] = try await cloud.api.action(ConvexFunction.aiEmbedRun, args: [
                "requestId": .string(requestId), "documentId": .string(source.documentId),
                "sourceNodeId": .string(source.nodeId), "sourceHash": .string(source.hash),
                "inputs": .array(batch.map(ConvexValue.string)),
                "platform": .string(Self.platform), "traceContent": true,
            ])
            vectors += result
        }
        return vectors
    }

    /// Related passages from the writer's other drafts, for `query` (the
    /// section at the caret, as the web now uses).
    func related(_ source: Source, query: String) async throws -> [Passage] {
        let trimmed = String(query.trimmingCharacters(in: .whitespacesAndNewlines).prefix(4_000))
        guard !trimmed.isEmpty, let vector = try await embed(source, texts: [trimmed], purpose: "query").first else { return [] }
        return try await cloud.api.action(ConvexFunction.embeddingsSearchByVector, args: [
            "vector": .array(vector.map(ConvexValue.number)), "excludeDocumentId": .string(source.documentId),
        ])
    }

    /// Re-embed the whole draft and replace its stored chunks. Returns the count.
    func reindex(_ source: Source) async throws -> Int {
        let chunks = try await SharedRectoCore.core().chunk(source.markdown)
        let vectors = chunks.isEmpty ? [] : try await embed(source, texts: chunks.map(\.text), purpose: "reindex")
        guard vectors.count == chunks.count else { throw Failure.message("Embedding count did not match chunk count.") }
        let _: ConvexVoid = try await cloud.api.mutation(ConvexFunction.embeddingsReplaceChunks, args: [
            "documentId": .string(source.documentId), "embeddedNodeId": .string(source.nodeId),
            "expectedMarkdown": .string(source.markdown),
            "chunks": .array(zip(chunks, vectors).map { chunk, vector in
                ["charStart": .number(Double(chunk.charStart)), "charEnd": .number(Double(chunk.charEnd)),
                 "text": .string(chunk.text), "embedding": .array(vector.map(ConvexValue.number))]
            }),
        ])
        return chunks.count
    }

    /// The server's refusals, in words the writer can act on (the web's
    /// `lib/ai/explain-error.ts`). The server's own message never shows: it
    /// names requests, providers and nodes.
    static func explain(_ error: any Error) -> any Error {
        guard let remote = error as? RemoteCallError, let code = remote.code else { return error }
        switch code {
        case "ai_consent_required": return Failure.consentRequired
        case "ai_credential_required": return Failure.keyRequired
        case "ai_credential_refused":
            return Failure.keyRefused("OpenRouter refused your key. Replace it, then try again.")
        case "ai_credential_unreadable":
            return Failure.keyRefused("Your saved OpenRouter key can no longer be read. Add it again, then try again.")
        case "ai_credit_required":
            return Failure.message("Your OpenRouter account has no credit left. Add credit there, then try again.")
        case "ai_provider_unavailable":
            return Failure.message("OpenRouter could not answer. Try again in a minute.")
        case "ai_request_invalid":
            return Failure.message(
                "OpenRouter did not accept this request. The same request will fail again. A shorter passage may work.")
        case "ai_request_refused":
            return Failure.message(
                "OpenRouter blocked this request. Your key may be over its limit, or the text may break a content rule.")
        case "document_shared": return Failure.message("Assist is off while a document is shared.")
        case "document_changed": return Failure.message("The document changed while the request started. Try again.")
        case "ai_rate_limited": return Failure.message("Too many Assist requests. Wait a minute and try again.")
        case "request_in_progress", "request_outcome_unknown": return Failure.stillRunning
        case "document_not_found": return Failure.message("This document is no longer available.")
        case "unauthenticated": return Failure.message("Sign in again to use Assist.")
        default: return Failure.message("Assist couldn’t finish. Try again.")
        }
    }

    /// Why the key was not saved (`explainSaveFailure` on the web).
    static func explainKey(_ error: any Error) -> String {
        switch (error as? RemoteCallError)?.code {
        case "invalid_ai_credential": "OpenRouter did not accept this key. Check it, then try again."
        case "ai_provider_unavailable":
            "OpenRouter did not answer, so the key was not saved. Try again in a minute."
        case "ai_credentials_unavailable": "Recto cannot save keys right now. Try again later."
        default: "The key was not saved. Check your connection, then try again."
        }
    }
}
