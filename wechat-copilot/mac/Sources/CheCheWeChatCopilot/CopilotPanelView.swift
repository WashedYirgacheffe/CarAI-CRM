import SwiftUI
import AppKit
import CheCheWeChatCopilotCore

// MARK: - 原生窗口顶部拖拽区

private struct PanelDragArea: NSViewRepresentable {
    func makeNSView(context: Context) -> DraggableNSView { DraggableNSView() }
    func updateNSView(_ nsView: DraggableNSView, context: Context) {}

    final class DraggableNSView: NSView {
        override func mouseDown(with event: NSEvent) {
            window?.performDrag(with: event)
        }
    }
}

// MARK: - 车车外贸 CRM 风格侧边栏主视图（完整沿用 agentes 视觉体系 + AiDock 排版 + 长期记忆时间线）

public struct CopilotPanelView: View {
    @ObservedObject public var viewModel: CopilotViewModel
    @ObservedObject private var permissions: PermissionsManager
    @ObservedObject private var settings: SettingsStore
    @ObservedObject private var tracker: WeChatWindowTracker
    @Environment(\.colorScheme) private var scheme

    @State private var showTokenPlaintext = false

    private let quickIntents: [(title: String, prompt: String)] = [
        ("更委婉", "保持核心意思不变，语气更礼貌专业、更温和"),
        ("催进度", "温和专业地跟进对方或群内当前进展，推动回复"),
        ("问规格数量", "礼貌询问目标采购数量、具体规格型号与目的港，便于精准报价"),
        ("寄样品", "主动提出可寄送样品或安排视频验厂看货"),
        ("守住价格", "委婉说明已是工厂直供优价，强调品质与交期保障，量大可给阶梯价"),
    ]

    public init(viewModel: CopilotViewModel) {
        self.viewModel = viewModel
        self.permissions = viewModel.permissions
        self.settings = viewModel.settings
        self.tracker = viewModel.tracker
    }

    public var body: some View {
        Group {
            if viewModel.isCollapsed {
                collapsedRail
            } else {
                expandedSidebar
            }
        }
        .animation(.easeOut(duration: 0.16), value: viewModel.isCollapsed)
        .animation(.easeOut(duration: 0.16), value: viewModel.toastMessage)
    }

    // MARK: - 折叠态贴边耳标（车车 CRM 冰蓝侧栏 + 活体小助手）

    private var collapsedRail: some View {
        Button(action: { viewModel.toggleCollapsed() }) {
            VStack(spacing: 9) {
                CheCheAgentAvatar(size: 24, mood: viewModel.agentMood)
                Text("车车\nAI")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(CheCheTheme.ink(scheme))
                    .multilineTextAlignment(.center)
                    .lineSpacing(1.5)
                CheChePixDot(color: statusPixelColor, size: 5)
                Image(systemName: "chevron.left")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(CheCheTheme.faint(scheme))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(CheCheTheme.side(scheme))
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .stroke(CheCheTheme.line2(scheme), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .help("展开车车外贸 CRM 微信副驾")
    }

    // MARK: - 展开态完整侧边栏（车车 CRM --side 冰蓝浅底 + 像素天空顶栏 + 纯白浮卡）

    private var expandedSidebar: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                crmHeaderBar
                dividerLine

                if !permissions.allGranted {
                    permissionsBand
                    dividerLine
                }

                if !settings.isConfigured {
                    inlineOnboardingView
                } else if viewModel.showHistoryDrawer {
                    savedConversationsView
                } else {
                    mainWorkspaceBody
                }
            }
            .background(CheCheTheme.side(scheme))
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(CheCheTheme.line2(scheme), lineWidth: 1)
            )

            if let toast = viewModel.toastMessage {
                crmToastPill(toast)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .padding(.bottom, settings.isConfigured ? 116 : 20)
                    .padding(.horizontal, 14)
            }
        }
    }

    // MARK: - 车车 CRM 招牌页头（像素天空 + 活体 AI 助手头像 + 像素轨道状态）

    private var statusPixelColor: Color {
        if viewModel.isGeneratingAI || viewModel.isReadingContext { return CheCheTheme.agent(scheme) }
        if !permissions.screenRecordingGranted { return CheCheTheme.warn(scheme) }
        if tracker.currentWindow != nil && viewModel.isMonitoring { return CheCheTheme.ok(scheme) }
        return CheCheTheme.faint(scheme).opacity(0.5)
    }

    private var crmHeaderBar: some View {
        ZStack {
            // 车车 CRM 微信模块色（翠绿）像素天空从右上角柔缓升起
            CheCheTheme.raised(scheme)
            CheChePixelSky(tone: (viewModel.activeConversation?.isGroup ?? false) ? .sky : .green)
            PanelDragArea()

            HStack(spacing: 10) {
                CheCheAgentAvatar(size: 36, mood: viewModel.agentMood)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(headerTitle)
                            .font(.system(size: 14.5, weight: .semibold))
                            .foregroundStyle(CheCheTheme.ink(scheme))
                            .lineLimit(1)
                            .truncationMode(.tail)

                        if viewModel.activeConversation?.isGroup == true {
                            Text("群聊")
                                .font(.system(size: 10, weight: .semibold))
                                .foregroundStyle(CheCheTheme.agent(scheme))
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1.5)
                                .background(CheCheTheme.agentSoft(scheme))
                                .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                        }
                    }

                    HStack(spacing: 5) {
                        if viewModel.isGeneratingAI || viewModel.isReadingContext {
                            CheChePixelSpinner(size: 10, tint: CheCheTheme.agent(scheme))
                        } else {
                            CheChePixDot(color: statusPixelColor, size: 5)
                        }
                        Text(headerSubtitle)
                            .font(.system(size: 11.5))
                            .foregroundStyle(CheCheTheme.faint(scheme))
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 4)

                if viewModel.isDetached {
                    Button("贴回") { viewModel.snapBackToWeChat() }
                        .font(.system(size: 11.5, weight: .medium))
                        .buttonStyle(CheCheButtonStyle(.outline, compact: true))
                }

                headerIconButton(
                    systemName: "clock.arrow.circlepath",
                    active: viewModel.showHistoryDrawer,
                    help: "查看已沉淀的长期会话记忆列表"
                ) {
                    viewModel.showHistoryDrawer.toggle()
                }

                headerIconButton(
                    systemName: "arrow.clockwise",
                    active: false,
                    help: "立即识别当前画面并重新生成 (⌘R)"
                ) {
                    Task { await viewModel.refreshContext(forceOCR: true, forceAI: true) }
                }

                Menu {
                    Button(viewModel.isMonitoring ? "暂停实时监听" : "恢复实时监听") {
                        viewModel.isMonitoring.toggle()
                        viewModel.showToast(viewModel.isMonitoring ? "已恢复实时监听" : "已暂停实时监听")
                    }
                    Button("从剪贴板导入聊天记录") {
                        viewModel.importFromClipboard()
                    }
                    if settings.mode == .crm && settings.isConfigured {
                        Button("将全部长记忆同步到车车 CRM") {
                            viewModel.archiveCurrentChatToCRM()
                        }
                        .disabled(viewModel.activeConversation?.messages.isEmpty ?? true)
                    }
                    Divider()
                    Button("清空当前会话的本地记忆") {
                        viewModel.clearCurrentConversationMemory()
                    }
                    .disabled(viewModel.activeConversation == nil)
                    Button("在 Finder 打开记忆存储目录") {
                        viewModel.openMemoryFolderInFinder()
                    }
                    Divider()
                    Button("自动并排对齐微信与副驾") {
                        viewModel.arrangeWeChatSideBySide()
                    }
                    Button(viewModel.isPinned ? "取消始终置顶" : "始终置顶（切软件不退后）") {
                        viewModel.togglePinned()
                    }
                    Divider()
                    Button("偏好设置…") {
                        viewModel.onRequestOpenSettings?()
                    }
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(CheCheTheme.ink2(scheme).opacity(0.75))
                        .frame(width: 26, height: 26)
                        .contentShape(Rectangle())
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help("更多操作与设置")

                headerIconButton(
                    systemName: "chevron.right.to.line",
                    active: false,
                    help: "收起为右侧耳标"
                ) {
                    viewModel.toggleCollapsed()
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .frame(height: 58)
        .clipped()
    }

    private var headerTitle: String {
        if let peer = viewModel.activeConversation?.peerName, !peer.isEmpty {
            return peer
        }
        return "车车微信副驾"
    }

    private var headerSubtitle: String {
        if viewModel.isGeneratingAI { return "正在结合长期记忆与 CRM 撰写…" }
        if viewModel.isReadingContext { return "正在读取并拼接微信上下文…" }
        if !settings.isConfigured { return "连接车车外贸 CRM 启用实时副驾" }
        if !permissions.screenRecordingGranted { return "等待屏幕录制权限 · 可用剪贴板" }
        if tracker.currentWindow == nil { return "打开微信即可自动贴边跟随" }
        if let total = viewModel.activeConversation?.messages.count, total > 0 {
            return viewModel.isMonitoring ? "长期记忆 \(total) 条 · 实时拼接中" : "长期记忆 \(total) 条 · 已暂停"
        }
        return "实时跟随微信聊天中"
    }

    private func headerIconButton(systemName: String, active: Bool, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(active ? CheCheTheme.agent(scheme) : CheCheTheme.ink2(scheme).opacity(0.72))
                .frame(width: 26, height: 26)
                .background(active ? CheCheTheme.agentSoft(scheme) : .clear)
                .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
    }

    private var dividerLine: some View {
        Rectangle().fill(CheCheTheme.line(scheme)).frame(height: 1)
    }

    // MARK: - 权限引导条

    private var permissionsBand: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !permissions.screenRecordingGranted {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("开启「屏幕录制」权限")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(CheCheTheme.ink(scheme))
                        Text("本地只读识别微信对话并自动沉淀长期记忆")
                            .font(.system(size: 11.5))
                            .foregroundStyle(CheCheTheme.faint(scheme))
                    }
                    Spacer()
                    Button("去授权") { permissions.requestScreenRecording() }
                        .font(.system(size: 12, weight: .medium))
                        .buttonStyle(CheCheButtonStyle(.outline, compact: true))
                }
            }

            if !permissions.accessibilityGranted {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("开启「辅助功能」权限")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(CheCheTheme.ink(scheme))
                        Text("用于 60fps 跟随微信窗口及一键填入输入框")
                            .font(.system(size: 11.5))
                            .foregroundStyle(CheCheTheme.faint(scheme))
                    }
                    Spacer()
                    Button("去授权") { permissions.requestAccessibility() }
                        .font(.system(size: 12, weight: .medium))
                        .buttonStyle(CheCheButtonStyle(.outline, compact: true))
                }
            }

            HStack(spacing: 6) {
                Text("系统设置里已打开开关？")
                    .font(.system(size: 11.5))
                    .foregroundStyle(CheCheTheme.faint(scheme))
                Button("重启副驾立即生效") { permissions.relaunchApp() }
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(CheCheTheme.agent(scheme))
                    .buttonStyle(.plain)
                Spacer()
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .background(CheCheTheme.warnSoft(scheme).opacity(scheme == .dark ? 0.55 : 0.72))
    }

    // MARK: - 内联接入引导（官方 CarAI 图标 + 车车蓝按钮）

    private var inlineOnboardingView: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    CheCheBrandMark(size: 36)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("接入车车外贸 CRM")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(CheCheTheme.ink(scheme))
                        Text("复用客户档案、报价、订单与产品库")
                            .font(.system(size: 12))
                            .foregroundStyle(CheCheTheme.faint(scheme))
                    }
                }

                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("CRM 地址")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(CheCheTheme.ink(scheme))
                            Spacer()
                            Button("本地 3000") { settings.crmBaseURL = "http://localhost:3000" }
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(CheCheTheme.agent(scheme))
                                .buttonStyle(.plain)
                            Text("·").foregroundStyle(CheCheTheme.faint(scheme))
                            Button("线上 CRM") { settings.crmBaseURL = "https://crm.caraicrm.com" }
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(CheCheTheme.agent(scheme))
                                .buttonStyle(.plain)
                        }

                        TextField("https://crm.caraicrm.com", text: $settings.crmBaseURL)
                            .textFieldStyle(.plain)
                            .font(.system(size: 13))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(CheCheTheme.bg(scheme))
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(CheCheTheme.line2(scheme), lineWidth: 1))
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("访问令牌（cc_pat_…）")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(CheCheTheme.ink(scheme))
                            Spacer()
                            Button("去 CRM 生成 ↗") { viewModel.openCrmTokenSettingsPage() }
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(CheCheTheme.agent(scheme))
                                .buttonStyle(.plain)
                        }

                        HStack(spacing: 6) {
                            Group {
                                if showTokenPlaintext {
                                    TextField("支持 ⌘V 粘贴令牌", text: $settings.crmToken)
                                } else {
                                    SecureField("支持 ⌘V 粘贴令牌", text: $settings.crmToken)
                                }
                            }
                            .textFieldStyle(.plain)
                            .font(.system(size: 13))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(CheCheTheme.bg(scheme))
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(CheCheTheme.line2(scheme), lineWidth: 1))

                            Button(action: { showTokenPlaintext.toggle() }) {
                                Image(systemName: showTokenPlaintext ? "eye.slash" : "eye")
                                    .font(.system(size: 12))
                                    .foregroundStyle(CheCheTheme.faint(scheme))
                                    .frame(width: 28, height: 32)
                            }
                            .buttonStyle(.plain)

                            Button("粘贴") { viewModel.pasteClipboardIntoCrmToken() }
                                .font(.system(size: 12, weight: .medium))
                                .buttonStyle(CheCheButtonStyle(.outline, compact: true))
                        }
                    }

                    if let status = viewModel.connectionStatusText {
                        Text(status)
                            .font(.system(size: 12))
                            .foregroundStyle(viewModel.connectionStatusOK ? CheCheTheme.ok(scheme) : CheCheTheme.danger(scheme))
                    }

                    Button(action: { viewModel.testCurrentConnection(autoRefreshOnSuccess: true) }) {
                        HStack(spacing: 6) {
                            if viewModel.isTestingConnection {
                                CheChePixelSpinner(size: 11, tint: .white)
                            }
                            Text(viewModel.isTestingConnection ? "验证连接中…" : "连接并启用副驾")
                                .font(.system(size: 13, weight: .semibold))
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(CheCheButtonStyle(.brand))
                    .disabled(viewModel.isTestingConnection)

                    HStack {
                        if SettingsStore.readLocalCarcrmConfig() != nil {
                            Button("自动导入本机 carcrm 配置") { viewModel.importFromLocalCarcrm() }
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(CheCheTheme.agent(scheme))
                                .buttonStyle(.plain)
                        }
                        Spacer()
                        Button("改用直连大模型 →") {
                            settings.mode = .directAI
                            viewModel.onRequestOpenSettings?()
                        }
                        .font(.system(size: 12))
                        .foregroundStyle(CheCheTheme.faint(scheme))
                        .buttonStyle(.plain)
                    }
                }
                .padding(14)
                .background(CheCheTheme.raised(scheme))
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(CheCheTheme.line(scheme), lineWidth: 1))
                .shadow(color: Color.black.opacity(scheme == .dark ? 0.35 : 0.05), radius: 6, x: 0, y: 2)
            }
            .padding(14)
        }
    }

    // MARK: - 已沉淀长期会话列表（类似车车 CRM AiDock 的「之前的对话」）

    private var savedConversationsView: some View {
        VStack(spacing: 0) {
            HStack {
                Text("已保存的长期上下文（\(viewModel.savedConversations.count) 个会话）")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(CheCheTheme.ink(scheme))
                Spacer()
                if !viewModel.savedConversations.isEmpty {
                    Button("清空全部") { viewModel.clearAllMemories() }
                        .font(.system(size: 11.5))
                        .foregroundStyle(CheCheTheme.danger(scheme))
                        .buttonStyle(.plain)
                }
                Button("返回建议") { viewModel.showHistoryDrawer = false }
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(CheCheTheme.agent(scheme))
                    .buttonStyle(.plain)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(CheCheTheme.raised(scheme))

            dividerLine

            ScrollView(.vertical, showsIndicators: true) {
                if viewModel.savedConversations.isEmpty {
                    VStack(spacing: 8) {
                        CheCheAgentAvatar(size: 44, mood: .idle)
                        Text("暂无已保存的聊天记忆")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(CheCheTheme.ink(scheme))
                        Text("打开任意微信单聊或群聊后，副驾会自动按会话本地保存最长 500 条拼接记录与滚动摘要。")
                            .font(.system(size: 12))
                            .foregroundStyle(CheCheTheme.faint(scheme))
                            .multilineTextAlignment(.center)
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity)
                } else {
                    VStack(spacing: 8) {
                        ForEach(viewModel.savedConversations) { conv in
                            let isCurrent = conv.key == viewModel.activeConversation?.key
                            HStack(alignment: .top, spacing: 10) {
                                CheCheModuleTile(
                                    systemName: conv.isGroup ? "person.2.fill" : "message.fill",
                                    topColor: conv.isGroup ? CheCheTheme.skyTop : CheCheTheme.wechatTop,
                                    bottomColor: conv.isGroup ? CheCheTheme.skyBottom : CheCheTheme.wechatBottom,
                                    size: 28
                                )

                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(conv.peerName)
                                            .font(.system(size: 13, weight: .semibold))
                                            .foregroundStyle(CheCheTheme.ink(scheme))
                                            .lineLimit(1)
                                        Text("\(conv.messages.count) 条")
                                            .font(.system(size: 10.5, weight: .medium))
                                            .foregroundStyle(CheCheTheme.agent(scheme))
                                            .padding(.horizontal, 5)
                                            .padding(.vertical, 1)
                                            .background(CheCheTheme.agentSoft(scheme))
                                            .clipShape(Capsule())
                                    }
                                    Text(conv.rollingSummary.isEmpty ? (conv.messages.last?.text ?? "") : conv.rollingSummary)
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(CheCheTheme.faint(scheme))
                                        .lineLimit(2)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    viewModel.selectSavedConversation(conv)
                                }

                                Button(action: { viewModel.deleteSavedConversation(conv) }) {
                                    Image(systemName: "trash")
                                        .font(.system(size: 11))
                                        .foregroundStyle(CheCheTheme.faint(scheme))
                                        .frame(width: 24, height: 24)
                                }
                                .buttonStyle(.plain)
                                .help("删除该会话的本地长期记忆")
                            }
                            .padding(11)
                            .background(CheCheTheme.raised(scheme))
                            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .stroke(isCurrent ? CheCheTheme.agent(scheme).opacity(0.45) : CheCheTheme.line(scheme), lineWidth: 1)
                            )
                        }
                    }
                    .padding(12)
                }
            }
        }
    }

    // MARK: - 主工作区（长期记忆条 + 客户档案 + 意图分析 + 3 条回复卡 + 车车风格底栏）

    private var mainWorkspaceBody: some View {
        VStack(spacing: 0) {
            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 10) {
                    if let conv = viewModel.activeConversation, !conv.messages.isEmpty {
                        longTermMemoryCard(conv)
                    }

                    if let customer = viewModel.response?.customer, customer.matched {
                        crmCustomerCard(customer)
                    }

                    if let analysis = viewModel.response?.analysis {
                        analysisCard(analysis)
                    }

                    if let err = viewModel.errorMessage {
                        errorCard(err)
                    }

                    suggestionsSection
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 12)
            }

            dividerLine
            crmBottomComposer
        }
    }

    // MARK: - 长期上下文记忆卡（展示跨屏累计条数 + 滚动摘要 + 可展开全部已存记录）

    private func longTermMemoryCard(_ conv: StoredConversation) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                CheCheModuleTile(
                    systemName: "brain.head.profile",
                    topColor: CheCheTheme.amberTop,
                    bottomColor: CheCheTheme.amberBottom,
                    size: 24
                )

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text("长期记忆 · \(conv.messages.count) 条")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(CheCheTheme.ink(scheme))
                        if viewModel.visibleMessageCount > 0 {
                            Text("本屏 \(viewModel.visibleMessageCount) 条")
                                .font(.system(size: 10.5))
                                .foregroundStyle(CheCheTheme.faint(scheme))
                        }
                    }
                    Text(conv.isGroup ? "群聊向上翻页可自动补录更早消息" : "切走或重启后仍保留完整上下文")
                        .font(.system(size: 10.5))
                        .foregroundStyle(CheCheTheme.faint(scheme))
                }

                Spacer(minLength: 4)

                if settings.mode == .crm && settings.isConfigured {
                    Button(action: { viewModel.archiveCurrentChatToCRM() }) {
                        if viewModel.isArchiving {
                            CheChePixelSpinner(size: 11, tint: CheCheTheme.agent(scheme))
                        } else {
                            Image(systemName: "icloud.and.arrow.up")
                                .font(.system(size: 11.5, weight: .medium))
                        }
                    }
                    .buttonStyle(CheCheButtonStyle(.softBrand, compact: true))
                    .disabled(viewModel.isArchiving)
                    .help("将当前长期记忆同步归档到车车 CRM")
                }

                Button(action: { viewModel.showContextDrawer.toggle() }) {
                    Image(systemName: viewModel.showContextDrawer ? "chevron.up" : "chevron.down")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(CheCheTheme.faint(scheme))
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .help(viewModel.showContextDrawer ? "收起长期记忆原文" : "展开查看全部已保存上下文")
            }

            if !conv.rollingSummary.isEmpty {
                HStack(alignment: .top, spacing: 7) {
                    Rectangle()
                        .fill(CheCheTheme.amberBottom.opacity(0.65))
                        .frame(width: 2.5)
                        .clipShape(Capsule())
                    Text(conv.rollingSummary)
                        .font(.system(size: 11.5))
                        .lineSpacing(2.5)
                        .foregroundStyle(CheCheTheme.ink2(scheme))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if viewModel.showContextDrawer {
                Divider().overlay(CheCheTheme.line(scheme))

                ScrollView(.vertical, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(conv.messages.suffix(40)) { msg in
                            HStack(alignment: .top, spacing: 6) {
                                Text(msg.sender == .me ? "我方" : (msg.senderName ?? "对方"))
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(msg.sender == .me ? CheCheTheme.ok(scheme) : CheCheTheme.agent(scheme))
                                    .lineLimit(1)
                                    .frame(width: 44, alignment: .leading)
                                Text(msg.text)
                                    .font(.system(size: 11.5))
                                    .lineSpacing(2)
                                    .foregroundStyle(CheCheTheme.ink(scheme))
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
                .frame(maxHeight: 190)

                HStack {
                    Text("已展示最近 \(min(40, conv.messages.count)) / \(conv.messages.count) 条")
                        .font(.system(size: 10.5))
                        .foregroundStyle(CheCheTheme.faint(scheme))
                    Spacer()
                    Button("清空本会话记忆") {
                        viewModel.clearCurrentConversationMemory()
                    }
                    .font(.system(size: 11))
                    .foregroundStyle(CheCheTheme.danger(scheme))
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(11)
        .background(CheCheTheme.raised(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(CheCheTheme.line(scheme), lineWidth: 1))
        .shadow(color: Color.black.opacity(scheme == .dark ? 0.30 : 0.04), radius: 4, x: 0, y: 1.5)
    }

    // MARK: - CRM 命中客户卡（官方 CarAI 标 + Agent 蓝跳转）

    private func crmCustomerCard(_ customer: CopilotCustomerCard) -> some View {
        HStack(spacing: 9) {
            CheCheBrandMark(size: 24)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(customer.name ?? "CRM 客户")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(CheCheTheme.ink(scheme))
                        .lineLimit(1)
                    if let grade = customer.grade, !grade.isEmpty {
                        Text("\(grade)级")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(CheCheTheme.agent(scheme))
                            .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                    }
                }
                if let summary = customer.summary, !summary.isEmpty {
                    Text(summary)
                        .font(.system(size: 11))
                        .foregroundStyle(CheCheTheme.faint(scheme))
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            if customer.crmPath != nil {
                Button("CRM ↗") { viewModel.openMatchedCustomerInCRM() }
                    .font(.system(size: 11.5, weight: .semibold))
                    .buttonStyle(CheCheButtonStyle(.softBrand, compact: true))
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 9)
        .background(CheCheTheme.raised(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(CheCheTheme.agent(scheme).opacity(0.24), lineWidth: 1))
        .shadow(color: Color.black.opacity(scheme == .dark ? 0.30 : 0.04), radius: 4, x: 0, y: 1.5)
    }

    // MARK: - 意图分析与风险提示

    private func analysisCard(_ analysis: CopilotAnalysis) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
                Text(analysis.intent)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(CheCheTheme.agent(scheme))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(CheCheTheme.agentSoft(scheme))
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))

                Text(analysis.stage)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(CheCheTheme.faint(scheme))
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2.5)
                    .background(CheCheTheme.sunken(scheme))
                    .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))

                Spacer(minLength: 4)

                if !analysis.dataUsed.isEmpty {
                    Text(analysis.dataUsed.prefix(2).joined(separator: " · "))
                        .font(.system(size: 10.5))
                        .foregroundStyle(CheCheTheme.faint(scheme))
                        .lineLimit(1)
                }
            }

            if !analysis.summaryZh.isEmpty {
                Text(analysis.summaryZh)
                    .font(.system(size: 12.5))
                    .lineSpacing(2.5)
                    .foregroundStyle(CheCheTheme.ink(scheme))
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let risk = analysis.riskAlert, !risk.isEmpty {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(CheCheTheme.warn(scheme))
                        .padding(.top, 1)
                    Text(risk)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(CheCheTheme.warn(scheme))
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 9)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(CheCheTheme.warnSoft(scheme))
                .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
            }
        }
        .padding(11)
        .background(CheCheTheme.raised(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(CheCheTheme.line(scheme), lineWidth: 1))
        .shadow(color: Color.black.opacity(scheme == .dark ? 0.30 : 0.04), radius: 4, x: 0, y: 1.5)
    }

    private func errorCard(_ err: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 7) {
                Rectangle().fill(CheCheTheme.danger(scheme)).frame(width: 2.5).clipShape(Capsule())
                Text(err)
                    .font(.system(size: 12))
                    .lineSpacing(2.5)
                    .foregroundStyle(CheCheTheme.ink(scheme))
                    .fixedSize(horizontal: false, vertical: true)
            }
            if err.contains("尚未部署") {
                HStack(spacing: 8) {
                    Button("切到本地 3000") {
                        settings.crmBaseURL = "http://localhost:3000"
                        viewModel.generateSuggestions()
                    }
                    .font(.system(size: 11.5, weight: .medium))
                    .buttonStyle(CheCheButtonStyle(.outline, compact: true))

                    Button("打开设置") { viewModel.onRequestOpenSettings?() }
                        .font(.system(size: 11.5, weight: .medium))
                        .buttonStyle(CheCheButtonStyle(.softBrand, compact: true))
                }
            }
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CheCheTheme.dangerSoft(scheme).opacity(scheme == .dark ? 0.55 : 0.7))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    // MARK: - 3 条 AI 建议卡片（车车 CRM surface 白卡 + ac-lift 浮起 + Agent 蓝主操作）

    @ViewBuilder
    private var suggestionsSection: some View {
        if viewModel.isGeneratingAI {
            VStack(spacing: 10) {
                ForEach(0..<3, id: \.self) { _ in
                    VStack(alignment: .leading, spacing: 9) {
                        HStack(spacing: 6) {
                            CheChePixelSpinner(size: 10, tint: CheCheTheme.agent(scheme))
                            RoundedRectangle(cornerRadius: 4).fill(CheCheTheme.sunken(scheme)).frame(width: 80, height: 11)
                        }
                        RoundedRectangle(cornerRadius: 4).fill(CheCheTheme.sunken(scheme)).frame(height: 13)
                        RoundedRectangle(cornerRadius: 4).fill(CheCheTheme.sunken(scheme)).frame(width: 210, height: 13)
                        RoundedRectangle(cornerRadius: 10).fill(CheCheTheme.sunken(scheme)).frame(height: 30)
                    }
                    .padding(13)
                    .background(CheCheTheme.raised(scheme))
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(CheCheTheme.line(scheme), lineWidth: 1))
                }
            }
        } else if let suggestions = viewModel.response?.suggestions, !suggestions.isEmpty {
            VStack(spacing: 10) {
                ForEach(Array(suggestions.enumerated()), id: \.element.id) { index, item in
                    CheCheSuggestionCard(
                        item: item,
                        index: index,
                        isPrimary: index == 0,
                        isApplied: viewModel.lastAppliedSuggestionId == item.id,
                        isEditing: viewModel.editingSuggestionId == item.id,
                        autoEnter: settings.autoEnterOnApply,
                        editingText: $viewModel.editingText,
                        onApply: { text in viewModel.applySuggestion(item, customText: text) },
                        onToggleEdit: {
                            if viewModel.editingSuggestionId == item.id {
                                viewModel.editingSuggestionId = nil
                            } else {
                                viewModel.editingSuggestionId = item.id
                                viewModel.editingText = item.text
                            }
                        },
                        onCopy: { text in viewModel.copyText(text) }
                    )
                }
            }
        } else {
            emptyReadyCard
        }
    }

    private var emptyReadyCard: some View {
        VStack(spacing: 12) {
            ZStack {
                CheChePixelSky(tone: .sky)
                    .frame(height: 74)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                CheCheAgentAvatar(size: 52, mood: viewModel.agentMood)
            }

            VStack(spacing: 4) {
                Text("今天想让车车副驾帮你回哪位客户？")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundStyle(CheCheTheme.ink(scheme))
                Text("在左侧微信打开任意单聊或群聊，副驾会自动保存长期上下文，并联动车车 CRM 给出 3 条地道回复。")
                    .font(.system(size: 12))
                    .lineSpacing(2.5)
                    .foregroundStyle(CheCheTheme.faint(scheme))
                    .multilineTextAlignment(.center)
            }

            HStack(spacing: 8) {
                Button("读取当前聊天") {
                    Task { await viewModel.refreshContext(forceOCR: true, forceAI: true) }
                }
                .font(.system(size: 12.5, weight: .semibold))
                .buttonStyle(CheCheButtonStyle(.brand))

                Button("读剪贴板") {
                    viewModel.importFromClipboard()
                }
                .font(.system(size: 12.5, weight: .medium))
                .buttonStyle(CheCheButtonStyle(.outline))
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity)
        .background(CheCheTheme.raised(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(CheCheTheme.line(scheme), lineWidth: 1))
        .shadow(color: Color.black.opacity(scheme == .dark ? 0.30 : 0.04), radius: 5, x: 0, y: 2)
    }

    // MARK: - 底部车车 AiDock 同款输入栏

    private var crmBottomComposer: some View {
        VStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(quickIntents, id: \.title) { chip in
                        Button(chip.title) {
                            viewModel.generateSuggestions(overrideInstruction: chip.prompt)
                        }
                        .font(.system(size: 11.5, weight: .medium))
                        .buttonStyle(CheCheButtonStyle(.outline, compact: true))
                    }
                }
            }

            // 严格复刻 AiDock 的 rounded-xl border-[--line-strong] + 右侧 Agent 蓝实心发送钮
            HStack(spacing: 6) {
                TextField("输入中文要点（如：MOQ 500，交期 15 天）回车生成…", text: $viewModel.customInstruction)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .foregroundStyle(CheCheTheme.ink(scheme))
                    .onSubmit { viewModel.generateSuggestions() }

                Button(action: { viewModel.generateSuggestions() }) {
                    Image(systemName: "paperplane.fill")
                        .font(.system(size: 11.5, weight: .semibold))
                        .frame(width: 14, height: 14)
                }
                .buttonStyle(CheCheButtonStyle(.brand, compact: true))
                .disabled(viewModel.isGeneratingAI)
                .help("按要点生成地道回复")
            }
            .padding(.leading, 11)
            .padding(.trailing, 5)
            .padding(.vertical, 5)
            .background(CheCheTheme.raised(scheme))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(CheCheTheme.lineStrong(scheme), lineWidth: 1)
            )

            HStack(spacing: 10) {
                Menu {
                    ForEach(ReplyTone.allCases, id: \.self) { t in
                        Button(t.label) { viewModel.selectedTone = t }
                    }
                } label: {
                    HStack(spacing: 3) {
                        Text(viewModel.selectedTone.label)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 8.5))
                    }
                    .font(.system(size: 11))
                    .foregroundStyle(CheCheTheme.faint(scheme))
                }
                .menuStyle(.borderlessButton)
                .fixedSize()

                Menu {
                    ForEach(ReplyLanguageOption.allCases, id: \.self) { lang in
                        Button(lang.label) { viewModel.selectedLanguage = lang }
                    }
                } label: {
                    HStack(spacing: 3) {
                        Text(viewModel.selectedLanguage == .auto ? "自动语种" : viewModel.selectedLanguage.rawValue)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 8.5))
                    }
                    .font(.system(size: 11))
                    .foregroundStyle(CheCheTheme.faint(scheme))
                }
                .menuStyle(.borderlessButton)
                .fixedSize()

                Spacer(minLength: 4)

                Text("⌘1–3")
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(CheCheTheme.faint(scheme))
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(CheCheTheme.raised(scheme).opacity(0.92))
    }

    private func crmToastPill(_ message: String) -> some View {
        HStack(spacing: 8) {
            CheChePixDot(color: CheCheTheme.ok(scheme), size: 6)
            Text(message)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(CheCheTheme.ink(scheme))
                .lineLimit(2)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 8)
        .background(CheCheTheme.raised(scheme))
        .clipShape(Capsule())
        .overlay(Capsule().stroke(CheCheTheme.line2(scheme), lineWidth: 1))
        .shadow(color: Color.black.opacity(scheme == .dark ? 0.45 : 0.12), radius: 10, x: 0, y: 4)
    }
}

// MARK: - 车车 CRM 风格回复建议卡（surface + ac-lift 悬停轻浮 + Agent 蓝推荐主操作）

private struct CheCheSuggestionCard: View {
    let item: CopilotSuggestion
    let index: Int
    let isPrimary: Bool
    let isApplied: Bool
    let isEditing: Bool
    let autoEnter: Bool
    @Binding var editingText: String
    let onApply: (String) -> Void
    let onToggleEdit: () -> Void
    let onCopy: (String) -> Void

    @Environment(\.colorScheme) private var scheme
    @State private var hovered = false

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                Text(item.label)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(CheCheTheme.ink(scheme))

                if isPrimary {
                    Text(item.tag)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(CheCheTheme.agent(scheme))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1.5)
                        .background(CheCheTheme.agentSoft(scheme))
                        .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
                } else if !item.strategy.isEmpty {
                    Text("· \(item.strategy)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(CheCheTheme.faint(scheme))
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                Text("⌘\(index + 1)")
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(CheCheTheme.faint(scheme))
            }

            if isEditing {
                TextEditor(text: $editingText)
                    .font(.system(size: 13))
                    .scrollContentBackground(.hidden)
                    .padding(8)
                    .frame(minHeight: 78, maxHeight: 160)
                    .background(CheCheTheme.bg(scheme))
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(CheCheTheme.agent(scheme).opacity(0.55), lineWidth: 1))
            } else {
                Text(item.text)
                    .font(.system(size: 13))
                    .lineSpacing(3.5)
                    .foregroundStyle(CheCheTheme.ink(scheme))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            if let zh = item.translationZh, !zh.isEmpty, !isEditing {
                HStack(alignment: .top, spacing: 7) {
                    Rectangle()
                        .fill(CheCheTheme.agent(scheme).opacity(0.45))
                        .frame(width: 2)
                        .clipShape(Capsule())
                    Text(zh)
                        .font(.system(size: 12))
                        .lineSpacing(2.5)
                        .foregroundStyle(CheCheTheme.faint(scheme))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if isPrimary && !item.strategy.isEmpty && !isEditing {
                Text(item.strategy)
                    .font(.system(size: 11))
                    .foregroundStyle(CheCheTheme.faint(scheme))
                    .lineLimit(1)
            }

            HStack(spacing: 7) {
                Button(action: { onApply(isEditing ? editingText : item.text) }) {
                    HStack(spacing: 5) {
                        Image(systemName: isApplied ? "checkmark" : "return.left")
                            .font(.system(size: 11, weight: .semibold))
                        Text(isApplied ? "已填入微信" : (autoEnter ? "填入并发送" : "填入微信"))
                            .font(.system(size: 12.5, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(CheCheButtonStyle(isApplied ? .ink : (isPrimary ? .brand : .outline)))

                Button(isEditing ? "取消" : "微调", action: onToggleEdit)
                    .font(.system(size: 12, weight: .medium))
                    .buttonStyle(CheCheButtonStyle(.ghost, compact: true))

                Button(action: { onCopy(isEditing ? editingText : item.text) }) {
                    Image(systemName: "doc.on.doc")
                        .font(.system(size: 11.5))
                }
                .buttonStyle(CheCheButtonStyle(.ghost, compact: true))
                .help("仅复制到剪贴板")
            }
        }
        .padding(13)
        .background(CheCheTheme.raised(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(
                    isApplied
                        ? CheCheTheme.ok(scheme).opacity(0.45)
                        : (isPrimary ? CheCheTheme.agent(scheme).opacity(hovered ? 0.42 : 0.22) : (hovered ? CheCheTheme.line2(scheme) : CheCheTheme.line(scheme))),
                    lineWidth: 1
                )
        )
        // 复刻 agentes .ac-lift 悬停轻浮 + e1/e2 阴影层次
        .offset(y: hovered ? -1.5 : 0)
        .shadow(
            color: Color.black.opacity(scheme == .dark ? (hovered ? 0.42 : 0.26) : (hovered ? 0.08 : 0.04)),
            radius: hovered ? 10 : 4,
            x: 0,
            y: hovered ? 4 : 1.5
        )
        .animation(.easeOut(duration: 0.16), value: hovered)
        .onHover { hovered = $0 }
    }
}
