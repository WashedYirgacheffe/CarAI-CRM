import Foundation
import AppKit
import ApplicationServices
import CoreGraphics

@MainActor
public final class PermissionsManager: ObservableObject {
    @Published public private(set) var screenRecordingGranted: Bool = false
    @Published public private(set) var accessibilityGranted: Bool = false

    private var timer: Timer?

    public init() {
        refresh()
        startPolling()
    }

    deinit {
        timer?.invalidate()
    }

    public var allGranted: Bool {
        screenRecordingGranted && accessibilityGranted
    }

    public func refresh() {
        let screenOK = CGPreflightScreenCaptureAccess()
        let axOK = AXIsProcessTrusted()
        if screenRecordingGranted != screenOK {
            screenRecordingGranted = screenOK
        }
        if accessibilityGranted != axOK {
            accessibilityGranted = axOK
        }
    }

    public func requestScreenRecording() {
        _ = CGRequestScreenCaptureAccess()
        openSystemSettings(pane: "Privacy_ScreenCapture")
        refresh()
    }

    public func requestAccessibility() {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(opts)
        openSystemSettings(pane: "Privacy_Accessibility")
        refresh()
    }

    public func openSystemSettings(pane: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") {
            NSWorkspace.shared.open(url)
        }
    }

    /// 勾选「屏幕录制」后 macOS 需要重启应用才能刷新权限态：一键平滑重启自身
    public func relaunchApp() {
        let bundleURL = Bundle.main.bundleURL
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/sh")
        task.arguments = ["-c", "sleep 0.45 && open -n \"\(bundleURL.path)\""]
        try? task.run()
        NSApp.terminate(nil)
    }

    private func startPolling() {
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refresh()
            }
        }
    }
}
