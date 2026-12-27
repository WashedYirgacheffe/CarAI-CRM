import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import CheCheWeChatCopilotCore

/// 实时跟踪 macOS 微信主窗口 / 独立聊天窗口的位置、尺寸、前后台与最小化状态
@MainActor
public final class WeChatWindowTracker: ObservableObject {
    @Published public private(set) var isWeChatRunning: Bool = false
    @Published public private(set) var currentWindow: WeChatWindowSnapshot?

    public var onWindowChanged: ((WeChatWindowSnapshot?) -> Void)?

    private var observedPID: pid_t = 0
    private var axObserverAttached: Bool = false
    private var axObserver: AXObserver?
    private var axAppElement: AXUIElement?
    private var axWindowElement: AXUIElement?
    private var pollTimer: Timer?
    private var workspaceObservers: [NSObjectProtocol] = []

    private static let weChatBundleIDs: Set<String> = [
        "com.tencent.xinWeChat",
        "com.tencent.WeChat",
    ]
    private static let weChatProcessNames: Set<String> = ["WeChat", "Weixin", "微信"]

    public init() {}

    public func start() {
        stop()
        registerWorkspaceNotifications()
        // 150ms 轻量轮询 + AXObserver 瞬时回调，拖拽微信丝滑不卡顿
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.16, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refreshWindowState()
            }
        }
        refreshWindowState()
    }

    public func stop() {
        pollTimer?.invalidate()
        pollTimer = nil
        tearDownAXObserver()
        for obs in workspaceObservers {
            NSWorkspace.shared.notificationCenter.removeObserver(obs)
        }
        workspaceObservers.removeAll()
    }

    public func refreshWindowState() {
        guard let app = findWeChatApplication() else {
            if isWeChatRunning { isWeChatRunning = false }
            tearDownAXObserver()
            publish(nil)
            return
        }

        if !isWeChatRunning { isWeChatRunning = true }

        // 关键修复：若启动后用户才授予辅助功能权限，立即自动补挂 AXObserver
        let trusted = AXIsProcessTrusted()
        if observedPID != app.processIdentifier || (trusted && !axObserverAttached) {
            attachAXObserver(for: app.processIdentifier)
        }

        let frontApp = NSWorkspace.shared.frontmostApplication
        let ownPID = ProcessInfo.processInfo.processIdentifier
        let isFrontmost = frontApp?.processIdentifier == app.processIdentifier
            || frontApp?.processIdentifier == ownPID

        if app.isHidden {
            publish(nil)
            return
        }

        guard let snapshot = queryBestWeChatWindow(pid: app.processIdentifier, isFrontmost: isFrontmost) else {
            publish(nil)
            return
        }

        if trusted && axObserverAttached {
            refreshFocusedWindowAXSubscription(appPID: app.processIdentifier)
        }

        publish(snapshot)
    }

    /// 当微信窗口过宽导致右侧放不下副驾时，一键把微信宽度微调并排，彻底零遮挡
    @discardableResult
    public func arrangeSideBySide(panelWidth: CGFloat, gap: CGFloat = 8) -> Bool {
        guard AXIsProcessTrusted(), let win = currentWindow else { return false }
        let appEl = AXUIElementCreateApplication(win.pid)
        var focusedRef: CFTypeRef?
        let targetWin: AXUIElement
        if AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &focusedRef) == .success,
           let cfWin = focusedRef
        {
            targetWin = cfWin as! AXUIElement
        } else {
            var listRef: CFTypeRef?
            guard AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &listRef) == .success,
                  let list = listRef as? [AXUIElement],
                  let first = list.first
            else { return false }
            targetWin = first
        }

        let screen = NSScreen.screens.first(where: { $0.frame.contains(CGPoint(x: win.appKitFrame.midX, y: win.appKitFrame.midY)) }) ?? NSScreen.main
        guard let visible = screen?.visibleFrame else { return false }
        let primaryH = primaryDisplayHeight()
        let visibleQuartzTop = primaryH - visible.maxY

        let desiredWeChatW = max(720, min(win.quartzFrame.width, visible.width - panelWidth - gap - 24))
        let desiredWeChatX = max(visible.minX + 12, min(win.quartzFrame.origin.x, visible.maxX - panelWidth - gap - desiredWeChatW - 8))
        let desiredWeChatY = max(visibleQuartzTop, win.quartzFrame.origin.y)

        var pt = CGPoint(x: round(desiredWeChatX), y: round(desiredWeChatY))
        var sz = CGSize(width: round(desiredWeChatW), height: round(min(win.quartzFrame.height, visible.height)))
        if let posVal = AXValueCreate(.cgPoint, &pt) {
            AXUIElementSetAttributeValue(targetWin, kAXPositionAttribute as CFString, posVal)
        }
        if let sizeVal = AXValueCreate(.cgSize, &sz) {
            AXUIElementSetAttributeValue(targetWin, kAXSizeAttribute as CFString, sizeVal)
        }
        refreshWindowState()
        return true
    }

    private func publish(_ snapshot: WeChatWindowSnapshot?) {
        if currentWindow != snapshot {
            currentWindow = snapshot
            onWindowChanged?(snapshot)
        }
    }

    private func findWeChatApplication() -> NSRunningApplication? {
        for app in NSWorkspace.shared.runningApplications {
            if let bid = app.bundleIdentifier, Self.weChatBundleIDs.contains(bid) {
                return app
            }
            if let name = app.localizedName, Self.weChatProcessNames.contains(name) {
                return app
            }
            if let exec = app.executableURL?.lastPathComponent, Self.weChatProcessNames.contains(exec) {
                return app
            }
        }
        return nil
    }

    private func queryBestWeChatWindow(pid: pid_t, isFrontmost: Bool) -> WeChatWindowSnapshot? {
        guard let rawList = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }

        let primaryScreenHeight = primaryDisplayHeight()
        var fallbackCandidate: WeChatWindowSnapshot?

        for info in rawList {
            guard let ownerPID = info[kCGWindowOwnerPID as String] as? pid_t, ownerPID == pid else { continue }
            let layer = (info[kCGWindowLayer as String] as? Int) ?? 0
            guard layer == 0 else { continue }

            let alpha = (info[kCGWindowAlpha as String] as? Double) ?? 1.0
            guard alpha > 0.05 else { continue }

            guard let boundsDict = info[kCGWindowBounds as String] as? [String: Any],
                  let quartzRect = CGRect(dictionaryRepresentation: boundsDict as CFDictionary)
            else { continue }

            guard quartzRect.width >= 360 && quartzRect.height >= 340 else { continue }

            let windowID = (info[kCGWindowNumber as String] as? CGWindowID) ?? 0
            let title = (info[kCGWindowName as String] as? String) ?? ""

            let ignoredTitles = ["朋友圈", "Moments", "图片查看器", "视频", "设置", "Settings", "微信登录"]
            if !title.isEmpty && ignoredTitles.contains(where: { title.localizedCaseInsensitiveContains($0) }) {
                continue
            }

            let appKitRect = CGRect(
                x: quartzRect.origin.x,
                y: primaryScreenHeight - quartzRect.origin.y - quartzRect.height,
                width: quartzRect.width,
                height: quartzRect.height
            )

            let snap = WeChatWindowSnapshot(
                windowID: windowID,
                pid: pid,
                quartzFrame: quartzRect,
                appKitFrame: appKitRect,
                title: title,
                isWeChatFrontmost: isFrontmost,
                isMinimizedOrHidden: false
            )

            if quartzRect.width >= 480 && quartzRect.height >= 420 {
                return snap
            }
            if fallbackCandidate == nil {
                fallbackCandidate = snap
            }
        }

        return fallbackCandidate
    }

    private func primaryDisplayHeight() -> CGFloat {
        if let primary = NSScreen.screens.first(where: { abs($0.frame.origin.x) < 1 && abs($0.frame.origin.y) < 1 }) {
            return primary.frame.height
        }
        return NSScreen.screens.first?.frame.height ?? 900
    }

    // MARK: - Workspace & AXObserver（同时监听应用与焦点窗口，拖拽 60fps 跟随）

    private func registerWorkspaceNotifications() {
        let nc = NSWorkspace.shared.notificationCenter
        let names: [NSNotification.Name] = [
            NSWorkspace.didActivateApplicationNotification,
            NSWorkspace.didDeactivateApplicationNotification,
            NSWorkspace.didHideApplicationNotification,
            NSWorkspace.didUnhideApplicationNotification,
            NSWorkspace.didLaunchApplicationNotification,
            NSWorkspace.didTerminateApplicationNotification,
            NSWorkspace.activeSpaceDidChangeNotification,
        ]
        for name in names {
            let token = nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.refreshWindowState()
                }
            }
            workspaceObservers.append(token)
        }
    }

    private func attachAXObserver(for pid: pid_t) {
        tearDownAXObserver()
        observedPID = pid
        guard AXIsProcessTrusted() else {
            axObserverAttached = false
            return
        }

        var observer: AXObserver?
        let callback: AXObserverCallback = { _, _, _, refcon in
            guard let refcon else { return }
            let tracker = Unmanaged<WeChatWindowTracker>.fromOpaque(refcon).takeUnretainedValue()
            Task { @MainActor in
                tracker.refreshWindowState()
            }
        }

        guard AXObserverCreate(pid, callback, &observer) == .success, let observer else {
            axObserverAttached = false
            return
        }

        let appEl = AXUIElementCreateApplication(pid)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        let appNotifs: [CFString] = [
            kAXMovedNotification as CFString,
            kAXResizedNotification as CFString,
            kAXFocusedWindowChangedNotification as CFString,
            kAXMainWindowChangedNotification as CFString,
            kAXWindowMiniaturizedNotification as CFString,
            kAXWindowDeminiaturizedNotification as CFString,
            kAXUIElementDestroyedNotification as CFString,
        ]
        for notif in appNotifs {
            AXObserverAddNotification(observer, appEl, notif, refcon)
        }

        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
        self.axObserver = observer
        self.axAppElement = appEl
        self.axObserverAttached = true
        refreshFocusedWindowAXSubscription(appPID: pid)
    }

    private func refreshFocusedWindowAXSubscription(appPID: pid_t) {
        guard let observer = axObserver, let appEl = axAppElement else { return }
        var focusedRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &focusedRef) == .success,
              let cfWin = focusedRef
        else { return }
        let winEl = cfWin as! AXUIElement
        if let prev = axWindowElement, CFEqual(prev, winEl) {
            return
        }
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        if let prev = axWindowElement {
            AXObserverRemoveNotification(observer, prev, kAXMovedNotification as CFString)
            AXObserverRemoveNotification(observer, prev, kAXResizedNotification as CFString)
        }
        AXObserverAddNotification(observer, winEl, kAXMovedNotification as CFString, refcon)
        AXObserverAddNotification(observer, winEl, kAXResizedNotification as CFString, refcon)
        axWindowElement = winEl
    }

    private func tearDownAXObserver() {
        if let observer = axObserver {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .defaultMode)
        }
        axObserver = nil
        axAppElement = nil
        axWindowElement = nil
        axObserverAttached = false
        observedPID = 0
    }
}
