import Foundation
import AppKit
import Combine
import CheCheWeChatCopilotCore

@MainActor
public final class CopilotViewModel: ObservableObject {
    public let settings: SettingsStore
    public let permissions: PermissionsManager
    public let tracker: WeChatWindowTracker
    public let memoryStore: ConversationMemoryStore
    private let reader: WeChatContextReader
    private let applier: WeChatReplyApplier
    private let aiClient: AISuggestionClient

    @Published public var isMonitoring: Bool = true
    @Published public var isPinned: Bool = false
    @Published public var isCollapsed: Bool = false
    @Published public var isDetached: Bool = false
    @Published public var showContextDrawer: Bool = false
    @Published public var showHistoryDrawer: Bool = false

    @Published public private(set) var capturedContext: CapturedChatContext?
    @Published public private(set) var activeConversation: StoredConversation?
    @Published public private(set) var savedConversations: [StoredConversation] = []
    @Published public private(set) var visibleMessageCount: Int = 0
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
    private var lastPeerKey: String?
    private var cancellables: Set<AnyCancellable> = []

    public init(
        settings: SettingsStore = SettingsStore(),
        permissions: PermissionsManager? = nil,
        tracker: WeChatWindowTracker? = nil,
        memoryStore: ConversationMemoryStore = ConversationMemoryStore(),
        reader: WeChatContextReader = WeChatContextReader(),
        applier: WeChatReplyApplier? = nil,
        aiClient: AISuggestionClient = AISuggestionClient()
    ) {
        self.settings = settings
        self.permissions = permissions ?? PermissionsManager()
        self.tracker = tracker ?? WeChatWindowTracker()
        self.memoryStore = memoryStore
        self.reader = reader
        self.applier = applier ?? WeChatReplyApplier()
        self.aiClient = aiClient
        self.selectedTone = settings.defaultTone
        self.selectedLanguage = settings.replyLanguage
        self.savedConversations = memoryStore.loadAll()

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

    public var agentMood: CheCheAgentMood {
        if isGeneratingAI { return .writing }
        if isReadingContext { return .thinking }
        return .idle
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

    // MARK: - 快速接入辅助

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
        if let url = URL(string: "\(base)/settings/api-keys") {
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

    // MARK: - 抓取微信实时上下文 + 长期记忆自动拼接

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

            if let rawCtx = outcome.context {
                applyCapturedSnapshot(rawCtx, forceAI: forceAI)
            } else if forceAI, capturedContext != nil {
                generateSuggestions()
            }
        } catch {
            if forceOCR {
                errorMessage = error.localizedDescription
            }
        }
    }

    /// 把本屏识别到的气泡严格按当前联系人/群聊归属并入时间线（绝不沿用上一个联系人名串号！）
    private func applyCapturedSnapshot(_ rawCtx: CapturedChatContext, forceAI: Bool) {
        let peerName = rawCtx.peerName.trimmingCharacters(in: .whitespacesAndNewlines)

        // 关键保护：未识别到有效聊天对象名时（例如微信切窗瞬间或打开了非聊天页），绝不写入上一个联系人的记忆！
        guard !peerName.isEmpty else {
            if forceAI {
                showToast("未识别到当前微信联系人标题，请确认微信停留在聊天界面")
            }
            return
        }

        let peerKey = ConversationMemoryStore.conversationKey(for: peerName)
        let switchedConversation = lastPeerKey != nil && lastPeerKey != peerKey
        lastPeerKey = peerKey

        // 切换到新联系人/新群聊时：立刻清空上一位联系人的 AI 建议、编辑态与客户卡，彻底杜绝串号！
        if switchedConversation {
            aiTask?.cancel()
            isGeneratingAI = false
            response = nil
            errorMessage = nil
            lastAppliedSuggestionId = nil
            editingSuggestionId = nil
            lastGeneratedDigest = nil
        }

        let merge = memoryStore.ingest(
            peerName: peerName,
            isGroup: rawCtx.isGroup,
            visibleMessages: rawCtx.messages,
            allowUnanchoredAppend: forceAI || rawCtx.source == .clipboard
        )
        let conv = merge.conversation
        activeConversation = conv
        visibleMessageCount = merge.visibleCount
        if merge.addedCount > 0 || merge.prependedCount > 0 || switchedConversation {
            savedConversations = memoryStore.loadAll()
        }

        // 发送给 AI 的是按时间严格排好序的长上下文（最多 40 条）+ 持久化早期滚动摘要
        let mergedMessages = conv.messages.suffix(40).map(\.asChatMessage)
        let mergedDigest = ChatParser.conversationDigest(peerName: conv.peerName, messages: Array(mergedMessages))

        capturedContext = CapturedChatContext(
            peerName: conv.peerName,
            isGroup: conv.isGroup,
            messages: Array(mergedMessages),
            digest: mergedDigest,
            capturedAt: rawCtx.capturedAt,
            source: rawCtx.source,
            chatPaneMinXFraction: rawCtx.chatPaneMinXFraction,
            composerMinYFraction: rawCtx.composerMinYFraction
        )
        errorMessage = nil

        if merge.skippedUnanchoredScroll && !forceAI {
            showToast("正在浏览较早历史，缓慢滚动可自动按序拼接")
            return
        }

        if merge.prependedCount > 0 && merge.addedCount == 0 && !forceAI {
            showToast("已按序补录 \(merge.prependedCount) 条更早历史 · 共 \(conv.messages.count) 条")
            return
        }

        // 如开启了自动云端长记忆同步，收到新消息时静默归档到车车 CRM
        if settings.autoSyncMemoryToCRM && settings.mode == .crm && settings.isConfigured && merge.addedCount > 0 {
            archiveSilentlyToCRM(context: capturedContext!)
        }

        // 仅在切换会话、有实质尾部新消息、或手动点击刷新时触发 AI（回看历史不再反复触发）
        let hasNewMaterial = switchedConversation || merge.addedCount > 0
        let shouldTriggerAI = forceAI || (settings.autoSuggest && hasNewMaterial && mergedDigest != lastGeneratedDigest && !mergedMessages.isEmpty)
        if shouldTriggerAI && settings.isConfigured {
            generateSuggestions()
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

        let guessedPeer = activeConversation?.peerName
            ?? msgs.first(where: { $0.sender == .customer })?.senderName
            ?? "微信客户"
        let digest = ChatParser.conversationDigest(peerName: guessedPeer, messages: msgs)
        let rawCtx = CapturedChatContext(
            peerName: guessedPeer,
            isGroup: activeConversation?.isGroup ?? false,
            messages: msgs,
            digest: digest,
            capturedAt: Date(),
            source: .clipboard
        )
        applyCapturedSnapshot(rawCtx, forceAI: true)
        showToast("已导入 \(msgs.count) 条消息并并入长期记忆")
    }

    // MARK: - 长期记忆管理

    public func selectSavedConversation(_ conv: StoredConversation) {
        activeConversation = conv
        lastPeerKey = conv.key
        visibleMessageCount = 0
        showHistoryDrawer = false
        let mergedMessages = conv.messages.suffix(40).map(\.asChatMessage)
        let digest = ChatParser.conversationDigest(peerName: conv.peerName, messages: Array(mergedMessages))
        capturedContext = CapturedChatContext(
            peerName: conv.peerName,
            isGroup: conv.isGroup,
            messages: Array(mergedMessages),
            digest: digest,
            capturedAt: conv.updatedAt,
            source: .screenOCR
        )
        showToast("已切换查看「\(conv.peerName)」的 \(conv.messages.count) 条长期记忆")
    }

    public func clearCurrentConversationMemory() {
        guard let peer = activeConversation?.peerName ?? capturedContext?.peerName else { return }
        memoryStore.clear(peerName: peer)
        activeConversation = nil
        capturedContext = nil
        response = nil
        lastGeneratedDigest = nil
        visibleMessageCount = 0
        savedConversations = memoryStore.loadAll()
        showToast("已清空「\(peer)」的本地长期记忆")
    }

    public func deleteSavedConversation(_ conv: StoredConversation) {
        memoryStore.clear(peerName: conv.peerName)
        if activeConversation?.key == conv.key {
            activeConversation = nil
            capturedContext = nil
            response = nil
            lastGeneratedDigest = nil
            lastPeerKey = nil
        }
        savedConversations = memoryStore.loadAll()
        showToast("已删除「\(conv.peerName)」的本地记忆")
    }

    public func clearAllMemories() {
        memoryStore.clearAll()
        activeConversation = nil
        capturedContext = nil
        response = nil
        lastGeneratedDigest = nil
        lastPeerKey = nil
        visibleMessageCount = 0
        savedConversations = []
        showToast("已清空全部本机长期记忆")
    }

    public func openMemoryFolderInFinder() {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSTemporaryDirectory())
        let folder = appSupport
            .appendingPathComponent("CheCheWeChatCopilot", isDirectory: true)
            .appendingPathComponent("conversations", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        NSWorkspace.shared.open(folder)
    }

    // MARK: - 生成 AI 回复建议（携带长期记忆 + 滚动摘要）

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
        let rollingSummary = activeConversation?.rollingSummary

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
                    conversationSummary: rollingSummary,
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
                    if let summary = res.memorySummary, !summary.isEmpty {
                        self.memoryStore.updateRollingSummary(peerName: ctx.peerName, summary: summary)
                        self.activeConversation = self.memoryStore.load(peerName: ctx.peerName)
                        self.savedConversations = self.memoryStore.loadAll()
                    }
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
        guard let conv = activeConversation, !conv.messages.isEmpty else {
            showToast("暂无可同步的聊天上下文")
            return
        }
        guard settings.mode == .crm, settings.isConfigured else {
            showToast("请先连接车车 CRM")
            return
        }

        let ctx = CapturedChatContext(
            peerName: conv.peerName,
            isGroup: conv.isGroup,
            messages: conv.messages.suffix(120).map(\.asChatMessage),
            digest: ""
        )
        let snapshot = SettingsSnapshot(from: settings)
        isArchiving = true
        Task { [weak self] in
            guard let self else { return }
            do {
                let res = try await self.aiClient.archiveToCRM(settings: snapshot, context: ctx)
                await MainActor.run {
                    self.isArchiving = false
                    let n = res.inserted ?? res.archivedCount ?? 0
                    self.showToast(n > 0 ? "已将 \(n) 条新消息同步至车车 CRM" : "当前长记忆已与车车 CRM 保持同步")
                }
            } catch {
                await MainActor.run {
                    self.isArchiving = false
                    self.showToast("同步失败：\(error.localizedDescription)")
                }
            }
        }
    }

    private func archiveSilentlyToCRM(context: CapturedChatContext) {
        let snapshot = SettingsSnapshot(from: settings)
        Task {
            _ = try? await aiClient.archiveToCRM(settings: snapshot, context: context)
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
