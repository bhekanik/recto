import RectoCoreJS
import SwiftUI

@MainActor
@Observable
final class DocumentFieldsState {
    var isPresented = false
}

struct DocumentFieldsPresenter: ViewModifier {
    let editor: EditorHostController

    func body(content: Content) -> some View {
        @Bindable var state = editor.documentFields
        content.sheet(isPresented: $state.isPresented) {
            DocumentFieldsSheet(editor: editor)
        }
    }
}

private struct DocumentFieldsSheet: View {
    let editor: EditorHostController
    @Environment(\.dismiss) private var dismiss
    @State private var fields: RectoCore.DocumentFields?
    @State private var error: String?
    @State private var saving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Title and email fields").font(.headline)
            if let fields = Binding($fields) {
                Form {
                    TextField("Title", text: fields.title)
                    TextField("Subtitle", text: fields.subtitle)
                    TextField("Email subject", text: fields.subject)
                    TextField("Preview text", text: fields.preview)
                    Picker("This piece", selection: Binding(
                        get: { WritingPreferences.Variety.normalizedPieceTag(fields.lang.wrappedValue) },
                        set: { fields.lang.wrappedValue = $0 }
                    )) {
                        Text("Default language").tag("")
                        ForEach(WritingPreferences.Variety.explicit, id: \.self) { variety in
                            Text(variety.displayLabel).tag(variety.langTag)
                        }
                        let current = WritingPreferences.Variety.normalizedPieceTag(fields.lang.wrappedValue)
                        if !current.isEmpty,
                           !WritingPreferences.Variety.explicit.contains(where: { $0.langTag == current }) {
                            Text("Other (\(current))").tag(current)
                        }
                    }
                }
                .disabled(saving)
            } else if error == nil {
                ProgressView()
            }
            if let error {
                VStack(alignment: .leading, spacing: 6) {
                    Text(error).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                    if fields == nil {
                        Button("Try again") { Task { await loadFields() } }
                            .controlSize(.small)
                    }
                }
            }
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction).disabled(saving)
                Button("Save") {
                    guard let fields, !saving else { return }
                    saving = true
                    Task { await save(fields) }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(fields == nil || saving)
            }
        }
        .padding(20)
        .frame(width: 460)
        .interactiveDismissDisabled(saving)
        .task { await loadFields() }
    }

    private func loadFields() async {
        error = nil
        guard let source = editor.markdown else {
            error = "The document is not ready yet. Try again once it opens."
            return
        }
        do {
            fields = try await SharedRectoCore.core().documentFields(source)
        } catch {
            self.error = "Couldn’t read the document fields. Try again, or edit them in Markdown."
        }
    }

    private func save(_ fields: RectoCore.DocumentFields) async {
        defer { saving = false }
        guard let source = editor.markdown else {
            error = "The document is no longer open."
            return
        }
        do {
            let prefix = try await SharedRectoCore.core().updatedHeader(source, fields: fields)
            guard let seam = editor.seam, seam.text.utf8.elementsEqual(source.utf8),
                  let view = seam.nsTextView, !view.hasMarkedText() else {
                error = "The document changed. Try saving again."
                return
            }
            if !prefix.utf8.elementsEqual(fields.frontmatter.utf8) {
                let previous = fields.frontmatter.utf16.count
                let range = seam.selectedRange
                let selection = range.location >= previous
                    ? NSRange(location: range.location - previous + prefix.utf16.count, length: range.length)
                    : NSRange(location: prefix.utf16.count, length: 0)
                guard editor.writingController.replace(
                    NSRange(location: 0, length: previous), with: prefix,
                    selection: selection, actionName: "Edit document fields")
                else {
                    error = "Couldn’t save the fields. Check that the document is editable."
                    return
                }
            }
            dismiss()
        } catch {
            self.error = "Couldn’t save the fields. Reopen them to check for changes."
        }
    }
}
