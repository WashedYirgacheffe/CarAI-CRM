import Foundation
import CoreGraphics

// MARK: - 聊天上下文模型

public enum ChatSender: String, Codable, Hashable, Sendable {
    case customer
    case me
    case system
}

public struct ChatMessage: Identifiable, Codable, Hashable, Sendable {
    public let id: String
    public let sender: ChatSender
    public let senderName: String?
    public let text: String
    /// 该气泡在当前微信视口中是否紧贴顶边或底边（可能被截断半截，拼接引擎优先保留完整版）
    public let isEdgeClipped: Bool

    public init(
        id: String = UUID().uuidString,
        sender: ChatSender,
        senderName: String? = nil,
        text: String,
        isEdgeClipped: Bool = false
    ) {
        self.id = id
        self.sender = sender
        self.senderName = senderName
        self.text = text
        self.isEdgeClipped = isEdgeClipped
    }

    enum CodingKeys: String, CodingKey {
        case sender, senderName, text
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.sender = try c.decode(ChatSender.self, forKey: .sender)
        self.senderName = try c.decodeIfPresent(String.self, forKey: .senderName)
        self.text = try c.decode(String.self, forKey: .text)
        self.isEdgeClipped = false
        self.id = UUID().uuidString
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(sender, forKey: .sender)
        try c.encodeIfPresent(senderName, forKey: .senderName)
        try c.encode(text, forKey: .text)
    }
}

public struct CapturedChatContext: Equatable, Sendable {
    public let peerName: String
    public let isGroup: Bool
    public let messages: [ChatMessage]
    public let digest: String
    public let capturedAt: Date
    public let source: CaptureSource
    /// 识别到的微信聊天区水平比例区间（用于精确点击输入框）
    public let chatPaneMinXFraction: CGFloat
    public let composerMinYFraction: CGFloat

    public enum CaptureSource: String, Sendable {
        case screenOCR = "实时识屏"
        case clipboard = "剪贴板导入"
    }

    public init(
        peerName: String,
        isGroup: Bool,
        messages: [ChatMessage],
        digest: String,
        capturedAt: Date = Date(),
        source: CaptureSource = .screenOCR,
        chatPaneMinXFraction: CGFloat = 0.34,
        composerMinYFraction: CGFloat = 0.78
    ) {
        self.peerName = peerName
        self.isGroup = isGroup
        self.messages = messages
        self.digest = digest
        self.capturedAt = capturedAt
        self.source = source
        self.chatPaneMinXFraction = chatPaneMinXFraction
        self.composerMinYFraction = composerMinYFraction
    }
}

// MARK: - AI 回复建议响应模型

public struct CopilotCustomerCard: Codable, Equatable, Sendable {
    public let matched: Bool
    public let id: String?
    public let name: String?
    public let country: String?
    public let grade: String?
    public let status: String?
    public let summary: String?
    public let crmPath: String?

    public init(
        matched: Bool = false,
        id: String? = nil,
        name: String? = nil,
        country: String? = nil,
        grade: String? = nil,
        status: String? = nil,
        summary: String? = nil,
        crmPath: String? = nil
    ) {
        self.matched = matched
        self.id = id
        self.name = name
        self.country = country
        self.grade = grade
        self.status = status
        self.summary = summary
        self.crmPath = crmPath
    }
}

public struct CopilotAnalysis: Codable, Equatable, Sendable {
    public let intent: String
    public let stage: String
    public let summaryZh: String
    public let customerLang: String
    public let riskAlert: String?
    public let dataUsed: [String]

    public init(
        intent: String = "日常沟通",
        stage: String = "需求澄清",
        summaryZh: String = "",
        customerLang: String = "auto",
        riskAlert: String? = nil,
        dataUsed: [String] = []
    ) {
        self.intent = intent
        self.stage = stage
        self.summaryZh = summaryZh
        self.customerLang = customerLang
        self.riskAlert = riskAlert
        self.dataUsed = dataUsed
    }
}

public struct CopilotSuggestion: Identifiable, Codable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let tag: String
    public let text: String
    public let translationZh: String?
    public let strategy: String

    public init(
        id: String,
        label: String,
        tag: String,
        text: String,
        translationZh: String? = nil,
        strategy: String = ""
    ) {
        self.id = id
        self.label = label
        self.tag = tag
        self.text = text
        self.translationZh = translationZh
        self.strategy = strategy
    }
}

public struct CopilotSuggestResponse: Codable, Equatable, Sendable {
    public let ok: Bool
    public let customer: CopilotCustomerCard
    public let analysis: CopilotAnalysis
    public let memorySummary: String?
    public let suggestions: [CopilotSuggestion]
    public let generatedAt: String?

    public init(
        ok: Bool = true,
        customer: CopilotCustomerCard = CopilotCustomerCard(),
        analysis: CopilotAnalysis = CopilotAnalysis(),
        memorySummary: String? = nil,
        suggestions: [CopilotSuggestion] = [],
        generatedAt: String? = nil
    ) {
        self.ok = ok
        self.customer = customer
        self.analysis = analysis
        self.memorySummary = memorySummary
        self.suggestions = suggestions
        self.generatedAt = generatedAt
    }
}

public struct CopilotSuggestRequest: Codable, Sendable {
    public let peerName: String?
    public let wechatNo: String?
    public let isGroup: Bool?
    public let messages: [ChatMessage]
    public let conversationSummary: String?
    public let instruction: String?
    public let tone: String
    public let replyLanguage: String
    public let includeCrmContext: Bool

    public init(
        peerName: String?,
        wechatNo: String? = nil,
        isGroup: Bool? = nil,
        messages: [ChatMessage],
        conversationSummary: String? = nil,
        instruction: String? = nil,
        tone: ReplyTone = .balanced,
        replyLanguage: String = "auto",
        includeCrmContext: Bool = true
    ) {
        self.peerName = peerName
        self.wechatNo = wechatNo
        self.isGroup = isGroup
        self.messages = messages
        self.conversationSummary = conversationSummary
        self.instruction = instruction
        self.tone = tone.rawValue
        self.replyLanguage = replyLanguage
        self.includeCrmContext = includeCrmContext
    }
}

public struct ArchiveResponse: Codable, Sendable {
    public let ok: Bool
    public let archivedCount: Int?
    public let inserted: Int?
    public let error: String?
}

// MARK: - 配置枚举

public enum ConnectionMode: String, CaseIterable, Codable, Sendable {
    case crm = "crm"
    case directAI = "directAI"

    public var displayName: String {
        switch self {
        case .crm: return "连接车车外贸 CRM（推荐）"
        case .directAI: return "直连大模型接口（独立模式）"
        }
    }
}

public enum ReplyTone: String, CaseIterable, Codable, Sendable {
    case balanced = "balanced"
    case professional = "professional"
    case friendly = "friendly"
    case concise = "concise"

    public var label: String {
        switch self {
        case .balanced: return "智能三风格"
        case .professional: return "专业商务"
        case .friendly: return "亲切自然"
        case .concise: return "简短快回"
        }
    }
}

public enum ReplyLanguageOption: String, CaseIterable, Codable, Sendable {
    case auto = "auto"
    case english = "English"
    case chinese = "简体中文"
    case spanish = "Español"
    case russian = "Русский"
    case arabic = "العربية"
    case french = "Français"
    case german = "Deutsch"

    public var label: String {
        switch self {
        case .auto: return "自动跟随客户语言"
        case .english: return "英文 English"
        case .chinese: return "简体中文"
        case .spanish: return "西语 Español"
        case .russian: return "俄语 Русский"
        case .arabic: return "阿语 العربية"
        case .french: return "法语 Français"
        case .german: return "德语 Deutsch"
        }
    }
}

public enum DockSide: String, CaseIterable, Codable, Sendable {
    case right = "right"
    case left = "left"

    public var label: String {
        switch self {
        case .right: return "贴微信右侧（推荐）"
        case .left: return "贴微信左侧"
        }
    }
}

// MARK: - 微信窗口几何模型

public struct WeChatWindowSnapshot: Equatable, Sendable {
    public let windowID: CGWindowID
    public let pid: pid_t
    /// Quartz 全局坐标系（左上角原点，供 ScreenCaptureKit / CGEvent 使用）
    public let quartzFrame: CGRect
    /// AppKit 屏幕坐标系（左下角原点，供 NSPanel 贴边定位使用）
    public let appKitFrame: CGRect
    public let title: String
    public let isWeChatFrontmost: Bool
    public let isMinimizedOrHidden: Bool

    public init(
        windowID: CGWindowID,
        pid: pid_t,
        quartzFrame: CGRect,
        appKitFrame: CGRect,
        title: String,
        isWeChatFrontmost: Bool,
        isMinimizedOrHidden: Bool = false
    ) {
        self.windowID = windowID
        self.pid = pid
        self.quartzFrame = quartzFrame
        self.appKitFrame = appKitFrame
        self.title = title
        self.isWeChatFrontmost = isWeChatFrontmost
        self.isMinimizedOrHidden = isMinimizedOrHidden
    }
}
