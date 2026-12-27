import SwiftUI
import AppKit
import CheCheWeChatCopilotCore

// MARK: - Design-Taste 视觉系统（92% 暖中性灰白 + 单一深钴强调色，零紫调，最多两层嵌套）

private enum TasteTheme {
    // Light
    static let canvasLight = Color(red: 0.961, green: 0.961, blue: 0.953) // #F5F5F3
    static let cardLight = Color.white
    static let inkLight = Color(red: 0.078, green: 0.078, blue: 0.075)    // #141413
    static let mutedLight = Color(red: 0.420, green: 0.416, blue: 0.400)  // #6B6A66
    static let accentLight = Color(red: 0.0, green: 0.341, blue: 0.761)   // #0057C2

    // Dark
    static let canvasDark = Color(red: 0.067, green: 0.071, blue: 0.078)  // #111214
    static let cardDark = Color(red: 0.098, green: 0.106, blue: 0.122)    // #191B1F
    static let inkDark = Color(red: 0.953, green: 0.953, blue: 0.945)     // #F3F3F1
    static let mutedDark = Color(red: 0.565, green: 0.569, blue: 0.592)   // #909197
    static let accentDark = Color(red: 0.290, green: 0.576, blue: 1.0)    // #4A93FF

    // Semantic (restrained)
    static let ok = Color(red: 0.075, green: 0.494, blue: 0.294)          // #137E4B
    static let warn = Color(red: 0.675, green: 0.353, blue: 0.0)          // #AC5A00
    static let danger = Color(red: 0.761, green: 0.180, blue: 0.180)      // #C22E2E

    static func canvas(_ scheme: ColorScheme) -> Color { scheme == .dark ? canvasDark : canvasLight }
    static func card(_ scheme: ColorScheme) -> Color { scheme == .dark ? cardDark : cardLight }
    static func ink(_ scheme: ColorScheme) -> Color { scheme == .dark ? inkDark : inkLight }
    static func muted(_ scheme: ColorScheme) -> Color { scheme == .dark ? mutedDark : mutedLight }
    static func accent(_ scheme: ColorScheme) -> Color { scheme == .dark ? accentDark : accentLight }
    static func hairline(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.09) : Color(red: 0.078, green: 0.078, blue: 0.075).opacity(0.09)
    }
    static func borderHover(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.18) : Color(red: 0.078, green: 0.078, blue: 0.075).opacity(0.20)
    }
    static func subtleFill(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Color.white.opacity(0.05) : Color(red: 0.078, green: 0.078, blue: 0.075).opacity(0.045)
    }
}

// MARK: - 原生窗口顶部拖拽区（不阻断按钮点击）

private struct PanelDragArea: NSViewRepresentable {
    func makeNSView(context: Context) -> DraggableNSView { DraggableNSView() }
    func updateNSView(_ nsView: DraggableNSView, context: Context) {}

    final class DraggableNSView: NSView {
        override func mouseDown(with event: NSEvent) {
            window?.performDrag(with: event)
        }
    }
}

// MARK: - 触感微动效按钮样式（Hover 平滑过渡 + Click 微按压）

private struct TactileButtonStyle: ButtonStyle {
    enum Variant { case primary, secondary, quiet }
    let variant: Variant
    let scheme: ColorScheme
    @State private var hovered = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, variant == .quiet ? 8 : 12)
            .padding(.vertical, variant == .quiet ? 5 : 7)
            .background(background(pressed: configuration.isPressed))
            .foregroundStyle(foreground)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .stroke(borderColor, lineWidth: variant == .secondary ? 1 : 0)
            )
            .scaleEffect(configuration.isPressed ? 0.985 : 1.0)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
            .animation(.easeOut(duration: 0.14), value: hovered)
            .onHover { hovered = $0 }
    }

    private var foreground: Color {
        switch variant {
        case .primary:
            return scheme == .dark ? TasteTheme.inkLight : Color.white
        case .secondary, .quiet:
            return TasteTheme.ink(scheme)
        }
    }

    private func background(pressed: Bool) -> Color {
        switch variant {
        case .primary:
            let base = TasteTheme.ink(scheme)
            if pressed { return base.opacity(0.82) }
            return hovered ? base.opacity(0.90) : base
        case .secondary:
            if pressed { return TasteTheme.subtleFill(scheme).opacity(1.8) }
            return hovered ? TasteTheme.subtleFill(scheme) : TasteTheme.card(scheme)
        case .quiet:
            if pressed { return TasteTheme.subtleFill(scheme).opacity(1.6) }
            return hovered ? TasteTheme.subtleFill(scheme) : Color.clear
        }
    }

    private var borderColor: Color {
        hovered ? TasteTheme.borderHover(scheme) : TasteTheme.hairline(scheme)
    }
}

// MARK: - 主悬浮侧栏视图

public struct CopilotPanelView: View {
    @ObservedObject public var viewModel: CopilotViewModel
    @ObservedObject private var permissions: PermissionsManager
    @ObservedObject private var settings: SettingsStore
    @ObservedObject private var tracker: WeChatWindowTracker
    @Environment(\.colorScheme) private var scheme

    @State private var showTokenPlaintext = false

    private let quickIntents: [(title: String, prompt: String)] = [
        ("更委婉", "保持核心意思不变，语气更礼貌专业、更温和"),
        ("催进度", "温和专业地跟进客户当前进展，推动回复"),
        ("问数量规格", "礼貌询问目标采购数量、具体规格型号与目的港，便于给出准确报价"),
        ("寄样品", "主动提出可寄送样品或安排视频看厂验货"),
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
                expandedWorkspace
            }
        }
        .animation(.easeOut(duration: 0.16), value: viewModel.isCollapsed)
        .animation(.easeOut(duration: 0.16), value: viewModel.toastMessage)
    }

    // MARK: - 折叠态贴边耳标（36pt 极简竖条）

    private var collapsedRail: some View {
        Button(action: { viewModel.toggleCollapsed() }) {
            VStack(spacing: 10) {
                brandGlyph(size: 16)
                Text("副\n驾")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(TasteTheme.ink(scheme))
                    .multilineTextAlignment(.center)
                    .lineSpacing(2)
                Circle()
                    .fill(liveDotColor)
                    .frame(width: 6, height: 6)
                Image(systemName: "chevron.left")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(TasteTheme.muted(scheme))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(TasteTheme.canvas(scheme))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(TasteTheme.hairline(scheme), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
        .help("展开车车微信 AI 副驾")
    }

    // MARK: - 展开态工作区（统一 16pt 左右边缘齐平）

    private var expandedWorkspace: some View {
        ZStack(alignment: .bottom) {
            VStack(spacing: 0) {
                topBar
                hairlineDivider

                if !permissions.allGranted {
                    permissionsBand
                    hairlineDivider
                }

                if !settings.isConfigured {
                    inlineOnboardingView
                } else {
                    activeCopilotBody
                }
            }
            .background(TasteTheme.canvas(scheme))
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(TasteTheme.hairline(scheme), lineWidth: 1)
            )

            if let toast = viewModel.toastMessage {
                toastPill(toast)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .padding(.bottom, settings.isConfigured ? 102 : 20)
                    .padding(.horizontal, 16)
            }
        }
    }

    // MARK: - 顶部栏（可拖拽移动，仅保留 3 个核心操作，零杂乱图标墙）

    private var liveDotColor: Color {
        if viewModel.isGeneratingAI || viewModel.isReadingContext { return TasteTheme.accent(scheme) }
        if !permissions.screenRecordingGranted { return TasteTheme.warn }
        if tracker.currentWindow != nil && viewModel.isMonitoring { return TasteTheme.ok }
        return TasteTheme.muted(scheme).opacity(0.45)
    }

    private var topBar: some View {
        ZStack {
            PanelDragArea()

            HStack(spacing: 10) {
                brandGlyph(size: 18)

                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(headerTitle)
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(TasteTheme.ink(scheme))
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Circle()
                            .fill(liveDotColor)
                            .frame(width: 6, height: 6)
                    }
                    Text(headerSubtitle)
                        .font(.system(size: 11.5))
                        .foregroundStyle(TasteTheme.muted(scheme))
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                if viewModel.isDetached {
                    Button("贴回微信") {
                        viewModel.snapBackToWeChat()
                    }
                    .font(.system(size: 11.5, weight: .medium))
                    .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))
                }

                topIconButton(systemName: "arrow.clockwise", help: "刷新上下文并重新生成 (⌘R)") {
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
                        Button("将当前对话同步到 CRM") {
                            viewModel.archiveCurrentChatToCRM()
                        }
                        .disabled(viewModel.capturedContext?.messages.isEmpty ?? true)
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
                        .foregroundStyle(TasteTheme.muted(scheme))
                        .frame(width: 26, height: 26)
                        .contentShape(Rectangle())
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help("更多操作与设置")

                topIconButton(systemName: "chevron.right.to.line", help: "折叠为右侧耳标") {
                    viewModel.toggleCollapsed()
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 11)
        }
        .frame(height: 50)
    }

    private var headerTitle: String {
        if let peer = viewModel.capturedContext?.peerName, !peer.isEmpty {
            return peer
        }
        return "车车微信副驾"
    }

    private var headerSubtitle: String {
        if viewModel.isGeneratingAI { return "正在结合 CRM 生成回复…" }
        if viewModel.isReadingContext { return "正在读取当前对话…" }
        if !settings.isConfigured { return "连接车车外贸 CRM 后立即生效" }
        if !permissions.screenRecordingGranted { return "等待屏幕录制权限 · 可用剪贴板导入" }
        if tracker.currentWindow == nil { return "打开微信即可自动贴边跟随" }
        if let count = viewModel.capturedContext?.messages.count, count > 0 {
            return viewModel.isMonitoring ? "已读取 \(count) 条对话 · 实时同步中" : "已读取 \(count) 条对话 · 监听已暂停"
        }
        return "实时跟随微信聊天中"
    }

    private func topIconButton(systemName: String, help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(TasteTheme.muted(scheme))
                .frame(width: 26, height: 26)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
    }

    /// 极简几何品牌标（与 AppIcon 同源：左侧微信对话块 + 右侧钴蓝副驾条）
    private func brandGlyph(size: CGFloat) -> some View {
        HStack(spacing: size * 0.14) {
            RoundedRectangle(cornerRadius: size * 0.18, style: .continuous)
                .fill(TasteTheme.ink(scheme))
                .frame(width: size * 0.62, height: size)
            RoundedRectangle(cornerRadius: size * 0.12, style: .continuous)
                .fill(TasteTheme.accent(scheme))
                .frame(width: size * 0.24, height: size)
        }
        .frame(width: size, height: size)
    }

    private var hairlineDivider: some View {
        Rectangle()
            .fill(TasteTheme.hairline(scheme))
            .frame(height: 1)
    }

    // MARK: - 权限引导条（克制、单层、授权后自动消失）

    private var permissionsBand: some View {
        VStack(alignment: .leading, spacing: 8) {
            if !permissions.screenRecordingGranted {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("开启「屏幕录制」权限")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(TasteTheme.ink(scheme))
                        Text("本地只读识别微信对话；系统里勾选后需重启生效")
                            .font(.system(size: 11.5))
                            .foregroundStyle(TasteTheme.muted(scheme))
                    }
                    Spacer()
                    Button("前往授权") { permissions.requestScreenRecording() }
                        .font(.system(size: 12, weight: .medium))
                        .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))
                }
            }

            if !permissions.accessibilityGranted {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("开启「辅助功能」权限")
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(TasteTheme.ink(scheme))
                        Text("用于拖拽跟随微信窗口及一键填入输入框")
                            .font(.system(size: 11.5))
                            .foregroundStyle(TasteTheme.muted(scheme))
                    }
                    Spacer()
                    Button("前往授权") { permissions.requestAccessibility() }
                        .font(.system(size: 12, weight: .medium))
                        .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))
                }
            }

            HStack(spacing: 8) {
                Text("已在系统设置打开开关？")
                    .font(.system(size: 11.5))
                    .foregroundStyle(TasteTheme.muted(scheme))
                Button("重启副驾立即生效") {
                    permissions.relaunchApp()
                }
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(TasteTheme.accent(scheme))
                .buttonStyle(.plain)
                Spacer()
            }
            .padding(.top, 2)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(TasteTheme.warn.opacity(scheme == .dark ? 0.10 : 0.06))
    }

    // MARK: - 零摩擦内联接入引导（不再弹遮挡大窗，⌘V 与一键粘贴全部即点即用）

    private var inlineOnboardingView: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("接入车车外贸 CRM")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(TasteTheme.ink(scheme))
                    Text("绑定个人访问令牌后，副驾将结合你的客户档案、历史报价、订单物流与产品库实时生成外贸回复。")
                        .font(.system(size: 13))
                        .foregroundStyle(TasteTheme.muted(scheme))
                        .lineSpacing(3)
                }

                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("CRM 地址")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(TasteTheme.ink(scheme))
                            Spacer()
                            Button("本地 3000") { settings.crmBaseURL = "http://localhost:3000" }
                                .font(.system(size: 11.5))
                                .foregroundStyle(TasteTheme.accent(scheme))
                                .buttonStyle(.plain)
                            Text("·").foregroundStyle(TasteTheme.muted(scheme))
                            Button("线上 CRM") { settings.crmBaseURL = "https://crm.caraicrm.com" }
                                .font(.system(size: 11.5))
                                .foregroundStyle(TasteTheme.accent(scheme))
                                .buttonStyle(.plain)
                        }

                        TextField("https://crm.caraicrm.com", text: $settings.crmBaseURL)
                            .textFieldStyle(.plain)
                            .font(.system(size: 13))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(TasteTheme.canvas(scheme))
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(TasteTheme.hairline(scheme), lineWidth: 1))
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("访问令牌（cc_pat_…）")
                                .font(.system(size: 12.5, weight: .medium))
                                .foregroundStyle(TasteTheme.ink(scheme))
                            Spacer()
                            Button("去 CRM 生成 ↗") { viewModel.openCrmTokenSettingsPage() }
                                .font(.system(size: 11.5))
                                .foregroundStyle(TasteTheme.accent(scheme))
                                .buttonStyle(.plain)
                        }

                        HStack(spacing: 6) {
                            Group {
                                if showTokenPlaintext {
                                    TextField("支持 ⌘V 直接粘贴令牌", text: $settings.crmToken)
                                } else {
                                    SecureField("支持 ⌘V 直接粘贴令牌", text: $settings.crmToken)
                                }
                            }
                            .textFieldStyle(.plain)
                            .font(.system(size: 13))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(TasteTheme.canvas(scheme))
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(TasteTheme.hairline(scheme), lineWidth: 1))

                            Button(action: { showTokenPlaintext.toggle() }) {
                                Image(systemName: showTokenPlaintext ? "eye.slash" : "eye")
                                    .font(.system(size: 12))
                                    .foregroundStyle(TasteTheme.muted(scheme))
                                    .frame(width: 30, height: 32)
                            }
                            .buttonStyle(.plain)
                            .help(showTokenPlaintext ? "隐藏令牌" : "显示令牌")

                            Button("粘贴") {
                                viewModel.pasteClipboardIntoCrmToken()
                            }
                            .font(.system(size: 12, weight: .medium))
                            .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))
                        }
                    }

                    if let status = viewModel.connectionStatusText {
                        Text(status)
                            .font(.system(size: 12))
                            .foregroundStyle(viewModel.connectionStatusOK ? TasteTheme.ok : TasteTheme.danger)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    HStack(spacing: 8) {
                        Button(action: {
                            viewModel.testCurrentConnection(autoRefreshOnSuccess: true)
                        }) {
                            HStack(spacing: 6) {
                                if viewModel.isTestingConnection {
                                    ProgressView().controlSize(.small)
                                }
                                Text(viewModel.isTestingConnection ? "验证连接中…" : "连接并启用副驾")
                                    .font(.system(size: 13, weight: .semibold))
                            }
                            .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(TactileButtonStyle(variant: .primary, scheme: scheme))
                        .disabled(viewModel.isTestingConnection)
                    }

                    HStack(spacing: 12) {
                        if SettingsStore.readLocalCarcrmConfig() != nil {
                            Button("自动导入本机 carcrm 令牌") {
                                viewModel.importFromLocalCarcrm()
                            }
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(TasteTheme.accent(scheme))
                            .buttonStyle(.plain)
                        }

                        Spacer()

                        Button("改用直连大模型 →") {
                            settings.mode = .directAI
                            viewModel.onRequestOpenSettings?()
                        }
                        .font(.system(size: 12))
                        .foregroundStyle(TasteTheme.muted(scheme))
                        .buttonStyle(.plain)
                    }
                }
                .padding(16)
                .background(TasteTheme.card(scheme))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(TasteTheme.hairline(scheme), lineWidth: 1))
            }
            .padding(16)
        }
    }

    // MARK: - 已连接主工作区

    private var activeCopilotBody: some View {
        VStack(spacing: 0) {
            // 客户与上下文摘要条（扁平 hairline 分隔，不做嵌套套娃卡片）
            if hasContextHeaderBand {
                contextSummaryBand
                hairlineDivider
            }

            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 12) {
                    if viewModel.showContextDrawer {
                        capturedConversationList
                    }

                    if let err = viewModel.errorMessage {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .top, spacing: 8) {
                                Rectangle()
                                    .fill(TasteTheme.danger)
                                    .frame(width: 2)
                                Text(err)
                                    .font(.system(size: 12.5))
                                    .lineSpacing(3)
                                    .foregroundStyle(TasteTheme.ink(scheme))
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if err.contains("尚未部署") {
                                HStack(spacing: 8) {
                                    Button("切换本地 3000") {
                                        settings.crmBaseURL = "http://localhost:3000"
                                        viewModel.generateSuggestions()
                                    }
                                    .font(.system(size: 11.5, weight: .medium))
                                    .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))

                                    Button("打开设置配直连 Key") {
                                        viewModel.onRequestOpenSettings?()
                                    }
                                    .font(.system(size: 11.5, weight: .medium))
                                    .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))
                                }
                                .padding(.leading, 10)
                            }
                        }
                        .padding(.vertical, 4)
                    }

                    suggestionsList
                }
                .padding(16)
            }

            hairlineDivider
            bottomComposerDock
        }
    }

    private var hasContextHeaderBand: Bool {
        (viewModel.response?.customer.matched == true)
            || (viewModel.response?.analysis != nil)
            || ((viewModel.capturedContext?.messages.count ?? 0) > 0)
    }

    private var contextSummaryBand: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let customer = viewModel.response?.customer, customer.matched {
                HStack(spacing: 6) {
                    Text(customer.name ?? "CRM 客户")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(TasteTheme.ink(scheme))
                        .lineLimit(1)
                    if let summary = customer.summary, !summary.isEmpty {
                        Text("· \(summary)")
                            .font(.system(size: 12))
                            .foregroundStyle(TasteTheme.muted(scheme))
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if customer.crmPath != nil {
                        Button("CRM ↗") { viewModel.openMatchedCustomerInCRM() }
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(TasteTheme.accent(scheme))
                            .buttonStyle(.plain)
                    }
                }
            }

            if let analysis = viewModel.response?.analysis {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(analysis.intent)
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(TasteTheme.accent(scheme))
                    Text("·")
                        .foregroundStyle(TasteTheme.muted(scheme))
                    Text(analysis.summaryZh)
                        .font(.system(size: 12.5))
                        .foregroundStyle(TasteTheme.ink(scheme))
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let risk = analysis.riskAlert, !risk.isEmpty {
                    HStack(alignment: .top, spacing: 8) {
                        Rectangle()
                            .fill(TasteTheme.warn)
                            .frame(width: 2)
                        Text("注意：\(risk)")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(TasteTheme.warn)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.top, 2)
                }
            }

            if let count = viewModel.capturedContext?.messages.count, count > 0 {
                HStack(spacing: 12) {
                    Button(action: { viewModel.showContextDrawer.toggle() }) {
                        HStack(spacing: 4) {
                            Text(viewModel.showContextDrawer ? "收起原文上下文" : "查看已读 \(count) 条原文")
                            Image(systemName: viewModel.showContextDrawer ? "chevron.up" : "chevron.down")
                                .font(.system(size: 9.5, weight: .semibold))
                        }
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(TasteTheme.muted(scheme))
                    }
                    .buttonStyle(.plain)

                    Spacer()

                    if let used = viewModel.response?.analysis.dataUsed, !used.isEmpty {
                        Text(used.prefix(2).joined(separator: " · "))
                            .font(.system(size: 11))
                            .foregroundStyle(TasteTheme.muted(scheme))
                            .lineLimit(1)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .background(TasteTheme.card(scheme).opacity(0.6))
    }

    private var capturedConversationList: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let msgs = viewModel.capturedContext?.messages, !msgs.isEmpty {
                ForEach(msgs.suffix(8)) { msg in
                    HStack(alignment: .top, spacing: 8) {
                        Text(msg.sender == .me ? "我" : "客")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(msg.sender == .me ? TasteTheme.ok : TasteTheme.muted(scheme))
                            .frame(width: 16, alignment: .leading)
                        Text(msg.text)
                            .font(.system(size: 12.5))
                            .foregroundStyle(TasteTheme.ink(scheme))
                            .lineSpacing(2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
        .padding(12)
        .background(TasteTheme.card(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(TasteTheme.hairline(scheme), lineWidth: 1))
    }

    // MARK: - 3 条 AI 建议回复卡片（1 张主推荐实心按钮 + 2 张次级描边按钮，零盒中盒）

    @ViewBuilder
    private var suggestionsList: some View {
        if viewModel.isGeneratingAI {
            VStack(spacing: 12) {
                ForEach(0..<3, id: \.self) { _ in
                    skeletonCard
                }
            }
        } else if let suggestions = viewModel.response?.suggestions, !suggestions.isEmpty {
            VStack(spacing: 12) {
                ForEach(Array(suggestions.enumerated()), id: \.element.id) { index, item in
                    SuggestionCardView(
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
            emptyReadyState
        }
    }

    private var skeletonCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            RoundedRectangle(cornerRadius: 4).fill(TasteTheme.subtleFill(scheme)).frame(width: 96, height: 12)
            RoundedRectangle(cornerRadius: 4).fill(TasteTheme.subtleFill(scheme)).frame(height: 14)
            RoundedRectangle(cornerRadius: 4).fill(TasteTheme.subtleFill(scheme)).frame(width: 210, height: 14)
            RoundedRectangle(cornerRadius: 8).fill(TasteTheme.subtleFill(scheme)).frame(height: 32)
        }
        .padding(14)
        .background(TasteTheme.card(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(TasteTheme.hairline(scheme), lineWidth: 1))
    }

    private var emptyReadyState: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("打开任意微信聊天即可生成回复")
                .font(.system(size: 14.5, weight: .semibold))
                .foregroundStyle(TasteTheme.ink(scheme))
            Text("副驾会自动读取当前聊天上下文并匹配车车 CRM 客户资料，你也可以点下方按钮手动抓取或直接粘贴剪贴板记录。")
                .font(.system(size: 13))
                .foregroundStyle(TasteTheme.muted(scheme))
                .lineSpacing(3)

            HStack(spacing: 8) {
                Button("读取当前聊天") {
                    Task { await viewModel.refreshContext(forceOCR: true, forceAI: true) }
                }
                .font(.system(size: 12.5, weight: .semibold))
                .buttonStyle(TactileButtonStyle(variant: .primary, scheme: scheme))

                Button("读剪贴板记录") {
                    viewModel.importFromClipboard()
                }
                .font(.system(size: 12.5, weight: .medium))
                .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(TasteTheme.card(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(TasteTheme.hairline(scheme), lineWidth: 1))
    }

    // MARK: - 底部要点输入与快捷微调

    private var bottomComposerDock: some View {
        VStack(spacing: 10) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(quickIntents, id: \.title) { chip in
                        Button(chip.title) {
                            viewModel.generateSuggestions(overrideInstruction: chip.prompt)
                        }
                        .font(.system(size: 12, weight: .medium))
                        .buttonStyle(TactileButtonStyle(variant: .secondary, scheme: scheme))
                    }
                }
            }

            HStack(spacing: 8) {
                TextField("输入中文要点（如：MOQ 500，交期 15 天）回车生成…", text: $viewModel.customInstruction)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13))
                    .foregroundStyle(TasteTheme.ink(scheme))
                    .padding(.horizontal, 11)
                    .padding(.vertical, 8)
                    .background(TasteTheme.card(scheme))
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(TasteTheme.hairline(scheme), lineWidth: 1))
                    .onSubmit {
                        viewModel.generateSuggestions()
                    }

                Button(action: { viewModel.generateSuggestions() }) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 12.5, weight: .bold))
                        .frame(width: 14, height: 18)
                }
                .buttonStyle(TactileButtonStyle(variant: .primary, scheme: scheme))
                .disabled(viewModel.isGeneratingAI)
                .help("按要点生成地道回复")
            }

            HStack(spacing: 12) {
                Menu {
                    ForEach(ReplyTone.allCases, id: \.self) { t in
                        Button(t.label) { viewModel.selectedTone = t }
                    }
                } label: {
                    HStack(spacing: 3) {
                        Text(viewModel.selectedTone.label)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 9))
                    }
                    .font(.system(size: 11.5))
                    .foregroundStyle(TasteTheme.muted(scheme))
                }
                .menuStyle(.borderlessButton)
                .fixedSize()

                Menu {
                    ForEach(ReplyLanguageOption.allCases, id: \.self) { lang in
                        Button(lang.label) { viewModel.selectedLanguage = lang }
                    }
                } label: {
                    HStack(spacing: 3) {
                        Text(viewModel.selectedLanguage == .auto ? "自动跟随语种" : viewModel.selectedLanguage.rawValue)
                        Image(systemName: "chevron.up.chevron.down").font(.system(size: 9))
                    }
                    .font(.system(size: 11.5))
                    .foregroundStyle(TasteTheme.muted(scheme))
                }
                .menuStyle(.borderlessButton)
                .fixedSize()

                Spacer(minLength: 4)

                Text("⌘1–3")
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(TasteTheme.muted(scheme).opacity(0.8))
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(TasteTheme.canvas(scheme))
    }

    private func toastPill(_ message: String) -> some View {
        HStack(spacing: 8) {
            Circle()
                .fill(TasteTheme.ok)
                .frame(width: 7, height: 7)
            Text(message)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(TasteTheme.ink(scheme))
                .lineLimit(2)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(TasteTheme.card(scheme))
        .clipShape(Capsule())
        .overlay(Capsule().stroke(TasteTheme.borderHover(scheme), lineWidth: 1))
        .shadow(color: Color.black.opacity(scheme == .dark ? 0.35 : 0.12), radius: 10, x: 0, y: 4)
    }
}

// MARK: - 单条 AI 候选回复卡片（静止无阴影，Hover 微抬 1.5pt；中文译文以左侧 2pt 细线排版，零盒中盒）

private struct SuggestionCardView: View {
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
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(item.label)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(TasteTheme.ink(scheme))

                if !item.strategy.isEmpty {
                    Text("· \(item.strategy)")
                        .font(.system(size: 12))
                        .foregroundStyle(TasteTheme.muted(scheme))
                        .lineLimit(1)
                }

                Spacer(minLength: 4)

                Text("⌘\(index + 1)")
                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                    .foregroundStyle(TasteTheme.muted(scheme))
            }

            if isEditing {
                TextEditor(text: $editingText)
                    .font(.system(size: 13.5))
                    .scrollContentBackground(.hidden)
                    .padding(8)
                    .frame(minHeight: 78, maxHeight: 160)
                    .background(TasteTheme.canvas(scheme))
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(TasteTheme.accent(scheme).opacity(0.5), lineWidth: 1))
            } else {
                Text(item.text)
                    .font(.system(size: 13.5))
                    .lineSpacing(4)
                    .foregroundStyle(TasteTheme.ink(scheme))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            if let zh = item.translationZh, !zh.isEmpty, !isEditing {
                HStack(alignment: .top, spacing: 8) {
                    Rectangle()
                        .fill(TasteTheme.hairline(scheme).opacity(2.0))
                        .frame(width: 2)
                    Text(zh)
                        .font(.system(size: 12.5))
                        .lineSpacing(3)
                        .foregroundStyle(TasteTheme.muted(scheme))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            HStack(spacing: 8) {
                Button(action: {
                    onApply(isEditing ? editingText : item.text)
                }) {
                    HStack(spacing: 5) {
                        Image(systemName: isApplied ? "checkmark" : "return.left")
                            .font(.system(size: 11, weight: .semibold))
                        Text(isApplied ? "已填入微信" : (autoEnter ? "填入并发送" : "填入微信"))
                            .font(.system(size: 12.5, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(TactileButtonStyle(variant: isPrimary ? .primary : .secondary, scheme: scheme))

                Button(isEditing ? "取消" : "微调", action: onToggleEdit)
                    .font(.system(size: 12, weight: .medium))
                    .buttonStyle(TactileButtonStyle(variant: .quiet, scheme: scheme))

                Button(action: { onCopy(isEditing ? editingText : item.text) }) {
                    Image(systemName: "doc.on.doc")
                        .font(.system(size: 12))
                }
                .buttonStyle(TactileButtonStyle(variant: .quiet, scheme: scheme))
                .help("复制回复正文")
            }
        }
        .padding(14)
        .background(TasteTheme.card(scheme))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(
                    isApplied
                        ? TasteTheme.ok.opacity(0.45)
                        : (hovered ? TasteTheme.borderHover(scheme) : TasteTheme.hairline(scheme)),
                    lineWidth: 1
                )
        )
        .offset(y: hovered ? -1.5 : 0)
        .shadow(
            color: hovered ? Color.black.opacity(scheme == .dark ? 0.28 : 0.06) : .clear,
            radius: hovered ? 8 : 0,
            x: 0,
            y: hovered ? 3 : 0
        )
        .animation(.easeOut(duration: 0.14), value: hovered)
        .onHover { hovered = $0 }
    }
}
