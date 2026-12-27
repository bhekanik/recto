import AppKit
import ImageIO
import RectoAuth
import RectoHistory
import SwiftUI
import UniformTypeIdentifiers

enum DocumentImageError: LocalizedError {
    case invalid, tooLarge, changed, signedOut, unavailable

    var errorDescription: String? {
        switch self {
        case .invalid: "Choose an image file."
        case .tooLarge: "This image exceeds the 20 MB limit."
        case .changed: "The text around the image changed. Add the image again."
        case .signedOut: "Sign in to add an image."
        case .unavailable: "Couldn’t upload the image. Check your connection and try again."
        }
    }
}

struct DocumentImage {
    let data: Data
    let mime: String
    let name: String

    init(_ data: Data, name: String?) throws {
        guard data.count <= 20 * 1024 * 1024 else { throw DocumentImageError.tooLarge }
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetCount(source) > 0, let id = CGImageSourceGetType(source),
              let type = UTType(id as String), type.conforms(to: .image),
              let mime = type.preferredMIMEType else { throw DocumentImageError.invalid }
        self.data = data
        self.mime = mime
        self.name = name.map { ($0 as NSString).deletingPathExtension } ?? "image"
    }

    static func endpoint(_ deployment: String) throws -> URL {
        guard let host = URL(string: deployment)?.host, host.hasSuffix(".convex.cloud"),
              AppConfiguration.isValidHTTPSURL(deployment),
              let url = URL(string: "https://\(host.dropLast(6)).site/upload-image")
        else { throw DocumentImageError.unavailable }
        return url
    }

    static func markdown(name: String, url: URL) throws -> String {
        guard url.scheme == "https", url.host != nil else { throw DocumentImageError.invalid }
        let label = name.components(separatedBy: .newlines).joined(separator: " ")
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "[", with: "\\[")
            .replacingOccurrences(of: "]", with: "\\]")
        let destination = url.absoluteString.replacingOccurrences(of: "(", with: "%28")
            .replacingOccurrences(of: ")", with: "%29")
        return "![\(label.isEmpty ? "image" : label)](\(destination))"
    }

    static func target(_ selection: NSRange, from original: String, to current: String) -> NSRange? {
        guard selection.location <= original.utf16.count,
              selection.length <= original.utf16.count - selection.location else { return nil }
        if original.utf8.elementsEqual(current.utf8) { return selection }
        let change = computePatch(original, current)
        if change.from >= NSMaxRange(selection) { return selection }
        guard change.to <= selection.location else { return nil }
        return NSRange(location: selection.location + change.insert.count - (change.to - change.from),
                       length: selection.length)
    }

    @MainActor
    func upload(auth: RectoAuth, owner: String) async throws -> String {
        struct Response: Decodable { let url: URL }
        let expected = AuthStatus.signedIn(userId: owner)
        guard auth.status == expected else { throw DocumentImageError.signedOut }
        let url = try Self.endpoint(AppConfiguration().convexURL)
        let token = try await auth.convexAuthProvider.loginFromCache { _ in }
        guard auth.status == expected, JWTClaims(token: token)?.subject == owner else {
            throw DocumentImageError.signedOut
        }
        try Task.checkCancellation()
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue(mime, forHTTPHeaderField: "Content-Type")
        let (result, response) = try await URLSession.shared.upload(for: request, from: data)
        guard auth.status == expected else { throw DocumentImageError.signedOut }
        guard let http = response as? HTTPURLResponse else { throw DocumentImageError.unavailable }
        if http.statusCode == 413 { throw DocumentImageError.tooLarge }
        guard http.statusCode == 200 else { throw DocumentImageError.unavailable }
        let saved = try JSONDecoder().decode(Response.self, from: result)
        return try Self.markdown(name: name, url: saved.url)
    }
}

struct DocumentImages: ViewModifier {
    let editor: EditorHostController
    let auth: RectoAuth?
    let editable: Bool
    @State private var error: String?
    @State private var upload: Task<Void, Never>?

    func body(content: Content) -> some View {
        content
            .onPasteCommand(of: [.image]) { providers in
                _ = accept(providers, at: nil)
            }
            .onDrop(of: [.image], isTargeted: nil) { providers, location in
                accept(providers, at: location)
            }
            .overlay(alignment: .topTrailing) {
                if upload != nil {
                    ProgressView("Uploading image…").padding().background(.regularMaterial)
                }
            }
            .alert("Image not added", isPresented: Binding(
                get: { error != nil }, set: { if !$0 { error = nil } }
            )) { Button("OK") { error = nil } } message: { Text(error ?? "") }
            .onDisappear { upload?.cancel() }
    }

    private func accept(_ providers: [NSItemProvider], at point: CGPoint?) -> Bool {
        guard editable, let auth, case .signedIn(let owner) = auth.status,
              let provider = providers.first, let view = editor.seam?.nsTextView, view.isEditable,
              !view.hasMarkedText() else { return false }
        guard upload == nil, providers.count == 1 else {
            error = "Add one image at a time."
            return true
        }
        var selection = view.selectedRange()
        if let point, let scroll = view.enclosingScrollView {
            let origin = scroll.contentView.bounds.origin
            let local = view.convert(CGPoint(x: point.x + origin.x, y: point.y + origin.y), from: scroll.contentView)
            selection = NSRange(location: view.characterIndexForInsertion(at: local), length: 0)
        }
        let source = view.string
        let name = provider.suggestedName
        let identifier = provider.registeredTypeIdentifiers.first {
            UTType($0)?.conforms(to: .image) == true
        } ?? UTType.image.identifier
        upload = Task { @MainActor in
            defer { upload = nil }
            do {
                let bytes: Data = try await withCheckedThrowingContinuation { continuation in
                    provider.loadDataRepresentation(forTypeIdentifier: identifier) { data, _ in
                        if let data { continuation.resume(returning: data) }
                        else { continuation.resume(throwing: DocumentImageError.invalid) }
                    }
                }
                try Task.checkCancellation()
                let image = try DocumentImage(bytes, name: name)
                let markdown = try await image.upload(auth: auth, owner: owner)
                try Task.checkCancellation()
                guard view === editor.seam?.nsTextView, !view.hasMarkedText(),
                      let range = DocumentImage.target(selection, from: source, to: view.string),
                      editor.writingController.replace(
                        range, with: markdown,
                        selection: NSRange(location: range.location + markdown.utf16.count, length: 0),
                        actionName: "Insert image") else { throw DocumentImageError.changed }
            } catch {
                if !Task.isCancelled {
                    self.error = (error as? DocumentImageError ?? .unavailable).localizedDescription
                }
            }
        }
        return true
    }
}
