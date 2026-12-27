import Foundation
import AppKit
import Combine
import CheCheWeChatCopilotCore

@MainActor
public final class CopilotViewModel: ObservableObject {
    public let settings: SettingsStore
    public let permissions: PermissionsManager
    public let tracker: WeChatWindowTracker
    private let reader: WeChatContextReader
    private let applier: WeChatReplyApplier
    private let aiClient: AISuggestionClient

    @Published public var isMonitoring: Bool = true
    @Published public var isPinned: Bool = false
    @Published public var isCollapsed: Bool = false
    @Published public var isDetached: Bool = false
    @Published public var showContextDrawer: Bool = false

    @Published public private(set) var capturedContext: CapturedChatContext?
    @Published public private(set) var lastLayout: DetectedWeChatLayout?
    @Published public private(set) var response: CopilotSuggestResponse?
    @Published public private(set) var isReadingContext: Bool = false
    @Published public private(set) var isGeneratingAI: Bool = false
    @Published public private(set) var isArchiving: Bool = false
    @Published public private(set) var isTestingConnection: Bool = false
    @Published public private(set) var connectionStatusText: String?
    @Published public private(set) var connectionStatusOK: Bool = false
    @Published public private(set) var errorMessage: String?
    @Published public private(set) var toastMessage: String?
    @Published public private(set) var lastAppliedSuggestionId: String?

    @Published public var customInstruction: String = ""
    @Published public var selectedTone: ReplyTone
    @Published public var selectedLanguage: ReplyLanguageOption
    @Published public var editingSuggestionId: String?
    @Published public var editingText: String = ""

    public var onRequestOpenSettings: (() -> Void)?
    public var onLayoutStateChanged: (() -> Void)?
    public var onStartPanelDrag: ((NSEvent) -> Void)?

    private var monitorTimer: Timer?
    private var toastTask: Task<Void, Never>?
    private var aiTask: Task<Void, Never>?
    private var lastGeneratedDigest: String?
    private var cancellables: Set<AnyCancellable> = []

    public init(
        settings: SettingsStore = SettingsStore(),
        permissions: PermissionsManager? = nil,
        tracker: WeChatWindowTracker? = nil,
        reader: WeChatContextReader = WeChatContextReader(),
        applier: WeChatReplyApplier? = nil,
        aiClient: AISuggestionClient = AISuggestionClient()
    ) {
        self.settings = settings
        self.permissions = permissions ?? PermissionsManager()
        self.tracker = tracker ?? WeChatWindowTracker()
        self.reader = reader
        self.applier = applier ?? WeChatReplyApplier()
        self.aiClient = aiClient
        self.selectedTone = settings.defaultTone
        self.selectedLanguage = settings.replyLanguage

        bindState()
    }

    private func bindState() {
        settings.$pollIntervalSec
            .dropFirst()
            .sink { [weak self] _ in self?.restartMonitorTimer() }
            .store(in: &cancellables)

        settings.$dockSide
            .dropFirst()
            .sink { [weak self] _ in self?.onLayoutStateChanged?() }
            .store(in: &cancellables)

        settings.$panelWidth
            .dropFirst()
            .sink { [weak self] _ in self?.onLayoutStateChanged?() }
            .store(in: &cancellables)

        settings.$autoHideWhenInactive
            .dropFirst()
            .sink { [weak self] _ in self?.onLayoutStateChanged?() }
            .store(in: &cancellables)

        $isPinned
            .dropFirst()
            .sink { [weak self] _ in self?.onLayoutStateChanged?() }
            .store(in: &cancellables)

        $isCollapsed
            .dropFirst()
            .sink { [weak self] _ in self?.onLayoutStateChanged?() }
            .store(in: &cancellables)

        $isDetached
            .dropFirst()
            .sink { [weak self] _ in self?.onLayoutStateChanged?() }
            .store(in: &cancellables)

        permissions.$screenRecordingGranted
            .dropFirst()
            .sink { [weak self] granted in
                if granted {
                    Task { @MainActor [weak self] in
                        await self?.refreshContext(forceOCR: true, forceAI: false)
                    }
                }
            }
            .store(in: &cancellables)
    }

    public func start() {
        tracker.start()
        restartMonitorTimer()
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 450_000_000)
            await self?.refreshContext(forceOCR: true, forceAI: false)
        }
    }

    public func stop() {
        monitorTimer?.invalidate()
        monitorTimer = nil
        aiTask?.cancel()
        tracker.stop()
    }

    private func restartMonitorTimer() {
        monitorTimer?.invalidate()
        let interval = max(0.8, min(10.0, settings.pollIntervalSec))
        monitorTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.tickMonitor()
            }
        }
    }

    private func tickMonitor() async {
        guard isMonitoring, !isCollapsed, !isReadingContext else { return }
        guard permissions.screenRecordingGranted else { return }
        guard let window = tracker.currentWindow else { return }
        guard window.isWeChatFrontmost || isPinned else { return }
        await refreshContext(forceOCR: false, forceAI: false)
    }

    // MARK: - 快速接入辅助（内联引导直接完成，免弹窗打扰）

    public func pasteClipboardIntoCrmToken() {
        guard let str = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !str.isEmpty
        else {
            showToast("剪贴板里没有内容，请先复制 CRM 访问令牌")
            return
        }
        settings.mode = .crm
        settings.crmToken = str
        showToast("已粘贴访问令牌，正在验证连接…")
        testCurrentConnection(autoRefreshOnSuccess: true)
    }

    public func importFromLocalCarcrm() {
        if settings.importFromLocalCarcrm() {
            showToast("已导入本机 carcrm 配置，正在验证…")
            testCurrentConnection(autoRefreshOnSuccess: true)
        } else {
            showToast("未找到本机 ~/.carcrm/config.json 配置")
        }
    }

    public func openCrmTokenSettingsPage() {
        let base = settings.normalizedCrmBaseURL.isEmpty ? "https://crm.caraicrm.com" : settings.normalizedCrmBaseURL
        if let url = URL(string: "\(base)/settings/cli") {
            NSWorkspace.shared.open(url)
        }
    }

    public func testCurrentConnection(autoRefreshOnSuccess: Bool = false) {
        isTestingConnection = true
        connectionStatusText = nil
        let snapshot = SettingsSnapshot(from: settings)
        Task { [weak self] in
            guard let self else { return }
            do {
                let msg = try await self.aiClient.testConnection(settings: snapshot)
                await MainActor.run {
                    self.isTestingConnection = false
                    self.connectionStatusOK = true
                    self.connectionStatusText = msg
                    self.errorMessage = nil
                    self.showToast(msg)
                }
                if autoRefreshOnSuccess {
                    await self.refreshContext(forceOCR: true, forceAI: true)
                }
            } catch {
                await MainActor.run {
                    self.isTestingConnection = false
                    self.connectionStatusOK = false
                    self.connectionStatusText = error.localizedDescription
                }
            }
        }
    }

    // MARK: - 抓取微信实时上下文

    public func refreshContext(forceOCR: Bool = true, forceAI: Bool = true) async {
        permissions.refresh()
        tracker.refreshWindowState()

        guard permissions.screenRecordingGranted else {
            if forceOCR {
                errorMessage = "需要授予「屏幕录制」权限才能自动读取微信上下文，或点右上角菜单从剪贴板导入。"
            }
            return
        }

        guard let window = tracker.currentWindow else {
            if forceOCR {
                errorMessage = "未检测到打开的微信窗口，请打开微信进入任意聊天。"
            }
            return
        }

        isReadingContext = true
        defer { isReadingContext = false }

        do {
            let outcome = try await reader.captureContext(for: window, forceOCR: forceOCR)
            lastLayout = outcome.layout

            if outcome.unchanged && !forceAI {
                return
            }

            if let ctx = outcome.context {
                let digestChanged = ctx.digest != capturedContext?.digest
                capturedContext = ctx
                errorMessage = nil

                let shouldTriggerAI = forceAI || (settings.autoSuggest && digestChanged && ctx.digest != lastGeneratedDigest && !ctx.messages.isEmpty)
                if shouldTriggerAI && settings.isConfigured {
                    generateSuggestions()
                }
            } else if forceAI, capturedContext != nil {
                generateSuggestions()
            }
        } catch {
            if forceOCR {
                errorMessage = error.localizedDescription
            }
        }
    }

    public func importFromClipboard() {
        guard let raw = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty
        else {
            showToast("剪贴板里没有文字，请先在微信复制聊天记录")
            return
        }

        let msgs = ChatParser.parseClipboardChat(raw, myName: settings.salesPersonName)
        guard !msgs.isEmpty else {
            showToast("未识别到有效聊天内容")
            return
        }

        let guessedPeer = msgs.first(where: { $0.sender == .customer })?.senderName ?? capturedContext?.peerName ?? "微信客户"
        let digest = ChatParser.conversationDigest(peerName: guessedPeer, messages: msgs)
        capturedContext = CapturedChatContext(
            peerName: guessedPeer,
            isGroup: false,
            messages: msgs,
            digest: digest,
            capturedAt: Date(),
            source: .clipboard
        )
        errorMessage = nil
        showToast("已从剪贴板读取 \(msgs.count) 条消息")
        if settings.isConfigured {
            generateSuggestions()
        }
    }

    // MARK: - 生成 AI 回复建议

    public func generateSuggestions(overrideInstruction: String? = nil) {
        guard let ctx = capturedContext else {
            Task { await refreshContext(forceOCR: true, forceAI: true) }
            return
        }
        guard settings.isConfigured else {
            errorMessage = settings.mode == .crm
                ? "请先填入车车 CRM 访问令牌完成接入"
                : "请先在设置中配置大模型接口地址与 API Key"
            return
        }

        let effectiveInstruction = (overrideInstruction ?? customInstruction).trimmingCharacters(in: .whitespacesAndNewlines)
        let snapshot = SettingsSnapshot(from: settings)
        let tone = selectedTone
        let lang = selectedLanguage

        aiTask?.cancel()
        isGeneratingAI = true
        errorMessage = nil
        editingSuggestionId = nil

        aiTask = Task { [weak self] in
            guard let self else { return }
            do {
                let res = try await self.aiClient.suggest(
                    settings: snapshot,
                    context: ctx,
                    instruction: effectiveInstruction.isEmpty ? nil : effectiveInstruction,
                    tone: tone,
                    replyLanguage: lang
                )
                if Task.isCancelled { return }
                await MainActor.run {
                    self.response = res
                    self.lastGeneratedDigest = ctx.digest
                    self.isGeneratingAI = false
                    self.errorMessage = nil
                    if overrideInstruction == nil && !self.customInstruction.isEmpty {
                        self.customInstruction = ""
                    }
                }
            } catch {
                if Task.isCancelled { return }
                await MainActor.run {
                    self.isGeneratingAI = false
                    self.errorMessage = error.localizedDescription
                }
            }
        }
    }

    // MARK: - 一键应用到微信 / 复制 / 归档 CRM

    public func applySuggestion(_ suggestion: CopilotSuggestion, customText: String? = nil) {
        let finalText = (customText ?? suggestion.text).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !finalText.isEmpty else { return }

        Task { @MainActor [weak self] in
            guard let self else { return }
            self.tracker.refreshWindowState()
            let res = await self.applier.apply(
                text: finalText,
                to: self.tracker.currentWindow,
                layout: self.lastLayout,
                autoEnter: self.settings.autoEnterOnApply,
                restoreClipboard: self.settings.restoreClipboard
            )
            if res.ok {
                self.lastAppliedSuggestionId = suggestion.id
                self.editingSuggestionId = nil
                self.showToast(res.message)
                Task {
                    try? await Task.sleep(nanoseconds: 1_500_000_000)
                    await self.reader.resetCache()
                }
            } else {
                self.errorMessage = res.message
            }
        }
    }

    public func applySuggestionByIndex(_ index: Int) {
        guard let list = response?.suggestions, index >= 0, index < list.count else { return }
        applySuggestion(list[index])
    }

    public func copyText(_ text: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        showToast("已复制到剪贴板")
    }

    public func archiveCurrentChatToCRM() {
        guard let ctx = capturedContext, !ctx.messages.isEmpty else {
            showToast("暂无可归档的聊天上下文")
            return
        }
        guard settings.mode == .crm, settings.isConfigured else {
            showToast("请先连接车车 CRM")
            return
        }

        let snapshot = SettingsSnapshot(from: settings)
        isArchiving = true
        Task { [weak self] in
            guard let self else { return }
            do {
                let res = try await self.aiClient.archiveToCRM(settings: snapshot, context: ctx)
                await MainActor.run {
                    self.isArchiving = false
                    let n = res.inserted ?? res.archivedCount ?? 0
                    self.showToast(n > 0 ? "已同步 \(n) 条消息到车车 CRM" : "当前记录已在 CRM 中保持最新")
                }
            } catch {
                await MainActor.run {
                    self.isArchiving = false
                    self.showToast("同步失败：\(error.localizedDescription)")
                }
            }
        }
    }

    public func openMatchedCustomerInCRM() {
        guard let path = response?.customer.crmPath, !path.isEmpty else { return }
        let base = settings.normalizedCrmBaseURL
        guard !base.isEmpty, let url = URL(string: "\(base)\(path)") else { return }
        NSWorkspace.shared.open(url)
    }

    public func snapBackToWeChat() {
        isDetached = false
        isCollapsed = false
        onLayoutStateChanged?()
        showToast("已重新贴靠微信边缘")
    }

    public func arrangeWeChatSideBySide() {
        isDetached = false
        if tracker.arrangeSideBySide(panelWidth: CGFloat(settings.panelWidth)) {
            onLayoutStateChanged?()
            showToast("已自动并排对齐微信与副驾")
        } else {
            showToast("请先授予「辅助功能」权限，或把微信略微左移")
        }
    }

    public func toggleCollapsed() {
        isCollapsed.toggle()
        onLayoutStateChanged?()
    }

    public func togglePinned() {
        isPinned.toggle()
        showToast(isPinned ? "已固定悬浮置顶" : "已恢复随微信同层跟随")
        onLayoutStateChanged?()
    }

    public func showToast(_ text: String) {
        toastTask?.cancel()
        toastMessage = text
        toastTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 2_800_000_000)
            guard !Task.isCancelled else { return }
            if self?.toastMessage == text {
                self?.toastMessage = nil
            }
        }
    }
}
