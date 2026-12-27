import AppKit
import Foundation
import RectoCoreJS
import RectoSync
import UniformTypeIdentifiers

/// The native form of `lib/export/file.ts`: an `NSSavePanel` in place of the
/// web's synthetic download, writing what the writer already holds on this Mac.
@MainActor
enum ExportController {
    /// Export as `.md` — the canonical Markdown string, no BOM.
    static func exportMarkdown(markdown: String, title: String, window: NSWindow?) {
        guard let url = savePanel(named: ExportFile.safeFilename(title), extension: "md", window: window)
        else { return }
        do {
            try Data(markdown.utf8).write(to: url, options: .atomic)
        } catch {
            presentError("Couldn't export Markdown.", error, window: window)
        }
    }

    /// Export as rich text — the self-contained standalone HTML document.
    static func exportHtml(markdown: String, title: String, window: NSWindow?) async {
        guard let url = savePanel(named: ExportFile.safeFilename(title), extension: "html", window: window)
        else { return }
        do {
            let html = try await ExportFile.exportHtml(markdown: markdown, title: title, core: SharedRectoCore.core())
            try Data(html.utf8).write(to: url, options: .atomic)
        } catch {
            presentError("Couldn't export .html.", error, window: window)
        }
    }

    static func exportDocx(markdown: String, title: String, window: NSWindow?) async {
        guard let url = savePanel(named: ExportFile.safeFilename(title), extension: "docx", window: window)
        else { return }
        do {
            let data = try await WordExport.render(markdown: markdown, title: title)
            try data.write(to: url, options: .atomic)
        } catch {
            presentError("Couldn't export .docx.", error.localizedDescription)
        }
    }

    /// The web's `copyAsRichText`: one clear, then both representations of the
    /// same item — the rendered HTML and the Markdown source — so a paste
    /// target picks the one it wants.
    static func copyRich(markdown: String, pasteboard: NSPasteboard, window: NSWindow?) async {
        do {
            let html = try await SharedRectoCore.core().htmlFromMarkdown(markdown)
            pasteboard.clearContents()
            pasteboard.setString(html, forType: .html)
            pasteboard.setString(markdown, forType: .string)
        } catch {
            presentError("Couldn't copy as rich text — use Copy as Markdown instead.", error, window: window)
        }
    }

    // MARK: - Save panel

    private static func savePanel(named name: String, extension ext: String, window: NSWindow?) -> URL? {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = "\(name).\(ext)"
        if let type = UTType(filenameExtension: ext) {
            panel.allowedContentTypes = [type]
        }
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        return url
    }

    /// Errors reach the writer the way the web's toasts do, as one line saying
    /// what failed — the reasons (core not loaded, server refusal, HTTP) all
    /// read better as the error's own description.
    static func presentError(_ headline: String, _ error: any Error, window: NSWindow?) {
        presentError(headline, writerMessage(error, otherwise: "Check that you’re online, then try again."))
    }

    static func presentError(_ headline: String, _ message: String) {
        let alert = NSAlert()
        alert.messageText = headline
        alert.informativeText = message
        alert.runModal()
    }
}
