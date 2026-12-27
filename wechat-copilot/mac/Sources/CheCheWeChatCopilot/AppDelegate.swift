import Foundation
import AppKit
import SwiftUI
import ServiceManagement
import CheCheWeChatCopilotCore

public enum CopilotSingleInstance {
    public static let bundleID = "com.caraicrm.wechat-copilot"
    public static let activateNotification = Notification.Name("com.caraicrm.wechat-copilot.activate")

    /// 若已有运行中的实例，发唤醒通知让它弹出悬浮窗并退出当前重复进程
    public static func handoffIfAlreadyRunning() -> Bool {
        let myPID = ProcessInfo.processInfo.processIdentifier
        let existing = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .filter { $0.processIdentifier != myPID && !$0.isTerminated }
        guard !existing.isEmpty else { return false }
        DistributedNotificationCenter.default().postNotificationName(
            activateNotification,
            object: nil,
            userInfo: nil,
            deliverImmediately: true
        )
        return true
    }
}

@MainActor
public final class AppDelegate: NSObject, NSApplicationDelegate {
    private var statusItem: NSStatusItem?
    private var viewModel: CopilotViewModel!
    private var panelController: FloatingPanelController!
    private var settingsWindow: NSWindow?
    private var pinMenuItem: NSMenuItem?
    private var loginMenuItem: NSMenuItem?

    public func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        // 关键修复：构建完整 macOS 主菜单（含 Edit 菜单），让所有输入框原生支持 ⌘V / ⌘C / ⌘X / ⌘A / ⌘Z！
        installMainMenu()

        viewModel = CopilotViewModel()
        panelController = FloatingPanelController(viewModel: viewModel)

        viewModel.onRequestOpenSettings = { [weak self] in
            self?.openSettingsWindow()
        }

        setupMenuBar()
        listenForSingleInstanceWakeup()
        viewModel.start()

        // 仅展示干净的贴边悬浮窗本身（绝不额外弹出大设置窗遮挡微信）
        panelController.showExplicitly()
    }

    public func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        panelController?.showExplicitly()
        return true
    }

    public func applicationWillTerminate(_ notification: Notification) {
        DistributedNotificationCenter.default().removeObserver(self)
        viewModel?.stop()
    }

    private func listenForSingleInstanceWakeup() {
        DistributedNotificationCenter.default().addObserver(
            self,
            selector: #selector(handleExternalActivate),
            name: CopilotSingleInstance.activateNotification,
            object: nil
        )
    }

    @objc private func handleExternalActivate() {
        panelController?.showExplicitly()
    }

    // MARK: - 标准 macOS 主菜单（确保 ⌘V 粘贴、⌘C 复制、⌘A 全选、⌘Z 撤销全局生效）

    private func installMainMenu() {
        let mainMenu = NSMenu()

        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "偏好设置…", action: #selector(openSettingsWindow), keyEquivalent: ",")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出车车微信 AI 副驾", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        let redoItem = NSMenuItem(title: "重做", action: Selector(("redo:")), keyEquivalent: "Z")
        redoItem.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(redoItem)
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        let windowMenuItem = NSMenuItem()
        let windowMenu = NSMenu(title: "窗口")
        windowMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowMenuItem.submenu = windowMenu
        mainMenu.addItem(windowMenuItem)

        NSApp.mainMenu = mainMenu
    }

    // MARK: - 菜单栏常驻控制

    private func setupMenuBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = item.button {
            let img = NSImage(systemSymbolName: "bubble.left.and.text.bubble.right.fill", accessibilityDescription: "车车微信 AI 副驾")
            img?.isTemplate = true
            btn.image = img
            btn.toolTip = "车车微信 AI 副驾"
        }

        let menu = NSMenu()
        menu.addItem(withTitle: "显示 / 隐藏悬浮窗", action: #selector(togglePanel), keyEquivalent: "")
        menu.addItem(withTitle: "自动并排对齐微信与副驾", action: #selector(arrangeSideBySide), keyEquivalent: "")
        menu.addItem(withTitle: "立即刷新微信上下文", action: #selector(refreshNow), keyEquivalent: "")
        menu.addItem(withTitle: "从剪贴板导入聊天记录", action: #selector(importClipboard), keyEquivalent: "")
        menu.addItem(.separator())

        let pin = NSMenuItem(title: "始终置顶（切其他软件不退后）", action: #selector(togglePin), keyEquivalent: "")
        pin.state = viewModel.isPinned ? .on : .off
        menu.addItem(pin)
        pinMenuItem = pin

        let login = NSMenuItem(title: "开机自动启动", action: #selector(toggleLaunchAtLogin), keyEquivalent: "")
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(login)
        loginMenuItem = login

        menu.addItem(withTitle: "偏好设置…", action: #selector(openSettingsWindow), keyEquivalent: ",")
        menu.addItem(.separator())
        menu.addItem(withTitle: "退出车车微信 AI 副驾", action: #selector(quitApp), keyEquivalent: "q")

        for mi in menu.items {
            mi.target = self
        }
        item.menu = menu
        statusItem = item
    }

    @objc private func togglePanel() {
        panelController.toggleVisibility()
    }

    @objc private func arrangeSideBySide() {
        panelController.showExplicitly()
        viewModel.arrangeWeChatSideBySide()
    }

    @objc private func refreshNow() {
        panelController.showExplicitly()
        Task { await viewModel.refreshContext(forceOCR: true, forceAI: true) }
    }

    @objc private func importClipboard() {
        panelController.showExplicitly()
        viewModel.importFromClipboard()
    }

    @objc private func togglePin() {
        viewModel.togglePinned()
        pinMenuItem?.state = viewModel.isPinned ? .on : .off
    }

    @objc private func toggleLaunchAtLogin() {
        do {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
                viewModel.showToast("已关闭开机自动启动")
            } else {
                try SMAppService.mainApp.register()
                viewModel.showToast("已开启开机自动启动")
            }
        } catch {
            viewModel.showToast("需先安装到 /Applications 后方可开启开机自启")
        }
        loginMenuItem?.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }

    @objc public func openSettingsWindow() {
        if settingsWindow == nil {
            let hosting = NSHostingController(
                rootView: SettingsView(viewModel: viewModel)
            )
            let win = NSWindow(contentViewController: hosting)
            win.title = "车车微信 AI 副驾 · 设置"
            win.styleMask = [.titled, .closable, .miniaturizable]
            win.isReleasedWhenClosed = false
            win.level = .floating
            win.center()
            settingsWindow = win
        }
        NSApp.activate(ignoringOtherApps: true)
        settingsWindow?.makeKeyAndOrderFront(nil)
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}
