import AppKit
import ObjectiveC
import UniformTypeIdentifiers

@MainActor
public protocol RectoImageTransferHandler: AnyObject {
    func canPasteImage(from pasteboard: NSPasteboard, in textView: NSTextView) -> Bool
    func pasteImage(from pasteboard: NSPasteboard, in textView: NSTextView) -> Bool
    func canDropImage(from pasteboard: NSPasteboard, in textView: NSTextView) -> Bool
    func dropImage(from pasteboard: NSPasteboard, at windowPoint: NSPoint, in textView: NSTextView) -> Bool
}

@MainActor
enum RectoImageTransferBridge {
    private final class WeakBox {
        weak var value: (any RectoImageTransferHandler)?
        init(_ value: any RectoImageTransferHandler) { self.value = value }
    }

    private static var hookedClasses: Set<ObjectIdentifier> = []
    private static let handlers = NSMapTable<NSTextView, WeakBox>.weakToStrongObjects()
    private static let draggedImageTypes: [NSPasteboard.PasteboardType] = [
        .fileURL,
        .png,
        NSPasteboard.PasteboardType(UTType.jpeg.identifier),
        NSPasteboard.PasteboardType(UTType.webP.identifier),
        NSPasteboard.PasteboardType(UTType.gif.identifier),
        NSPasteboard.PasteboardType(UTType.heic.identifier),
        .tiff,
    ]

    static func install(_ handler: (any RectoImageTransferHandler)?, on textView: NSTextView) {
        if let handler {
            hookIfNeeded(textView)
            handlers.setObject(WeakBox(handler), forKey: textView)
            let existing = textView.registeredDraggedTypes
            let missing = draggedImageTypes.filter { !existing.contains($0) }
            if !missing.isEmpty {
                textView.registerForDraggedTypes(existing + missing)
            }
        } else {
            handlers.removeObject(forKey: textView)
        }
    }

    private static func handler(for textView: NSTextView) -> (any RectoImageTransferHandler)? {
        guard let box = handlers.object(forKey: textView) else { return nil }
        if box.value == nil {
            handlers.removeObject(forKey: textView)
            return nil
        }
        return box.value
    }

    private static func hookIfNeeded(_ textView: NSTextView) {
        let cls: AnyClass = type(of: textView)
        guard cls != NSTextView.self else { return }
        let id = ObjectIdentifier(cls)
        guard hookedClasses.insert(id).inserted else { return }
        hookPaste(cls)
        hookValidate(cls)
        hookDragOperation(cls, selector: #selector(NSDraggingDestination.draggingEntered(_:)))
        hookDragOperation(cls, selector: #selector(NSDraggingDestination.draggingUpdated(_:)))
        hookPrepareDrag(cls)
        hookPerformDrag(cls)
    }

    private static func replace(
        cls: AnyClass,
        selector: Selector,
        method: Method,
        encoding: UnsafePointer<CChar>?,
        imp: IMP
    ) {
        if !class_addMethod(cls, selector, imp, encoding) {
            method_setImplementation(method, imp)
        }
    }

    private static func hookPaste(_ cls: AnyClass) {
        let sel = #selector(NSText.paste(_:))
        guard let method = class_getInstanceMethod(cls, sel) else { return }
        let encoding = method_getTypeEncoding(method)
        let originalIMP = method_getImplementation(method)
        typealias Original = @convention(c) (AnyObject, Selector, Any?) -> Void
        let original = unsafeBitCast(originalIMP, to: Original.self)
        let block: @convention(block) (NSTextView, Any?) -> Void = { textView, sender in
            MainActor.assumeIsolated {
                if textView.isEditable, !textView.hasMarkedText(),
                   let handler = handler(for: textView),
                   handler.pasteImage(from: .general, in: textView) {
                    return
                }
                original(textView, sel, sender)
            }
        }
        replace(cls: cls, selector: sel, method: method, encoding: encoding, imp: imp_implementationWithBlock(block))
    }

    private static func hookValidate(_ cls: AnyClass) {
        let sel = #selector(NSUserInterfaceValidations.validateUserInterfaceItem(_:))
        guard let method = class_getInstanceMethod(cls, sel) else { return }
        let encoding = method_getTypeEncoding(method)
        let originalIMP = method_getImplementation(method)
        typealias Original = @convention(c) (AnyObject, Selector, AnyObject) -> ObjCBool
        let original = unsafeBitCast(originalIMP, to: Original.self)
        let block: @convention(block) (NSTextView, AnyObject) -> ObjCBool = { textView, rawItem in
            MainActor.assumeIsolated {
                if let item = rawItem as? any NSValidatedUserInterfaceItem,
                   item.action == #selector(NSText.paste(_:)),
                   textView.isEditable, !textView.hasMarkedText(),
                   let handler = handler(for: textView),
                   handler.canPasteImage(from: .general, in: textView) {
                    return ObjCBool(true)
                }
                return original(textView, sel, rawItem)
            }
        }
        replace(cls: cls, selector: sel, method: method, encoding: encoding, imp: imp_implementationWithBlock(block))
    }

    private static func hookDragOperation(_ cls: AnyClass, selector sel: Selector) {
        guard let method = class_getInstanceMethod(cls, sel) else { return }
        let encoding = method_getTypeEncoding(method)
        let originalIMP = method_getImplementation(method)
        typealias Original = @convention(c) (AnyObject, Selector, AnyObject) -> NSDragOperation
        let original = unsafeBitCast(originalIMP, to: Original.self)
        let block: @convention(block) (NSTextView, AnyObject) -> NSDragOperation = { textView, rawSender in
            MainActor.assumeIsolated {
                if let sender = rawSender as? any NSDraggingInfo,
                   textView.isEditable, !textView.hasMarkedText(),
                   let handler = handler(for: textView),
                   handler.canDropImage(from: sender.draggingPasteboard, in: textView) {
                    return .copy
                }
                return original(textView, sel, rawSender)
            }
        }
        replace(cls: cls, selector: sel, method: method, encoding: encoding, imp: imp_implementationWithBlock(block))
    }

    private static func hookPrepareDrag(_ cls: AnyClass) {
        let sel = #selector(NSDraggingDestination.prepareForDragOperation(_:))
        guard let method = class_getInstanceMethod(cls, sel) else { return }
        let encoding = method_getTypeEncoding(method)
        let originalIMP = method_getImplementation(method)
        typealias Original = @convention(c) (AnyObject, Selector, AnyObject) -> ObjCBool
        let original = unsafeBitCast(originalIMP, to: Original.self)
        let block: @convention(block) (NSTextView, AnyObject) -> ObjCBool = { textView, rawSender in
            MainActor.assumeIsolated {
                if let sender = rawSender as? any NSDraggingInfo,
                   textView.isEditable, !textView.hasMarkedText(),
                   let handler = handler(for: textView),
                   handler.canDropImage(from: sender.draggingPasteboard, in: textView) {
                    return ObjCBool(true)
                }
                return original(textView, sel, rawSender)
            }
        }
        replace(cls: cls, selector: sel, method: method, encoding: encoding, imp: imp_implementationWithBlock(block))
    }

    private static func hookPerformDrag(_ cls: AnyClass) {
        let sel = #selector(NSDraggingDestination.performDragOperation(_:))
        guard let method = class_getInstanceMethod(cls, sel) else { return }
        let encoding = method_getTypeEncoding(method)
        let originalIMP = method_getImplementation(method)
        typealias Original = @convention(c) (AnyObject, Selector, AnyObject) -> ObjCBool
        let original = unsafeBitCast(originalIMP, to: Original.self)
        let block: @convention(block) (NSTextView, AnyObject) -> ObjCBool = { textView, rawSender in
            MainActor.assumeIsolated {
                if let sender = rawSender as? any NSDraggingInfo,
                   textView.isEditable, !textView.hasMarkedText(),
                   let handler = handler(for: textView),
                   handler.dropImage(from: sender.draggingPasteboard, at: sender.draggingLocation, in: textView) {
                    return ObjCBool(true)
                }
                return original(textView, sel, rawSender)
            }
        }
        replace(cls: cls, selector: sel, method: method, encoding: encoding, imp: imp_implementationWithBlock(block))
    }
}
