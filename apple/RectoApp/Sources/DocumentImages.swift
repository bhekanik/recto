import AppKit
import ImageIO
import Observation
import RectoAuth
import RectoEditor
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

enum DocumentImagePasteboard {
    enum Item {
        case data(Data, name: String?)
        case file(URL)
        case tooMany
    }

    private static let rawMarkdownType = NSPasteboard.PasteboardType("dev.markdownengine.raw-markdown")
    private static let preferredImageTypes: [NSPasteboard.PasteboardType] = [
        .png,
        NSPasteboard.PasteboardType(UTType.jpeg.identifier),
        NSPasteboard.PasteboardType(UTType.webP.identifier),
        NSPasteboard.PasteboardType(UTType.gif.identifier),
        NSPasteboard.PasteboardType(UTType.heic.identifier),
        .tiff,
    ]

    static func hasImage(on pasteboard: NSPasteboard) -> Bool {
        let types = pasteboard.types ?? []
        if types.contains(rawMarkdownType) { return false }
        let urls = fileURLs(on: pasteboard)
        if !urls.isEmpty {
            return urls.allSatisfy(isImageFileURL)
        }
        if hasNonImageTextPayload(types: types, pasteboard: pasteboard) { return false }
        return !imageTypes(in: types).isEmpty
    }

    static func extract(from pasteboard: NSPasteboard) -> Item? {
        let types = pasteboard.types ?? []
        if types.contains(rawMarkdownType) { return nil }
        let urls = fileURLs(on: pasteboard)
        if !urls.isEmpty {
            guard urls.allSatisfy(isImageFileURL) else { return nil }
            if urls.count > 1 { return .tooMany }
            return .file(urls[0])
        }
        if hasNonImageTextPayload(types: types, pasteboard: pasteboard) { return nil }
        for type in imageTypes(in: types) {
            if let data = pasteboard.data(forType: type), !data.isEmpty {
                return .data(data, name: nil)
            }
        }
        return nil
    }

    private static func fileURLs(on pasteboard: NSPasteboard) -> [URL] {
        (pasteboard.readObjects(
            forClasses: [NSURL.self],
            options: [.urlReadingFileURLsOnly: true]
        ) as? [URL] ?? []).filter(\.isFileURL)
    }

    private static func isImageFileURL(_ url: URL) -> Bool {
        if let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .contentTypeKey]) {
            if values.isDirectory == true { return false }
            if let type = values.contentType { return type.conforms(to: .image) }
        }
        guard !url.pathExtension.isEmpty,
              let type = UTType(filenameExtension: url.pathExtension) else { return false }
        return type.conforms(to: .image)
    }

    private static func hasNonImageTextPayload(types: [NSPasteboard.PasteboardType], pasteboard: NSPasteboard) -> Bool {
        if types.contains(.rtf) || types.contains(.rtfd) { return true }
        if let text = pasteboard.string(forType: .string),
           !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return true
        }
        return false
    }

    private static func imageTypes(in types: [NSPasteboard.PasteboardType]) -> [NSPasteboard.PasteboardType] {
        preferredImageTypes.filter { types.contains($0) }
            + types.filter { type in
                !preferredImageTypes.contains(type) && UTType(type.rawValue)?.conforms(to: .image) == true
            }
    }
}

@MainActor
@Observable
final class DocumentImageTransfer: RectoImageTransferHandler {
    typealias UploadHandler = @MainActor (DocumentImage, RectoAuth, String) async throws -> String

    var error: String?
    private(set) var upload: Task<Void, Never>?
    @ObservationIgnored private weak var editor: EditorHostController?
    @ObservationIgnored private weak var auth: RectoAuth?
    @ObservationIgnored private var editable = false
    @ObservationIgnored private var uploader: UploadHandler = { image, auth, owner in
        try await image.upload(auth: auth, owner: owner)
    }

    func configure(
        editor: EditorHostController,
        auth: RectoAuth?,
        editable: Bool,
        uploader: @escaping UploadHandler
    ) {
        self.editor = editor
        self.auth = auth
        self.editable = editable
        self.uploader = uploader
        if editor.imageTransferHandler !== self {
            editor.imageTransferHandler = self
        }
    }

    func detach(from editor: EditorHostController) {
        upload?.cancel()
        upload = nil
        if editor.imageTransferHandler === self {
            editor.imageTransferHandler = nil
        }
    }

    func canPasteImage(from pasteboard: NSPasteboard, in textView: NSTextView) -> Bool {
        guard canReceive(in: textView) != nil else { return false }
        return DocumentImagePasteboard.hasImage(on: pasteboard)
    }

    func pasteImage(from pasteboard: NSPasteboard, in textView: NSTextView) -> Bool {
        guard let (editor, auth, owner) = canReceive(in: textView),
              let item = DocumentImagePasteboard.extract(from: pasteboard) else { return false }
        return start(item: item, selection: textView.selectedRange(), in: textView, editor: editor, auth: auth, owner: owner)
    }

    func canDropImage(from pasteboard: NSPasteboard, in textView: NSTextView) -> Bool {
        guard canReceive(in: textView) != nil else { return false }
        return DocumentImagePasteboard.hasImage(on: pasteboard)
    }

    func dropImage(from pasteboard: NSPasteboard, at windowPoint: NSPoint, in textView: NSTextView) -> Bool {
        guard let (editor, auth, owner) = canReceive(in: textView),
              let item = DocumentImagePasteboard.extract(from: pasteboard) else { return false }
        let local = textView.convert(windowPoint, from: nil)
        let selection = NSRange(location: textView.characterIndexForInsertion(at: local), length: 0)
        return start(item: item, selection: selection, in: textView, editor: editor, auth: auth, owner: owner)
    }

    func acceptProviders(_ providers: [NSItemProvider], at point: CGPoint?) -> Bool {
        guard let editor, let view = editor.seam?.nsTextView,
              let (_, auth, owner) = canReceive(in: view),
              let provider = providers.first else { return false }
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
        let name = provider.suggestedName
        let identifier = provider.registeredTypeIdentifiers.first {
            UTType($0)?.conforms(to: .image) == true
        } ?? UTType.image.identifier
        let source = view.string
        let uploader = self.uploader
        upload = Task { @MainActor [weak self] in
            defer { self?.upload = nil }
            do {
                let bytes: Data = try await withCheckedThrowingContinuation { continuation in
                    provider.loadDataRepresentation(forTypeIdentifier: identifier) { data, _ in
                        if let data { continuation.resume(returning: data) }
                        else { continuation.resume(throwing: DocumentImageError.invalid) }
                    }
                }
                try Task.checkCancellation()
                let image = try DocumentImage(bytes, name: name)
                let markdown = try await uploader(image, auth, owner)
                try self?.insert(markdown, selection: selection, source: source, view: view, editor: editor)
            } catch {
                if !Task.isCancelled {
                    self?.error = (error as? DocumentImageError ?? .unavailable).localizedDescription
                }
            }
        }
        return true
    }

    private func canReceive(in view: NSTextView) -> (EditorHostController, RectoAuth, String)? {
        guard editable, let editor, let auth, case .signedIn(let owner) = auth.status,
              editor.seam?.nsTextView === view, view.isEditable, !view.hasMarkedText() else { return nil }
        return (editor, auth, owner)
    }

    private func start(
        item: DocumentImagePasteboard.Item,
        selection: NSRange,
        in view: NSTextView,
        editor: EditorHostController,
        auth: RectoAuth,
        owner: String
    ) -> Bool {
        guard upload == nil else {
            error = "Add one image at a time."
            return true
        }
        switch item {
        case .tooMany:
            error = "Add one image at a time."
            return true
        case .data(let bytes, let name):
            launchUpload(selection: selection, source: view.string, view: view, editor: editor, auth: auth, owner: owner) {
                try DocumentImage(bytes, name: name)
            }
            return true
        case .file(let url):
            launchUpload(selection: selection, source: view.string, view: view, editor: editor, auth: auth, owner: owner) {
                let bytes: Data = try await Task.detached(priority: .userInitiated) {
                    if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                       size > 20 * 1024 * 1024 {
                        throw DocumentImageError.tooLarge
                    }
                    do { return try Data(contentsOf: url) }
                    catch { throw DocumentImageError.invalid }
                }.value
                return try DocumentImage(bytes, name: url.lastPathComponent)
            }
            return true
        }
    }

    private func launchUpload(
        selection: NSRange,
        source: String,
        view: NSTextView,
        editor: EditorHostController,
        auth: RectoAuth,
        owner: String,
        load: @escaping @MainActor () async throws -> DocumentImage
    ) {
        let uploader = self.uploader
        upload = Task { @MainActor [weak self] in
            defer { self?.upload = nil }
            do {
                let image = try await load()
                try Task.checkCancellation()
                let markdown = try await uploader(image, auth, owner)
                try self?.insert(markdown, selection: selection, source: source, view: view, editor: editor)
            } catch {
                if !Task.isCancelled {
                    self?.error = (error as? DocumentImageError ?? .unavailable).localizedDescription
                }
            }
        }
    }

    private func insert(
        _ markdown: String,
        selection: NSRange,
        source: String,
        view: NSTextView,
        editor: EditorHostController
    ) throws {
        try Task.checkCancellation()
        guard view === editor.seam?.nsTextView, view.isEditable, !view.hasMarkedText(),
              let range = DocumentImage.target(selection, from: source, to: view.string),
              editor.writingController.replace(
                range, with: markdown,
                selection: NSRange(location: range.location + markdown.utf16.count, length: 0),
                actionName: "Insert image") else { throw DocumentImageError.changed }
    }
}

struct DocumentImages: ViewModifier {
    let editor: EditorHostController
    let auth: RectoAuth?
    let editable: Bool
    let uploader: DocumentImageTransfer.UploadHandler
    @State private var transfer = DocumentImageTransfer()

    init(
        editor: EditorHostController,
        auth: RectoAuth?,
        editable: Bool,
        uploader: @escaping DocumentImageTransfer.UploadHandler = { image, auth, owner in
            try await image.upload(auth: auth, owner: owner)
        }
    ) {
        self.editor = editor
        self.auth = auth
        self.editable = editable
        self.uploader = uploader
    }

    func body(content: Content) -> some View {
        content
            .onDrop(of: [.image], isTargeted: nil) { providers, location in
                transfer.acceptProviders(providers, at: location)
            }
            .overlay(alignment: .topTrailing) {
                if transfer.upload != nil {
                    ProgressView("Uploading image…").padding().background(.regularMaterial)
                }
            }
            .alert("Image not added", isPresented: Binding(
                get: { transfer.error != nil }, set: { if !$0 { transfer.error = nil } }
            )) { Button("OK") { transfer.error = nil } } message: { Text(transfer.error ?? "") }
            .onAppear {
                transfer.configure(editor: editor, auth: auth, editable: editable, uploader: uploader)
            }
            .onChange(of: editable) { _, newValue in
                transfer.configure(editor: editor, auth: auth, editable: newValue, uploader: uploader)
            }
            .onDisappear { transfer.detach(from: editor) }
    }
}
