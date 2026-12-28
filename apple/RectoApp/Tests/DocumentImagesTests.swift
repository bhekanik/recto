import AppKit
import Foundation
import RectoEditor
import RectoStore
import SwiftUI
import Testing
import UniformTypeIdentifiers
@testable import Recto
@testable import RectoAuth

@Suite("Images in synced drafts", .serialized)
@MainActor
struct DocumentImagesTests {
    private struct MountedEditorHost: View {
        let settings: StudioSettings
        let chrome: EditorHostController
        let storage: RectoTextStorage
        let auth: RectoAuth?
        let presentation: Presentation
        let editable: Bool
        let uploader: DocumentImageTransfer.UploadHandler

        var body: some View {
            RectoEditorView(
                storage: storage,
                styler: settings.styler(presentation: presentation),
                onAttach: chrome.attach,
                writingController: chrome.writingController
            )
            .modifier(DocumentImages(
                editor: chrome,
                auth: auth,
                editable: editable,
                uploader: uploader
            ))
            .frame(width: 720, height: 400)
        }
    }

    private final class PasteValidationItem: NSObject, NSValidatedUserInterfaceItem {
        var action: Selector? = #selector(NSText.paste(_:))
        var tag: Int = 0
    }

    @MainActor
    private final class ImageDropInfo: NSObject, NSDraggingInfo {
        let draggingPasteboard = NSPasteboard.withUniqueName()
        let draggingDestinationWindow: NSWindow?
        let draggingSource: Any? = nil
        let draggingLocation: NSPoint
        let draggingSourceOperationMask: NSDragOperation = [.copy, .generic]
        let draggingSequenceNumber = 1
        nonisolated var draggedImage: NSImage? { nil }
        var draggedImageLocation: NSPoint { draggingLocation }
        var draggingFormation: NSDraggingFormation = .none
        var animatesToDestination = false
        var numberOfValidItemsForDrop = 1
        var springLoadingHighlight: NSSpringLoadingHighlight = .none

        init(window: NSWindow, location: NSPoint, fileURL: URL) {
            draggingDestinationWindow = window
            draggingLocation = location
            super.init()
            draggingPasteboard.writeObjects([fileURL as NSURL])
        }

        func slideDraggedImage(to screenPoint: NSPoint) {}
        func resetSpringLoading() {}
        func enumerateDraggingItems(
            options enumOpts: NSDraggingItemEnumerationOptions,
            for view: NSView?,
            classes classArray: [AnyClass],
            searchOptions: [NSPasteboard.ReadingOptionKey: Any],
            using block: (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void
        ) {}
    }

    private func pngData() throws -> Data {
        let image = NSImage(size: NSSize(width: 4, height: 4))
        image.lockFocus()
        NSColor.red.setFill()
        NSRect(x: 0, y: 0, width: 4, height: 4).fill()
        image.unlockFocus()
        let tiff = try #require(image.tiffRepresentation)
        let rep = try #require(NSBitmapImageRep(data: tiff))
        return try #require(rep.representation(using: .png, properties: [:]))
    }

    private func drainMainQueue() async {
        await withCheckedContinuation { continuation in
            DispatchQueue.main.async { continuation.resume() }
        }
    }

    private func waitUntil(_ condition: @MainActor () -> Bool) async -> Bool {
        for _ in 0..<200 {
            if condition() { return true }
            try? await Task.sleep(for: .milliseconds(10))
        }
        return condition()
    }

    private func mount(
        markdown: String,
        signedIn: Bool = true,
        presentation: Presentation = .rich,
        editable: Bool = true,
        uploader: @escaping DocumentImageTransfer.UploadHandler
    ) async throws -> (NSWindow, NSTextView, RectoTextStorage, EditorHostController, RectoAuth) {
        _ = NSApplication.shared
        let suite = "com.bhekani.recto.tests.images.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defaults.removePersistentDomain(forName: suite)
        let settings = StudioSettings(defaults: defaults, systemAppearance: { .dark })
        let chrome = EditorHostController(settings: settings)
        let storage = RectoTextStorage(documentId: "img-\(UUID().uuidString)", markdown: markdown)
        let store = try RectoStore.inMemory()
        let auth = RectoAuth(store: store)
        if signedIn {
            auth.convexAuthProvider.activeSessionID = { "session-img" }
            auth.convexAuthProvider.cachedLogin = { true }
            await auth.restoreSessionForTesting(userId: "writer-1")
        }
        let host = NSHostingView(rootView: MountedEditorHost(
            settings: settings,
            chrome: chrome,
            storage: storage,
            auth: auth,
            presentation: presentation,
            editable: editable,
            uploader: uploader
        ))
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 720, height: 400),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        host.layoutSubtreeIfNeeded()
        await drainMainQueue()
        let textView = try #require(storage.textView.nsTextView)
        return (window, textView, storage, chrome, auth)
    }

    @Test("image uploads go to the authenticated deployment’s HTTP action")
    func endpoint() throws {
        #expect(try DocumentImage.endpoint("https://example.convex.cloud").absoluteString
                == "https://example.convex.site/upload-image")
        for address in ["http://example.convex.cloud", "https://example.convex.cloud.invalid", "https://invalid"] {
            #expect(throws: DocumentImageError.self) { try DocumentImage.endpoint(address) }
        }
    }

    @Test("invalid files and oversized files are rejected before an upload")
    func fileLimits() {
        #expect(throws: DocumentImageError.self) { try DocumentImage(Data("text".utf8), name: "photo.png") }
        #expect(throws: DocumentImageError.self) { try DocumentImage(Data(count: 20 * 1024 * 1024 + 1), name: nil) }
    }

    @Test("the filename cannot end the image and start another link")
    func imageText() throws {
        let url = try #require(URL(string: "https://example.com/(photo)"))
        let text = try DocumentImage.markdown(name: "a](bad)\n[b", url: url)
        #expect(text == "![a\\](bad) \\[b](https://example.com/%28photo%29)")
    }

    @Test("typing before or after the image keeps the intended insertion point")
    func mappedRange() {
        let range = NSRange(location: 2, length: 3)
        #expect(DocumentImage.target(range, from: "a cat", to: "👋a cat") == NSRange(location: 4, length: 3))
        #expect(DocumentImage.target(range, from: "a cat", to: "a cat!") == range)
        #expect(DocumentImage.target(range, from: "a cat", to: "a dog") == nil)
    }

    @Test("clipboard PNG paste reaches DocumentImages and inserts markdown")
    func clipboardPNGPaste() async throws {
        var uploaded: [DocumentImage] = []
        let (window, textView, storage, chrome, _) = try await mount(markdown: "Hello world") { image, _, owner in
            #expect(owner == "writer-1")
            uploaded.append(image)
            return try DocumentImage.markdown(name: image.name, url: URL(string: "https://example.com/pasted.png")!)
        }
        defer { chrome.attach(nil); window.close() }
        #expect(window.makeFirstResponder(textView))
        textView.setSelectedRange(NSRange(location: 5, length: 0))

        let png = try pngData()
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setData(png, forType: .png)
        #expect(textView.validateUserInterfaceItem(PasteValidationItem()))

        textView.paste(nil)
        #expect(await waitUntil { storage.markdown.contains("https://example.com/pasted.png") })
        #expect(uploaded.count == 1)
        #expect(uploaded.first?.mime == "image/png")
        #expect(uploaded.first?.data == png)
        #expect(storage.markdown == "Hello![image](https://example.com/pasted.png) world")
    }

    @Test("Finder photo.png file-url paste routes to DocumentImages instead of inserting filename text")
    func finderImageFilePaste() async throws {
        var uploaded: [DocumentImage] = []
        let (window, textView, storage, chrome, _) = try await mount(markdown: "Hello world") { image, _, _ in
            uploaded.append(image)
            return try DocumentImage.markdown(name: image.name, url: URL(string: "https://example.com/photo.png")!)
        }
        defer { chrome.attach(nil); window.close() }
        #expect(window.makeFirstResponder(textView))
        textView.setSelectedRange(NSRange(location: 5, length: 0))

        let folder = FileManager.default.temporaryDirectory.appending(path: "recto-img-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "photo.png")
        let png = try pngData()
        try png.write(to: file)

        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects([file as NSURL])
        NSPasteboard.general.setString("photo.png", forType: .string)

        textView.paste(nil)
        #expect(await waitUntil { storage.markdown.contains("https://example.com/photo.png") })
        #expect(uploaded.count == 1)
        #expect(uploaded.first?.name == "photo")
        #expect(uploaded.first?.mime == "image/png")
        #expect(storage.markdown == "Hello![photo](https://example.com/photo.png) world")
    }

    @Test("Finder photo.png file-url drop routes to DocumentImages instead of inserting a file URL")
    func finderImageFileDrop() async throws {
        var uploaded: [DocumentImage] = []
        let (window, textView, storage, chrome, _) = try await mount(markdown: "Hello world") { image, _, _ in
            uploaded.append(image)
            return try DocumentImage.markdown(name: image.name, url: URL(string: "https://example.com/dropped.png")!)
        }
        defer { chrome.attach(nil); window.close() }

        let folder = FileManager.default.temporaryDirectory.appending(path: "recto-drop-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = folder.appending(path: "photo.png")
        try pngData().write(to: file)

        textView.setSelectedRange(NSRange(location: 5, length: 0))
        let caret = try #require(storage.textView.caretRect())
        let location = textView.convert(NSPoint(x: caret.minX + 1, y: caret.midY), to: nil)
        let drag = ImageDropInfo(window: window, location: location, fileURL: file)
        #expect(textView.draggingEntered(drag) == .copy)
        #expect(textView.draggingUpdated(drag) == .copy)
        #expect(textView.prepareForDragOperation(drag))
        #expect(textView.performDragOperation(drag))
        #expect(await waitUntil { storage.markdown.contains("https://example.com/dropped.png") })
        #expect(uploaded.count == 1)
        #expect(!storage.markdown.contains("file://"))
    }

    @Test("plain text, internal markdown copy, and .md file paste bypass image upload")
    func nonImagePasteInvariants() async throws {
        var uploads = 0
        let (window, textView, storage, chrome, _) = try await mount(markdown: "Start ") { _, _, _ in
            uploads += 1
            return "![bad](https://example.com/bad.png)"
        }
        defer { chrome.attach(nil); window.close() }
        #expect(window.makeFirstResponder(textView))
        textView.setSelectedRange(NSRange(location: 6, length: 0))

        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString("plain", forType: .string)
        NSPasteboard.general.setData(try pngData(), forType: .png)
        textView.paste(nil)
        await drainMainQueue()
        #expect(storage.markdown == "Start plain")
        #expect(uploads == 0)

        let rawType = NSPasteboard.PasteboardType("dev.markdownengine.raw-markdown")
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(" **md**", forType: rawType)
        NSPasteboard.general.setData(try pngData(), forType: .png)
        textView.paste(nil)
        await drainMainQueue()
        #expect(storage.markdown == "Start plain **md**")
        #expect(uploads == 0)

        let folder = FileManager.default.temporaryDirectory.appending(path: "recto-md-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let mdFile = folder.appending(path: "note.md")
        try Data("from file".utf8).write(to: mdFile)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects([mdFile as NSURL])
        textView.paste(nil)
        await drainMainQueue()
        #expect(storage.markdown.contains("from file"))
        #expect(uploads == 0)
    }

    @Test("image paste stays disabled when signed out, in Preview, or during IME composition")
    func imagePasteDisabledGuards() async throws {
        var uploads = 0
        let uploader: DocumentImageTransfer.UploadHandler = { _, _, _ in
            uploads += 1
            return "![x](https://example.com/x.png)"
        }
        let png = try pngData()

        let (signedOutWin, signedOutView, signedOutStorage, signedOutChrome, _) = try await mount(
            markdown: "Hello", signedIn: false, uploader: uploader
        )
        defer { signedOutChrome.attach(nil); signedOutWin.close() }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setData(png, forType: .png)
        signedOutView.paste(nil)
        await drainMainQueue()
        #expect(signedOutStorage.markdown == "Hello")
        #expect(uploads == 0)

        let (previewWin, previewView, previewStorage, previewChrome, _) = try await mount(
            markdown: "Hello", signedIn: true, presentation: .preview, editable: false, uploader: uploader
        )
        defer { previewChrome.attach(nil); previewWin.close() }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setData(png, forType: .png)
        previewView.paste(nil)
        await drainMainQueue()
        #expect(previewStorage.markdown == "Hello")
        #expect(uploads == 0)

        let (imeWin, imeView, _, imeChrome, _) = try await mount(
            markdown: "Hello", signedIn: true, uploader: uploader
        )
        defer { imeChrome.attach(nil); imeWin.close() }
        #expect(imeWin.makeFirstResponder(imeView))
        imeView.setMarkedText("ん", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: 5, length: 0))
        #expect(imeView.hasMarkedText())
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setData(png, forType: .png)
        imeView.paste(nil)
        await drainMainQueue()
        #expect(uploads == 0)
    }
}
