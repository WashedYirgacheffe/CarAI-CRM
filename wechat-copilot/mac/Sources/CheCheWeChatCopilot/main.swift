import AppKit

MainActor.assumeIsolated {
    // 单实例保护：重复双击或运行命令时直接唤醒已有悬浮窗并退出，绝不出现双图标重影
    if CopilotSingleInstance.handoffIfAlreadyRunning() {
        exit(0)
    }

    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.run()
}
