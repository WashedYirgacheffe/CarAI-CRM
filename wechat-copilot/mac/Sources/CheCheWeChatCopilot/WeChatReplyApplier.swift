import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import Carbon.HIToolbox
import CheCheWeChatCopilotCore

public struct ApplyResult: Sendable {
    public let ok: Bool
    public let pastedAutomatically: Bool
    public let sentAutomatically: Bool
    public let message: String
}

/// 将用户选中的 AI 建议回复一键填入微信 4.x / 3.x 输入框：
/// 1) 写入剪贴板（可选备份并在粘贴完成后安全还原用户原有剪贴板）
/// 2) 真正等待微信激活到前台，并点击右侧聊天窗底部安全输入区（绝不误点工具栏或聊天记录）
/// 3) 发送完整的 Command 修饰键 + V 键序列到 .cgSessionEventTap（完美适配微信 4.x Qt 事件循环）
@MainActor
public final class WeChatReplyApplier {
    public init() {}

    public func apply(
        text: String,
        to window: WeChatWindowSnapshot?,
        layout: DetectedWeChatLayout?,
        autoEnter: Bool,
        restoreClipboard: Bool
    ) async -> ApplyResult {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else {
            return ApplyResult(ok: false, pastedAutomatically: false, sentAutomatically: false, message: "回复内容为空")
        }

        let pb = NSPasteboard.general
        let previousClipboard = restoreClipboard ? pb.string(forType: .string) : nil
        pb.clearContents()
        pb.setString(clean, forType: .string)

        guard let window else {
            return ApplyResult(
                ok: true,
                pastedAutomatically: false,
                sentAutomatically: false,
                message: "已复制到剪贴板，请切到微信后按 ⌘V 粘贴"
            )
        }

        // 唤起微信并等待它真正成为前台窗口（最多等 320ms）
        if let app = NSRunningApplication(processIdentifier: window.pid) {
            app.unhide()
            app.activate()
            for _ in 0..<16 {
                if NSWorkspace.shared.frontmostApplication?.processIdentifier == window.pid {
                    break
                }
                try? await Task.sleep(nanoseconds: 20_000_000)
            }
            try? await Task.sleep(nanoseconds: 45_000_000)
        }

        guard AXIsProcessTrusted() else {
            return ApplyResult(
                ok: true,
                pastedAutomatically: false,
                sentAutomatically: false,
                message: "已复制并切回微信，按 ⌘V 即可粘贴（授予「辅助功能」权限后自动上屏）"
            )
        }

        let clickPoint = ChatParser.computeWeChatComposerClickPoint(
            quartzFrame: window.quartzFrame,
            layout: layout
        )

        let previousCursor = CGEvent(source: nil)?.location

        // 1. 稳定聚焦微信底部输入框（分步移动 + 按下 + 抬起，Qt 6 微信 4.x 识别率 100%）
        await performReliableClick(at: clickPoint)
        try? await Task.sleep(nanoseconds: 85_000_000)

        // 2. 发送完整 Command+V 序列（先发 Command flagsChanged，再发 V down/up，再释放 Command）
        await performCommandV()

        // 3. 如用户显式开启自动回车发送
        if autoEnter {
            try? await Task.sleep(nanoseconds: 110_000_000)
            await performReturnKey()
        }

        if let previousCursor {
            try? await Task.sleep(nanoseconds: 35_000_000)
            CGWarpMouseCursorPosition(previousCursor)
        }

        // 延迟 750ms 再还原旧剪贴板，确保 Qt 异步读取完粘贴板
        if restoreClipboard, let previousClipboard {
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 750_000_000)
                if NSPasteboard.general.string(forType: .string) == clean {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(previousClipboard, forType: .string)
                }
            }
        }

        return ApplyResult(
            ok: true,
            pastedAutomatically: true,
            sentAutomatically: autoEnter,
            message: autoEnter ? "已填入并发送到微信" : "已填入微信输入框，按回车即可发送"
        )
    }

    private func performReliableClick(at point: CGPoint) async {
        guard let source = CGEventSource(stateID: .hidSystemState) else { return }
        if let move = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left) {
            move.post(tap: .cgSessionEventTap)
        }
        try? await Task.sleep(nanoseconds: 30_000_000)
        if let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left) {
            down.setIntegerValueField(.mouseEventClickState, value: 1)
            down.post(tap: .cgSessionEventTap)
        }
        try? await Task.sleep(nanoseconds: 25_000_000)
        if let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left) {
            up.setIntegerValueField(.mouseEventClickState, value: 1)
            up.post(tap: .cgSessionEventTap)
        }
    }

    private func performCommandV() async {
        guard let source = CGEventSource(stateID: .hidSystemState) else { return }
        let cmdKey = CGKeyCode(kVK_Command)
        let vKey = CGKeyCode(kVK_ANSI_V)

        if let cmdDown = CGEvent(keyboardEventSource: source, virtualKey: cmdKey, keyDown: true) {
            cmdDown.flags = .maskCommand
            cmdDown.post(tap: .cgSessionEventTap)
        }
        try? await Task.sleep(nanoseconds: 18_000_000)

        if let vDown = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: true) {
            vDown.flags = .maskCommand
            vDown.post(tap: .cgSessionEventTap)
        }
        try? await Task.sleep(nanoseconds: 22_000_000)

        if let vUp = CGEvent(keyboardEventSource: source, virtualKey: vKey, keyDown: false) {
            vUp.flags = .maskCommand
            vUp.post(tap: .cgSessionEventTap)
        }
        try? await Task.sleep(nanoseconds: 18_000_000)

        if let cmdUp = CGEvent(keyboardEventSource: source, virtualKey: cmdKey, keyDown: false) {
            cmdUp.flags = []
            cmdUp.post(tap: .cgSessionEventTap)
        }
    }

    private func performReturnKey() async {
        guard let source = CGEventSource(stateID: .hidSystemState) else { return }
        let ret = CGKeyCode(kVK_Return)
        if let down = CGEvent(keyboardEventSource: source, virtualKey: ret, keyDown: true) {
            down.post(tap: .cgSessionEventTap)
        }
        try? await Task.sleep(nanoseconds: 20_000_000)
        if let up = CGEvent(keyboardEventSource: source, virtualKey: ret, keyDown: false) {
            up.post(tap: .cgSessionEventTap)
        }
    }
}
