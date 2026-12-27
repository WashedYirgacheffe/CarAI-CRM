import Foundation
import AppKit
import SwiftUI
import CheCheWeChatCopilotCore

/// 非抢焦悬浮面板：点击回复卡片时不打断微信焦点；点击内部输入框时平滑获焦；顶部栏支持自由拖动
final class NonActivatingCopilotPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init(contentRect: NSRect) {
        super.init(
            contentRect: contentRect,
            styleMask: [.borderless, .nonactivatingPanel, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        isFloatingPanel = true
        level = .normal
        collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        hidesOnDeactivate = false
        isMovableByWindowBackground = false
        becomesKeyOnlyIfNeeded = true
        animationBehavior = .none
        minSize = NSSize(width: 36, height: 120)
        maxSize = NSSize(width: 480, height: 1500)
    }
}

/// 负责将悬浮窗精准贴在微信右侧（顶底像素齐平、同 Z-layer 跟随不穿透其他软件、支持手动拖动与一键贴回）
@MainActor
public final class FloatingPanelController: NSObject, NSWindowDelegate {
    private let panel: NonActivatingCopilotPanel
    private let viewModel: CopilotViewModel
    private var isProgrammaticMove = false
    private var manuallyHidden = false
    private var lastOrderedWeChatWID: CGWindowID = 0
    private var keyMonitor: Any?

    public init(viewModel: CopilotViewModel) {
        self.viewModel = viewModel
        self.panel = NonActivatingCopilotPanel(contentRect: NSRect(x: 900, y: 120, width: viewModel.settings.panelWidth, height: 760))
        super.init()

        let hosting = NSHostingView(rootView: CopilotPanelView(viewModel: viewModel))
        hosting.translatesAutoresizingMaskIntoConstraints = false
        panel.contentView = hosting
        panel.delegate = self

        viewModel.tracker.onWindowChanged = { [weak self] snap in
            self?.syncWithWeChatWindow(snap)
        }
        viewModel.onLayoutStateChanged = { [weak self] in
            self?.syncWithWeChatWindow(self?.viewModel.tracker.currentWindow)
        }
        viewModel.onStartPanelDrag = { [weak self] event in
            self?.panel.performDrag(with: event)
        }

        installLocalShortcuts()
    }

    deinit {
        if let keyMonitor {
            NSEvent.removeMonitor(keyMonitor)
        }
    }

    public var isVisible: Bool {
        panel.isVisible
    }

    public func showExplicitly() {
        manuallyHidden = false
        viewModel.isCollapsed = false
        viewModel.tracker.refreshWindowState()
        syncWithWeChatWindow(viewModel.tracker.currentWindow, forceShowFallback: true)
        if let wechat = viewModel.tracker.currentWindow, !viewModel.isPinned {
            panel.level = .normal
            panel.order(.above, relativeTo: Int(wechat.windowID))
        } else {
            panel.orderFrontRegardless()
        }
    }

    public func hideExplicitly() {
        manuallyHidden = true
        panel.orderOut(nil)
    }

    public func toggleVisibility() {
        if panel.isVisible {
            hideExplicitly()
        } else {
            showExplicitly()
        }
    }

    public func syncWithWeChatWindow(_ snapshot: WeChatWindowSnapshot?, forceShowFallback: Bool = false) {
        if manuallyHidden && !forceShowFallback {
            return
        }

        // 更新窗口层级：未置顶时走 .normal 并严格贴在微信正上方，切到其他软件自然随微信一起退到后面（绝不穿透遮挡其他软件！）
        let desiredLevel: NSWindow.Level = viewModel.isPinned ? .floating : .normal
        if panel.level != desiredLevel {
            panel.level = desiredLevel
        }

        guard let wechat = snapshot else {
            lastOrderedWeChatWID = 0
            if viewModel.isPinned || forceShowFallback {
                if !viewModel.isDetached {
                    positionOnDefaultScreenEdge()
                }
                if !panel.isVisible {
                    panel.orderFrontRegardless()
                }
            } else {
                panel.orderOut(nil)
            }
            return
        }

        // 若用户开启了「切应用自动隐藏」，非前台且未置顶时隐藏
        if viewModel.settings.autoHideWhenInactive && !wechat.isWeChatFrontmost && !viewModel.isPinned && !panel.isKeyWindow && !forceShowFallback {
            if panel.isVisible {
                panel.orderOut(nil)
            }
            return
        }

        if !viewModel.isDetached {
            let screen = screenContaining(rect: wechat.appKitFrame) ?? NSScreen.main
            let visibleFrame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
            let targetFrame = ChatParser.computeDockedPanelFrame(
                wechatAppKitFrame: wechat.appKitFrame,
                visibleScreenFrame: visibleFrame,
                panelWidth: CGFloat(viewModel.settings.panelWidth),
                dockSide: viewModel.settings.dockSide,
                collapsed: viewModel.isCollapsed
            )

            if abs(panel.frame.origin.x - targetFrame.origin.x) > 0.5
                || abs(panel.frame.origin.y - targetFrame.origin.y) > 0.5
                || abs(panel.frame.width - targetFrame.width) > 0.5
                || abs(panel.frame.height - targetFrame.height) > 0.5
            {
                isProgrammaticMove = true
                panel.setFrame(targetFrame, display: true)
                isProgrammaticMove = false
            }
        }

        // 精准绑定 Z-order 到微信窗口紧上方：
        // - 微信切到前台时，副驾自动与微信齐平浮起，绝不闪烁；
        // - 微信退到 Chrome / IDE 后面时，副驾跟着退在后面，绝不挡其他应用！
        if viewModel.isPinned {
            if !panel.isVisible { panel.orderFrontRegardless() }
        } else if !panel.isVisible || wechat.isWeChatFrontmost || lastOrderedWeChatWID != wechat.windowID {
            panel.order(.above, relativeTo: Int(wechat.windowID))
            lastOrderedWeChatWID = wechat.windowID
        }
    }

    private func positionOnDefaultScreenEdge() {
        let visible = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 875)
        let w: CGFloat = viewModel.isCollapsed ? 36 : CGFloat(viewModel.settings.panelWidth)
        let h: CGFloat = viewModel.isCollapsed ? 136 : min(720, visible.height - 32)
        let x = visible.maxX - w - 16
        let y = visible.maxY - h - 16
        isProgrammaticMove = true
        panel.setFrame(NSRect(x: round(x), y: round(y), width: round(w), height: round(h)), display: true)
        isProgrammaticMove = false
    }

    private func screenContaining(rect: CGRect) -> NSScreen? {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        if let exact = NSScreen.screens.first(where: { $0.frame.contains(center) }) {
            return exact
        }
        return NSScreen.screens.max(by: { a, b in
            let ia = a.frame.intersection(rect)
            let ib = b.frame.intersection(rect)
            return (ia.width * ia.height) < (ib.width * ib.height)
        })
    }

    public func windowDidMove(_ notification: Notification) {
        guard !isProgrammaticMove else { return }
        if !viewModel.isDetached {
            viewModel.isDetached = true
        }
    }

    public func windowDidResize(_ notification: Notification) {
        guard !isProgrammaticMove, !viewModel.isCollapsed else { return }
        let w = Double(panel.frame.width)
        if w >= 300 && w <= 460 && abs(w - viewModel.settings.panelWidth) > 2 {
            viewModel.settings.panelWidth = w
        }
    }

    /// 面板内快捷按键：⌘1 / ⌘2 / ⌘3 应用对应候选，⌘R 刷新；绝不拦截 ⌘V/⌘C/⌘A/⌘X/⌘Z 文本编辑快捷键
    private func installLocalShortcuts() {
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            // 仅在悬浮窗本身获焦时响应面板快捷键，绝不干扰设置窗口
            guard event.window === self.panel else { return event }
            let mods = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
            guard mods == .command else { return event }

            // 正在输入框打字时，仅放行标准文本编辑键（⌘V/⌘C/⌘A/⌘X/⌘Z），⌘1/2/3 仍可快速触发
            switch event.charactersIgnoringModifiers?.lowercased() {
            case "1":
                Task { @MainActor in self.viewModel.applySuggestionByIndex(0) }
                return nil
            case "2":
                Task { @MainActor in self.viewModel.applySuggestionByIndex(1) }
                return nil
            case "3":
                Task { @MainActor in self.viewModel.applySuggestionByIndex(2) }
                return nil
            case "r":
                if self.panel.firstResponder is NSTextView { return event }
                Task { @MainActor in await self.viewModel.refreshContext(forceOCR: true, forceAI: true) }
                return nil
            default:
                return event
            }
        }
    }
}
