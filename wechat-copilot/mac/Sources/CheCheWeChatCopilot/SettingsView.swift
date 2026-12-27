import SwiftUI
import AppKit
import ServiceManagement
import CheCheWeChatCopilotCore

public struct SettingsView: View {
    @ObservedObject public var viewModel: CopilotViewModel
    @ObservedObject private var settings: SettingsStore
    @ObservedObject private var permissions: PermissionsManager
    private let aiClient = AISuggestionClient()

    @State private var testing = false
    @State private var testStatusMessage: String?
    @State private var testSucceeded = false
    @State private var showCrmToken = false
    @State private var showDirectKey = false
    @State private var launchAtLogin = SMAppService.mainApp.status == .enabled

    public init(viewModel: CopilotViewModel) {
        self.viewModel = viewModel
        self.settings = viewModel.settings
        self.permissions = viewModel.permissions
    }

    public var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                CheCheBrandMark(size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    Text("车车微信 AI 副驾 · 偏好设置")
                        .font(.system(size: 14, weight: .semibold))
                    Text("与车车外贸 CRM 共享客户档案、报价、订单与产品库上下文")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(.horizontal, 18)
            .padding(.top, 14)
            .padding(.bottom, 10)

            TabView {
                connectionTab
                    .tabItem { Label("连接与 CRM", systemImage: "network") }

                memoryAndBehaviorTab
                    .tabItem { Label("长期记忆与悬浮", systemImage: "brain.head.profile") }

                permissionsTab
                    .tabItem { Label("系统权限", systemImage: "lock.shield") }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 14)
        }
        .frame(width: 550, height: 530)
    }

    // MARK: - Tab 1: 连接与 CRM

    private var connectionTab: some View {
        Form {
            Section("连接方式") {
                Picker("模式", selection: $settings.mode) {
                    ForEach(ConnectionMode.allCases, id: \.self) { m in
                        Text(m.displayName).tag(m)
                    }
                }
                .pickerStyle(.radioGroup)
            }

            if settings.mode == .crm {
                Section("车车外贸 CRM 接入") {
                    HStack(spacing: 8) {
                        TextField("CRM 地址", text: $settings.crmBaseURL, prompt: Text("https://crm.caraicrm.com"))
                        Button("本地") { settings.crmBaseURL = "http://localhost:3000" }
                        Button("线上") { settings.crmBaseURL = "https://crm.caraicrm.com" }
                    }

                    HStack(spacing: 8) {
                        if showCrmToken {
                            TextField("访问令牌 (cc_pat_…)", text: $settings.crmToken)
                        } else {
                            SecureField("访问令牌 (cc_pat_…)", text: $settings.crmToken)
                        }
                        Button(showCrmToken ? "隐藏" : "显示") { showCrmToken.toggle() }
                        Button("粘贴") {
                            if let s = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                                settings.crmToken = s
                            }
                        }
                    }

                    HStack(spacing: 12) {
                        Button("去 CRM 生成令牌 ↗") { viewModel.openCrmTokenSettingsPage() }
                        if SettingsStore.readLocalCarcrmConfig() != nil {
                            Button("导入本机 carcrm 配置") {
                                if settings.importFromLocalCarcrm() { runConnectionTest() }
                            }
                        }
                    }

                    Text("令牌保存在 macOS 钥匙串中，已支持原生 ⌘V 粘贴。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            } else {
                Section("直连 OpenAI / DeepSeek 兼容接口") {
                    TextField("API Base URL", text: $settings.directBaseURL, prompt: Text("https://api.deepseek.com"))
                    TextField("模型名称", text: $settings.directModel, prompt: Text("deepseek-chat"))
                    HStack(spacing: 8) {
                        if showDirectKey {
                            TextField("API Key", text: $settings.directAPIKey)
                        } else {
                            SecureField("API Key", text: $settings.directAPIKey)
                        }
                        Button(showDirectKey ? "隐藏" : "显示") { showDirectKey.toggle() }
                        Button("粘贴") {
                            if let s = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
                                settings.directAPIKey = s
                            }
                        }
                    }
                    TextField("业务员称呼（可选）", text: $settings.salesPersonName, prompt: Text("例如：Kevin"))
                    TextField("公司与主营简介（可选）", text: $settings.companyProfile, prompt: Text("例如：汽车配件出口工厂"))
                }
            }

            Section {
                HStack {
                    Button(action: runConnectionTest) {
                        if testing { ProgressView().controlSize(.small) } else { Text("测试连接") }
                    }
                    .disabled(testing)

                    if let msg = testStatusMessage {
                        Label(msg, systemImage: testSucceeded ? "checkmark.circle.fill" : "xmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(testSucceeded ? .green : .red)
                            .lineLimit(2)
                    }
                    Spacer()
                }
            }
        }
        .formStyle(.grouped)
    }

    // MARK: - Tab 2: 长期记忆、悬浮窗与上屏

    private var memoryAndBehaviorTab: some View {
        Form {
            Section("长期上下文记忆（群聊 / 单聊跨屏持久化）") {
                HStack {
                    let count = viewModel.savedConversations.count
                    let totalMsgs = viewModel.savedConversations.reduce(0) { $0 + $1.messages.count }
                    Text("本机已长期沉淀 \(count) 个会话，共 \(totalMsgs) 条消息")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("打开目录") { viewModel.openMemoryFolderInFinder() }
                    Button("清空全部") { viewModel.clearAllMemories() }
                        .foregroundStyle(.red)
                }
                Toggle("收到新消息时自动同步归档到车车 CRM（适合纯工作微信号）", isOn: $settings.autoSyncMemoryToCRM)
                Text("默认仅保存在本机磁盘（每会话最多 500 条 + AI 滚动摘要），不把私人聊天上传到企业 CRM；需要入库时可在侧栏一键同步。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("悬浮窗贴边与启动") {
                Picker("贴靠位置", selection: $settings.dockSide) {
                    ForEach(DockSide.allCases, id: \.self) { side in
                        Text(side.label).tag(side)
                    }
                }
                HStack {
                    Text("悬浮窗宽度：\(Int(settings.panelWidth)) px")
                    Slider(value: $settings.panelWidth, in: 310...440, step: 4)
                }
                Toggle("切换到其他软件时完全隐藏（默认同层随微信自然退后）", isOn: $settings.autoHideWhenInactive)
                Toggle("开机自动启动", isOn: $launchAtLogin)
                    .onChange(of: launchAtLogin) { _, enabled in
                        do {
                            if enabled { try SMAppService.mainApp.register() }
                            else { try SMAppService.mainApp.unregister() }
                        } catch {
                            launchAtLogin = SMAppService.mainApp.status == .enabled
                        }
                    }
                HStack {
                    Button("一键并排对齐微信与副驾") { viewModel.arrangeWeChatSideBySide() }
                    Button("重新贴回微信右侧") { viewModel.snapBackToWeChat() }
                }
            }

            Section("AI 建议与一键上屏") {
                Toggle("切换聊天或收到新消息时自动生成回复", isOn: $settings.autoSuggest)
                HStack {
                    Text(String(format: "监测频率：每 %.1f 秒", settings.pollIntervalSec))
                    Slider(value: $settings.pollIntervalSec, in: 1.0...5.0, step: 0.5)
                }
                Picker("默认风格", selection: $settings.defaultTone) {
                    ForEach(ReplyTone.allCases, id: \.self) { t in Text(t.label).tag(t) }
                }
                Picker("默认语种", selection: $settings.replyLanguage) {
                    ForEach(ReplyLanguageOption.allCases, id: \.self) { lang in Text(lang.label).tag(lang) }
                }
                Toggle("粘贴到微信后自动恢复原剪贴板内容", isOn: $settings.restoreClipboard)
                Toggle("点击「填入微信」后自动按回车发送（谨慎开启）", isOn: $settings.autoEnterOnApply)
            }
        }
        .formStyle(.grouped)
    }

    // MARK: - Tab 3: 系统权限

    private var permissionsTab: some View {
        Form {
            Section("macOS 系统隐私权限") {
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("1. 屏幕录制与系统音频").font(.headline)
                        Text("单窗只读截屏 + 本地 Apple Vision OCR 识别聊天并沉淀长期记忆，不上传任何图片。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if permissions.screenRecordingGranted {
                        Label("已授权", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    } else {
                        Button("去授权") { permissions.requestScreenRecording() }
                    }
                }
                .padding(.vertical, 4)

                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("2. 辅助功能（Accessibility）").font(.headline)
                        Text("用于拖拽缩放微信时 60fps 跟随贴边，以及点击建议后一键聚焦微信输入框并粘贴。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if permissions.accessibilityGranted {
                        Label("已授权", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    } else {
                        Button("去授权") { permissions.requestAccessibility() }
                    }
                }
                .padding(.vertical, 4)
            }

            Section {
                HStack {
                    Button("重新检测权限") { permissions.refresh() }
                    Button("重启副驾生效") { permissions.relaunchApp() }
                    Spacer()
                    Text("勾选「屏幕录制」后点击重启即可生效")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
    }

    private func runConnectionTest() {
        testing = true
        testStatusMessage = nil
        let snapshot = SettingsSnapshot(from: settings)
        Task {
            do {
                let msg = try await aiClient.testConnection(settings: snapshot)
                await MainActor.run {
                    testing = false
                    testSucceeded = true
                    testStatusMessage = msg
                }
            } catch {
                await MainActor.run {
                    testing = false
                    testSucceeded = false
                    testStatusMessage = error.localizedDescription
                }
            }
        }
    }
}
