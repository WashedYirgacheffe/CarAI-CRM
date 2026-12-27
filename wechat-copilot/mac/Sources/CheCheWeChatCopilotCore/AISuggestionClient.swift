import Foundation

public enum CopilotClientError: LocalizedError, Sendable {
    case notConfigured(String)
    case invalidURL(String)
    case httpError(Int, String)
    case decodeError(String)

    public var errorDescription: String? {
        switch self {
        case .notConfigured(let msg): return msg
        case .invalidURL(let msg): return msg
        case .httpError(_, let msg): return msg
        case .decodeError(let msg): return msg
        }
    }
}

/// 双模式 AI 客户端：
/// 1) 车车外贸 CRM 模式（推荐）：调 /api/wechat/copilot/suggest，自动结合客户档案、报价、订单、产品库与 AI 记忆
/// 2) 直连大模型模式（独立兜底）：直接调 OpenAI / DeepSeek 兼容 /v1/chat/completions
public final class AISuggestionClient: Sendable {
    private let session: URLSession

    public init(timeout: TimeInterval = 35) {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = timeout
        cfg.timeoutIntervalForResource = timeout + 10
        cfg.waitsForConnectivity = false
        self.session = URLSession(configuration: cfg)
    }

    // MARK: - 主入口：获取 AI 建议回复

    public func suggest(
        settings: SettingsSnapshot,
        context: CapturedChatContext,
        conversationSummary: String? = nil,
        instruction: String? = nil,
        tone: ReplyTone? = nil,
        replyLanguage: ReplyLanguageOption? = nil
    ) async throws -> CopilotSuggestResponse {
        let useTone = tone ?? settings.defaultTone
        let useLang = replyLanguage ?? settings.replyLanguage

        switch settings.mode {
        case .crm:
            return try await suggestViaCRM(
                settings: settings,
                context: context,
                conversationSummary: conversationSummary,
                instruction: instruction,
                tone: useTone,
                replyLanguage: useLang
            )
        case .directAI:
            return try await suggestViaDirectAI(
                settings: settings,
                context: context,
                conversationSummary: conversationSummary,
                instruction: instruction,
                tone: useTone,
                replyLanguage: useLang
            )
        }
    }

    // MARK: - 测试连接

    public func testConnection(settings: SettingsSnapshot) async throws -> String {
        switch settings.mode {
        case .crm:
            guard !settings.crmBaseURL.isEmpty, !settings.crmToken.isEmpty else {
                throw CopilotClientError.notConfigured("请先填写 CRM 地址和访问令牌（cc_pat_...）")
            }
            guard let url = URL(string: "\(settings.crmBaseURL)/api/v1/me") else {
                throw CopilotClientError.invalidURL("CRM 地址格式不正确")
            }
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue("Bearer \(settings.crmToken)", forHTTPHeaderField: "Authorization")
            let (data, resp) = try await session.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if code == 200 {
                if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    let user = obj["user"] as? [String: Any]
                    let name = (user?["name"] as? String) ?? (obj["name"] as? String) ?? "已连接"
                    let tenant = (user?["tenantName"] as? String) ?? (obj["tenantName"] as? String) ?? ""
                    return tenant.isEmpty ? "已连接车车 CRM（\(name)）" : "已连接 \(tenant) · \(name)"
                }
                return "车车外贸 CRM 连接成功"
            }
            throw CopilotClientError.httpError(code, Self.extractErrorMessage(from: data, statusCode: code))

        case .directAI:
            guard !settings.directBaseURL.isEmpty, !settings.directAPIKey.isEmpty else {
                throw CopilotClientError.notConfigured("请先填写大模型接口地址和 API Key")
            }
            let endpoint = Self.chatCompletionsURL(base: settings.directBaseURL)
            guard let url = URL(string: endpoint) else {
                throw CopilotClientError.invalidURL("大模型接口地址格式不正确")
            }
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("Bearer \(settings.directAPIKey)", forHTTPHeaderField: "Authorization")
            let body: [String: Any] = [
                "model": settings.directModel,
                "max_tokens": 16,
                "messages": [["role": "user", "content": "ping"]],
            ]
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, resp) = try await session.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if (200...299).contains(code) {
                return "大模型直连测试成功（\(settings.directModel)）"
            }
            throw CopilotClientError.httpError(code, Self.extractErrorMessage(from: data, statusCode: code))
        }
    }

    // MARK: - 一键归档到 CRM 微信会话

    public func archiveToCRM(settings: SettingsSnapshot, context: CapturedChatContext) async throws -> ArchiveResponse {
        guard settings.mode == .crm else {
            throw CopilotClientError.notConfigured("仅在「连接车车外贸 CRM」模式下支持同步归档到 CRM")
        }
        guard !settings.crmBaseURL.isEmpty, !settings.crmToken.isEmpty else {
            throw CopilotClientError.notConfigured("请先在设置中填写 CRM 地址与访问令牌")
        }
        guard let url = URL(string: "\(settings.crmBaseURL)/api/wechat/copilot/archive") else {
            throw CopilotClientError.invalidURL("CRM 地址格式不正确")
        }

        struct ArchiveBody: Encodable {
            let peerName: String
            let isGroup: Bool
            let messages: [ChatMessage]
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(settings.crmToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(
            ArchiveBody(
                peerName: context.peerName.isEmpty ? "微信联系人" : context.peerName,
                isGroup: context.isGroup,
                messages: Array(context.messages.suffix(120))
            )
        )

        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(code) else {
            throw CopilotClientError.httpError(code, Self.extractErrorMessage(from: data, statusCode: code))
        }
        return try JSONDecoder().decode(ArchiveResponse.self, from: data)
    }

    // MARK: - 内部实现：CRM 模式

    private func suggestViaCRM(
        settings: SettingsSnapshot,
        context: CapturedChatContext,
        conversationSummary: String?,
        instruction: String?,
        tone: ReplyTone,
        replyLanguage: ReplyLanguageOption
    ) async throws -> CopilotSuggestResponse {
        guard !settings.crmBaseURL.isEmpty, !settings.crmToken.isEmpty else {
            throw CopilotClientError.notConfigured("请在设置中填写车车 CRM 地址和 cc_pat_ 访问令牌（或切换直连大模型模式）")
        }
        guard let url = URL(string: "\(settings.crmBaseURL)/api/wechat/copilot/suggest") else {
            throw CopilotClientError.invalidURL("CRM 地址格式不正确")
        }

        let payload = CopilotSuggestRequest(
            peerName: context.peerName.isEmpty ? nil : context.peerName,
            isGroup: context.isGroup,
            messages: Array(context.messages.suffix(40)),
            conversationSummary: conversationSummary?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            instruction: instruction?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            tone: tone,
            replyLanguage: replyLanguage.rawValue,
            includeCrmContext: true
        )

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(settings.crmToken)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(payload)

        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0

        // 兼容未部署新版 /api/wechat/copilot/suggest 的线上 CRM：
        // 若用户同时配置了备用直连大模型 Key，自动走「线上 /api/v1/query 查客户 + 备用模型生成」无缝衔接；
        // 否则给出清晰的部署/切换指引，绝不甩冰冷的 HTTP 404！
        if code == 404 {
            if !settings.directBaseURL.isEmpty && !settings.directAPIKey.isEmpty {
                let liveCrmBrief = await fetchLiveCrmV1Summary(settings: settings, peerName: context.peerName)
                return try await suggestViaDirectAI(
                    settings: settings,
                    context: context,
                    conversationSummary: conversationSummary,
                    instruction: instruction,
                    tone: tone,
                    replyLanguage: replyLanguage,
                    extraCrmContext: liveCrmBrief
                )
            }
            throw CopilotClientError.httpError(
                404,
                "当前连接的 CRM（\(settings.crmBaseURL)）尚未部署新版微信副驾接口（/api/wechat/copilot/suggest）。\n请将本仓库最新代码发布到线上（或本机运行 pnpm dev 切到「本地 3000」）；也可在设置中补充直连大模型 Key 立即体验。"
            )
        }

        guard (200...299).contains(code) else {
            throw CopilotClientError.httpError(code, Self.extractErrorMessage(from: data, statusCode: code))
        }

        do {
            return try JSONDecoder().decode(CopilotSuggestResponse.self, from: data)
        } catch {
            throw CopilotClientError.decodeError("解析 CRM 响应失败：\(error.localizedDescription)")
        }
    }

    /// 兜底兼容：利用线上已有的 /api/v1/query 查询当前微信对象对应的 CRM 客户/产品摘要
    private func fetchLiveCrmV1Summary(settings: SettingsSnapshot, peerName: String) async -> String? {
        guard !peerName.isEmpty, let url = URL(string: "\(settings.crmBaseURL)/api/v1/query") else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(settings.crmToken)", forHTTPHeaderField: "Authorization")
        let body: [String: Any] = ["query": "search", "params": ["q": peerName]]
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        guard let (data, resp) = try? await session.data(for: req),
              ((resp as? HTTPURLResponse)?.statusCode ?? 0) == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let d = json["data"]
        else { return nil }
        if let serialized = try? JSONSerialization.data(withJSONObject: d),
           let str = String(data: serialized, encoding: .utf8)
        {
            return String(str.prefix(1500))
        }
        return nil
    }

    // MARK: - 内部实现：直连 OpenAI 兼容模型

    private func suggestViaDirectAI(
        settings: SettingsSnapshot,
        context: CapturedChatContext,
        conversationSummary: String?,
        instruction: String?,
        tone: ReplyTone,
        replyLanguage: ReplyLanguageOption,
        extraCrmContext: String? = nil
    ) async throws -> CopilotSuggestResponse {
        guard !settings.directBaseURL.isEmpty, !settings.directAPIKey.isEmpty else {
            throw CopilotClientError.notConfigured("请在设置中填写大模型 API Base URL 与 API Key")
        }
        let endpoint = Self.chatCompletionsURL(base: settings.directBaseURL)
        guard let url = URL(string: endpoint) else {
            throw CopilotClientError.invalidURL("大模型接口地址格式不正确")
        }

        let transcript = context.messages.suffix(36).map { msg in
            let who = msg.sender == .me ? "我方" : (msg.senderName ?? "客户")
            return "\(who): \(msg.text)"
        }.joined(separator: "\n")

        let langRule = replyLanguage == .auto
            ? "自动跟随客户语言（客户说英文回英文，说中文回中文，说其他外语则用对应语种）"
            : "必须使用「\(replyLanguage.rawValue)」回复"

        let companyHint = [
            settings.salesPersonName.isEmpty ? nil : "业务员：\(settings.salesPersonName)",
            settings.companyProfile.isEmpty ? nil : "我方公司与主营介绍：\(settings.companyProfile)",
        ].compactMap { $0 }.joined(separator: "\n")

        let sysPrompt = """
        你是外贸业务员的微信聊天 AI 副驾。请结合当前微信对话上下文，生成 3 条自然、简洁、可直接粘贴到微信发送的回复建议。
        要求：
        1. 口语化商务微信风格，严禁带邮件抬头（Dear Sir）和落款，绝不暴露自己是 AI。
        2. 严禁编造具体价格、交期、运费和银行账号，不确定的数字用 [待填:xxx] 标注。
        3. \(langRule)。
        4. 如果正文为外文，必须提供准确简体中文 translationZh；中文正文则 translationZh 为 null。
        5. 只输出唯一一个合法 JSON 对象，不要包含任何其他文字或 markdown 代码块。
        \(companyHint)
        """

        let userPrompt = """
        当前聊天对象：\(context.peerName.isEmpty ? "微信客户" : context.peerName)\(context.isGroup ? "（群聊，请注意区分不同发言人）" : "")
        期望语气：\(tone.label)
        \(conversationSummary?.isEmpty == false ? "本会话早期长期记忆摘要：\(conversationSummary!)\n" : "")\(extraCrmContext?.isEmpty == false ? "CRM 实时匹配摘要（仅供参考）：\(extraCrmContext!)\n" : "")\(instruction?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false ? "业务员补充意图：\(instruction!)\n" : "")
        最近连续聊天记录：
        \(transcript.isEmpty ? "（暂无文字消息，请给出专业破冰开场）" : transcript)

        严格按以下 JSON 格式返回：
        {
          "intent": "询盘 | 询价议价 | 样品打样 | 交期催单 | 物流查询 | 付款确认 | 售后投诉 | 日常沟通",
          "stage": "破冰 | 需求澄清 | 报价谈判 | 促单成交 | 履约售后",
          "summaryZh": "一句简体中文概括对方诉求（40字内）",
          "memorySummary": "把早期记忆与本轮新对话合并浓缩为 1 段长期备忘（≤160字，保留人名/型号/报价/交期/未决事项）",
          "customerLang": "zh | en | es | other",
          "riskAlert": null,
          "suggestions": [
            {"label": "专业推进", "tag": "推荐", "text": "...", "translationZh": null, "strategy": "..."},
            {"label": "友好亲切", "tag": "自然", "text": "...", "translationZh": null, "strategy": "..."},
            {"label": "简短高效", "tag": "快回", "text": "...", "translationZh": null, "strategy": "..."}
          ]
        }
        """

        let reqBody: [String: Any] = [
            "model": settings.directModel.isEmpty ? "deepseek-chat" : settings.directModel,
            "temperature": 0.4,
            "max_tokens": 1600,
            "messages": [
                ["role": "system", "content": sysPrompt],
                ["role": "user", "content": userPrompt],
            ],
        ]

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(settings.directAPIKey)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: reqBody)

        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(code) else {
            throw CopilotClientError.httpError(code, Self.extractErrorMessage(from: data, statusCode: code))
        }

        return try Self.parseDirectOpenAIResponse(data)
    }

    // MARK: - 解析辅助（可单元测试）

    public static func parseDirectOpenAIResponse(_ data: Data) throws -> CopilotSuggestResponse {
        struct ChatResp: Decodable {
            struct Choice: Decodable {
                struct Msg: Decodable { let content: String? }
                let message: Msg?
            }
            let choices: [Choice]?
        }
        struct RawModelJSON: Decodable {
            struct RawItem: Decodable {
                let label: String?
                let tag: String?
                let text: String?
                let translationZh: String?
                let strategy: String?
            }
            let intent: String?
            let stage: String?
            let summaryZh: String?
            let memorySummary: String?
            let customerLang: String?
            let riskAlert: String?
            let suggestions: [RawItem]?
        }

        let outer = try JSONDecoder().decode(ChatResp.self, from: data)
        guard let rawContent = outer.choices?.first?.message?.content,
              let jsonSlice = extractJSONObject(from: rawContent),
              let jsonData = jsonSlice.data(using: .utf8)
        else {
            throw CopilotClientError.decodeError("大模型未返回有效 JSON 内容")
        }

        let inner = try JSONDecoder().decode(RawModelJSON.self, from: jsonData)
        let defaults = [("专业推进", "推荐"), ("友好亲切", "自然"), ("简短高效", "快回")]
        let items: [CopilotSuggestion] = (inner.suggestions ?? []).enumerated().compactMap { idx, item in
            let text = (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            let def = idx < defaults.count ? defaults[idx] : ("建议 \(idx + 1)", "备选")
            let trans = (item.translationZh ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return CopilotSuggestion(
                id: "direct_\(idx + 1)",
                label: (item.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? def.0,
                tag: (item.tag ?? "").trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? def.1,
                text: text,
                translationZh: (trans.isEmpty || trans == text) ? nil : trans,
                strategy: (item.strategy ?? "").trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "自然推进当前外贸沟通"
            )
        }

        guard !items.isEmpty else {
            throw CopilotClientError.decodeError("大模型未返回有效回复候选")
        }

        return CopilotSuggestResponse(
            ok: true,
            customer: CopilotCustomerCard(matched: false),
            analysis: CopilotAnalysis(
                intent: inner.intent ?? "日常沟通",
                stage: inner.stage ?? "需求澄清",
                summaryZh: inner.summaryZh ?? "已分析当前聊天上下文",
                customerLang: inner.customerLang ?? "auto",
                riskAlert: inner.riskAlert?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
                dataUsed: ["直连大模型"]
            ),
            memorySummary: inner.memorySummary?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            suggestions: Array(items.prefix(3)),
            generatedAt: ISO8601DateFormatter().string(from: Date())
        )
    }

    public static func extractJSONObject(from text: String) -> String? {
        guard let start = text.firstIndex(of: "{"),
              let end = text.lastIndex(of: "}"),
              start < end
        else { return nil }
        return String(text[start...end])
    }

    public static func chatCompletionsURL(base: String) -> String {
        let trimmed = base.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if trimmed.hasSuffix("/chat/completions") { return trimmed }
        if trimmed.hasSuffix("/v1") { return "\(trimmed)/chat/completions" }
        return "\(trimmed)/v1/chat/completions"
    }

    private static func extractErrorMessage(from data: Data, statusCode: Int) -> String {
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let err = obj["error"] as? String, !err.isEmpty { return err }
            if let errObj = obj["error"] as? [String: Any], let msg = errObj["message"] as? String, !msg.isEmpty { return msg }
            if let msg = obj["message"] as? String, !msg.isEmpty { return msg }
        }
        if statusCode == 401 { return "认证失败 (401)：请检查令牌或 API Key 是否正确" }
        if statusCode == 403 { return "权限不足 (403)：请检查账号是否具备 AI 助手权限" }
        if statusCode == 429 { return "请求频率过高 (429)：请稍后再试" }
        return "请求失败 (HTTP \(statusCode))"
    }
}

/// 不可变配置快照（安全跨并发任务传递）
public struct SettingsSnapshot: Sendable {
    public let mode: ConnectionMode
    public let crmBaseURL: String
    public let crmToken: String
    public let directBaseURL: String
    public let directModel: String
    public let directAPIKey: String
    public let defaultTone: ReplyTone
    public let replyLanguage: ReplyLanguageOption
    public let salesPersonName: String
    public let companyProfile: String

    public init(from store: SettingsStore) {
        self.mode = store.mode
        self.crmBaseURL = store.normalizedCrmBaseURL
        self.crmToken = store.crmToken.trimmingCharacters(in: .whitespacesAndNewlines)
        self.directBaseURL = store.normalizedDirectBaseURL
        self.directModel = store.directModel.trimmingCharacters(in: .whitespacesAndNewlines)
        self.directAPIKey = store.directAPIKey.trimmingCharacters(in: .whitespacesAndNewlines)
        self.defaultTone = store.defaultTone
        self.replyLanguage = store.replyLanguage
        self.salesPersonName = store.salesPersonName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.companyProfile = store.companyProfile.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
