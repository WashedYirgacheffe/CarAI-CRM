import Foundation
import CoreGraphics
import CryptoKit

// MARK: - 视觉识别原始结构

public struct RGBSample: Equatable, Sendable {
    public let r: Double // 0...255
    public let g: Double // 0...255
    public let b: Double // 0...255

    public init(r: Double, g: Double, b: Double) {
        self.r = r
        self.g = g
        self.b = b
    }
}

/// 相对于聊天消息区域的 OCR 文本块（归一化坐标系：左上角为 (0, 0)，右下角为 (1, 1)）
public struct OCRObservation: Equatable, Sendable {
    public let text: String
    /// 左上角原点归一化矩形 (x, y, width, height ∈ [0, 1])
    public let topLeftRect: CGRect
    public let confidence: Float
    /// 文本块附近采样到的气泡背景主色（可选）
    public let bubbleRGB: RGBSample?

    public init(text: String, topLeftRect: CGRect, confidence: Float = 1.0, bubbleRGB: RGBSample? = nil) {
        self.text = text
        self.topLeftRect = topLeftRect
        self.confidence = confidence
        self.bubbleRGB = bubbleRGB
    }
}

/// 微信窗口内各区域比例（相对于整张窗口截图，左上角原点，0...1）
public struct DetectedWeChatLayout: Equatable, Sendable {
    public let isStandaloneChatWindow: Bool
    /// 右侧聊天区起始 X 比例（主窗口约 0.30~0.42，独立弹出聊天窗为 0.0）
    public let chatPaneMinX: CGFloat
    /// 顶部聊天标题栏高度比例（通常约 0.06~0.11）
    public let headerMaxY: CGFloat
    /// 底部输入框分割线 Y 比例（通常约 0.68~0.84）
    public let composerMinY: CGFloat

    public init(
        isStandaloneChatWindow: Bool,
        chatPaneMinX: CGFloat,
        headerMaxY: CGFloat,
        composerMinY: CGFloat
    ) {
        self.isStandaloneChatWindow = isStandaloneChatWindow
        self.chatPaneMinX = chatPaneMinX
        self.headerMaxY = headerMaxY
        self.composerMinY = composerMinY
    }

    /// 宽幅顶部标题栏探测区（覆盖微信 4.x 任意会话栏宽度，永不因分栏线误差漏读联系人名）
    public var wideHeaderScanRectNormalized: CGRect {
        let minX: CGFloat = isStandaloneChatWindow ? 0.03 : 0.14
        return CGRect(
            x: minX,
            y: 0.004,
            width: max(0.45, 0.86 - minX),
            height: max(0.072, headerMaxY + 0.012)
        )
    }

    /// 聊天标题栏区域（左上角归一化）
    public var headerRectNormalized: CGRect {
        CGRect(
            x: chatPaneMinX + 0.006,
            y: 0.006,
            width: max(0.30, 1.0 - chatPaneMinX - 0.14),
            height: max(0.068, headerMaxY)
        )
    }

    /// 聊天消息历史区域（左上角归一化，避开左侧头像栏、滚动条和输入工具栏）
    public var messagesRectNormalized: CGRect {
        let paneWidth = max(0.35, 1.0 - chatPaneMinX)
        return CGRect(
            x: chatPaneMinX + paneWidth * 0.015,
            y: headerMaxY + 0.008,
            width: paneWidth * 0.965,
            height: max(0.20, composerMinY - headerMaxY - 0.016)
        )
    }

    /// 微信底部输入文本框的安全点击点（归一化；优先使用按像素高度锚定的 computeWeChatComposerClickPoint）
    public var composerClickPointNormalized: CGPoint {
        let paneCenterX = chatPaneMinX + (1.0 - chatPaneMinX) * 0.45
        let clickY = min(0.94, max(0.84, composerMinY + (1.0 - composerMinY) * 0.56))
        return CGPoint(x: paneCenterX, y: clickY)
    }
}

// MARK: - 聊天解析与布局计算核心

public enum ChatParser {

    /// 判断采样的背景像素是否属于微信“我方发出”的绿色气泡（同时兼容浅色与深色模式）
    public static func isWeChatGreenBubble(_ rgb: RGBSample?) -> Bool {
        guard let c = rgb else { return false }
        let greenDeltaR = c.g - c.r
        let greenDeltaB = c.g - c.b
        // 浅色模式典型值：#95EC69 (149, 236, 105) / #A9EA7A (169, 234, 122)
        // 深色模式典型值：#3EB575 (62, 181, 117) / #2B9E5A (43, 158, 90) / #28B561 (40, 181, 97)
        if greenDeltaR >= 22 && greenDeltaB >= 18 && c.g >= 95 {
            return true
        }
        // 偏浅或半透明绿气泡兜底
        if greenDeltaR >= 16 && greenDeltaB >= 14 && c.g >= 140 && c.r < 205 {
            return true
        }
        return false
    }

    /// 清洗微信顶部聊天标题（去除群人数后缀、杂讯图标字符，过滤无意义的「微信 / WeChat」窗口名）
    public static func cleanPeerTitle(_ raw: String) -> (title: String, isGroup: Bool) {
        let lines = raw
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard let first = lines.first else { return ("", false) }

        let cleaned = first.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        if cleaned == "微信" || cleaned.caseInsensitiveCompare("WeChat") == .orderedSame || cleaned.caseInsensitiveCompare("Weixin") == .orderedSame {
            return ("", false)
        }
        if let range = cleaned.range(of: #"\s*[（(]\d+[）)]$"#, options: .regularExpression) {
            let base = String(cleaned[..<range.lowerBound]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !base.isEmpty {
                return (base, true)
            }
        }
        return (cleaned, false)
    }

    /// 从宽幅顶部标题栏 OCR 结果中精准提取当前聊天对象名，并反推聊天区左边界（彻底杜绝切换对话漏读或串号）
    public static func extractHeaderPeer(
        observations: [OCRObservation],
        scanRect: CGRect,
        isStandalone: Bool
    ) -> (title: String, isGroup: Bool, inferredChatPaneMinX: CGFloat?) {
        let ignoredHeaderNoise: Set<String> = ["搜索", "search", "微信", "wechat", "weixin", "+", "＋", "…", "..."]

        // 将 scanRect 局部归一化坐标换算回整张微信窗口的归一化坐标
        let candidates: [(text: String, globalMinX: CGFloat, globalMidY: CGFloat, globalRect: CGRect)] = observations.compactMap { obs in
            let t = obs.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return nil }
            let low = t.lowercased()
            if ignoredHeaderNoise.contains(low) { return nil }
            if t.count == 1 && !t.containsChinese && t.rangeOfCharacter(from: .alphanumerics) == nil { return nil }

            let gx = scanRect.origin.x + obs.topLeftRect.origin.x * scanRect.width
            let gy = scanRect.origin.y + obs.topLeftRect.midY * scanRect.height
            let gw = obs.topLeftRect.width * scanRect.width
            let gh = obs.topLeftRect.height * scanRect.height

            // 主窗口中：左侧会话搜索栏一般位于 x < 0.185，右侧聊天标题位于 x ∈ [0.185, 0.78]
            if !isStandalone && gx < 0.185 { return nil }
            if gx > 0.78 { return nil }

            return (t, gx, gy, CGRect(x: gx, y: scanRect.origin.y + obs.topLeftRect.origin.y * scanRect.height, width: gw, height: gh))
        }

        guard !candidates.isEmpty else {
            return ("", false, nil)
        }

        // 取最靠近左侧且居于标题中线的主标题，并合并同一水平行紧邻的碎片（例如 "Alex" + "(12)"）
        let sorted = candidates.sorted { a, b in
            if abs(a.globalMidY - b.globalMidY) < 0.022 {
                return a.globalMinX < b.globalMinX
            }
            return a.globalMidY < b.globalMidY
        }

        let primary = sorted[0]
        var lineParts = [primary]
        for item in sorted.dropFirst() {
            let sameRow = abs(item.globalMidY - primary.globalMidY) < 0.022
            let lastMaxX = lineParts.last!.globalRect.maxX
            let closeRight = item.globalMinX >= lastMaxX - 0.01 && (item.globalMinX - lastMaxX) < 0.06
            if sameRow && closeRight {
                lineParts.append(item)
            }
        }

        let joined = lineParts.map(\.text).joined(separator: " ")
        let cleaned = cleanPeerTitle(joined)
        guard !cleaned.title.isEmpty else {
            return ("", false, nil)
        }

        let inferredMinX: CGFloat? = isStandalone ? 0.0 : max(0.17, min(0.42, primary.globalMinX - 0.018))
        return (cleaned.title, cleaned.isGroup, inferredMinX)
    }
    /// 识别并过滤微信时间分隔条与系统提示条
    public static func isTimestampOrSystemNotice(_ rawText: String, centeredX: Bool = false) -> Bool {
        let s = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return true }

        // 纯时间 / 日期时间分隔
        let timePatterns = [
            #"^(?:今天|昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天]|Yesterday|Today|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)?\s*(?:上午|下午|凌晨|早上|中午|晚上|AM|PM)?\s*\d{1,2}:\d{2}(?:\s*(?:AM|PM))?$"#,
            #"^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?(?:\s+(?:上午|下午|凌晨|早上|中午|晚上)?\s*\d{1,2}:\d{2})?$"#,
            #"^\d{1,2}月\d{1,2}日(?:\s+(?:上午|下午|凌晨|早上|中午|晚上)?\s*\d{1,2}:\d{2})?$"#,
            #"^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}(?:,\s*\d{4})?(?:\s+\d{1,2}:\d{2})?$"#,
        ]
        for p in timePatterns {
            if s.range(of: p, options: [.regularExpression, .caseInsensitive]) != nil {
                return true
            }
        }

        // 系统提示文案
        let systemSubstrings = [
            "撤回了一条消息",
            "以上是打招呼的内容",
            "以下是新消息",
            "你已添加了",
            "现在可以开始聊天了",
            "开启了朋友验证",
            "已将消息设为免打扰",
            "recalled a message",
            "You have added",
            "Following are new messages",
            "点击查看更多消息",
            "查看更多消息",
        ]
        for sub in systemSubstrings {
            if s.localizedCaseInsensitiveContains(sub) {
                return true
            }
        }

        // 居中极短标点或单字符图标噪声
        if centeredX && s.count <= 2 && s.rangeOfCharacter(from: .alphanumerics) == nil && !s.containsChinese {
            return true
        }
        return false
    }

    /// 根据聊天区 OCR 文本块（含位置与背景色），归属双方角色、合并同行与多行气泡，产出结构化对话列表
    public static func buildConversation(
        observations: [OCRObservation],
        peerName: String,
        isGroup: Bool
    ) -> [ChatMessage] {
        // 1. 过滤噪声、时间条与系统通知
        let valid = observations.filter { obs in
            let text = obs.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, obs.confidence >= 0.25 else { return false }
            let rect = obs.topLeftRect
            let midX = rect.midX
            let centered = abs(midX - 0.5) < 0.14 && rect.width < 0.42
            if isTimestampOrSystemNotice(text, centeredX: centered) {
                return false
            }
            // 忽略贴近左右头像边缘的极窄单字图标/红点噪声
            if rect.width < 0.025 && text.count <= 1 && !text.containsChinese && text.rangeOfCharacter(from: .alphanumerics) == nil {
                return false
            }
            return true
        }

        guard !valid.isEmpty else { return [] }

        // 2. 按视觉行聚合（同一水平行可能被 Vision 拆成左右两段，例如中英混排或带数字）
        let sortedByY = valid.sorted { a, b in
            if abs(a.topLeftRect.midY - b.topLeftRect.midY) < 0.012 {
                return a.topLeftRect.minX < b.topLeftRect.minX
            }
            return a.topLeftRect.midY < b.topLeftRect.midY
        }

        struct VisualLine {
            var text: String
            var rect: CGRect
            var greenVotes: Int
            var totalVotes: Int
            var sender: ChatSender
        }

        var lines: [VisualLine] = []
        for obs in sortedByY {
            let text = obs.text.trimmingCharacters(in: .whitespacesAndNewlines)
            let isGreen = isWeChatGreenBubble(obs.bubbleRGB)
            let obsRect = obs.topLeftRect

            if var last = lines.last {
                let avgH = max(0.015, (last.rect.height + obsRect.height) * 0.5)
                let sameRow = abs(obsRect.midY - last.rect.midY) < avgH * 0.65
                let closeX = obsRect.minX >= last.rect.maxX - 0.02 && (obsRect.minX - last.rect.maxX) < 0.14
                if sameRow && closeX {
                    let sep = needsSpaceBetween(last.text, text) ? " " : ""
                    last.text += sep + text
                    last.rect = last.rect.union(obsRect)
                    last.greenVotes += isGreen ? 1 : 0
                    last.totalVotes += 1
                    lines[lines.count - 1] = last
                    continue
                }
            }

            lines.append(
                VisualLine(
                    text: text,
                    rect: obsRect,
                    greenVotes: isGreen ? 1 : 0,
                    totalVotes: 1,
                    sender: .customer
                )
            )
        }

        // 3. 判定每一行的发送方（绿气泡 > 空间左右对齐）
        for i in lines.indices {
            let line = lines[i]
            let rect = line.rect
            let hasGreen = line.greenVotes > 0

            // 微信聊天布局：
            // - 客户消息气泡左边缘靠近 x ∈ [0.06, 0.24]，右边缘一般 < 0.84
            // - 我方消息气泡右边缘靠近 x ∈ [0.76, 0.94]；短句时左边缘 > 0.35，长句时绿气泡命中！
            let clearlyRight = rect.maxX >= 0.74 && rect.minX >= 0.26
            let clearlyLeft = rect.minX <= 0.24 && rect.maxX <= 0.76

            if hasGreen {
                lines[i].sender = .me
            } else if clearlyRight {
                lines[i].sender = .me
            } else if clearlyLeft {
                lines[i].sender = .customer
            } else {
                // 宽气泡（跨度大且未采样到绿色）：看右边界与左边界谁更贴头像侧
                let distToLeftAnchor = abs(rect.minX - 0.11)
                let distToRightAnchor = abs(0.89 - rect.maxX)
                lines[i].sender = distToRightAnchor + 0.03 < distToLeftAnchor ? .me : .customer
            }
        }

        // 4. 合并同一气泡内的相邻多行文本
        struct MergedBubble {
            var sender: ChatSender
            var lines: [String]
            var rect: CGRect
            var lastLineHeight: CGFloat
            var senderName: String?
        }

        var bubbles: [MergedBubble] = []
        for line in lines {
            // 群聊里对方气泡上方往往有一行小号灰色发言人昵称（贴左、字高更小、极短）
            if var prev = bubbles.last {
                let verticalGap = line.rect.minY - prev.rect.maxY
                let lineH = max(0.016, min(prev.lastLineHeight, line.rect.height))
                let sameSender = prev.sender == line.sender

                // 群聊小字昵称与下方客户气泡的精准识别（含微信 4.2 灰底小号昵称行）
                let looksLikeGroupSpeakerLabel: Bool = {
                    guard isGroup, prev.sender == .customer, line.sender == .customer else { return false }
                    guard prev.lines.count == 1, prev.senderName == nil else { return false }
                    let label = prev.lines[0].trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !label.isEmpty, label.count <= 26 else { return false }
                    let hasSentenceEnd = label.contains("。") || label.contains("？") || label.contains("！") || label.contains("?") || label.contains("!")
                    guard !hasSentenceEnd else { return false }
                    let heightMatches = prev.lastLineHeight <= line.rect.height * 0.96
                    let gapMatches = verticalGap >= -0.004 && verticalGap < max(lineH * 1.9, 0.042)
                    let leftAligned = abs(prev.rect.minX - line.rect.minX) < 0.14
                    return heightMatches && gapMatches && leftAligned
                }()

                if looksLikeGroupSpeakerLabel {
                    bubbles[bubbles.count - 1].senderName = prev.lines[0]
                    bubbles[bubbles.count - 1].lines = [line.text]
                    bubbles[bubbles.count - 1].rect = line.rect
                    bubbles[bubbles.count - 1].lastLineHeight = line.rect.height
                    continue
                }

                let alignedHorizontally: Bool = {
                    if prev.sender == .me {
                        return abs(prev.rect.maxX - line.rect.maxX) < 0.22 || line.rect.minX >= prev.rect.minX - 0.08
                    } else {
                        return abs(prev.rect.minX - line.rect.minX) < 0.12
                    }
                }()

                if sameSender && verticalGap >= -lineH * 0.3 && verticalGap <= max(lineH * 1.45, 0.032) && alignedHorizontally {
                    prev.lines.append(line.text)
                    prev.rect = prev.rect.union(line.rect)
                    prev.lastLineHeight = line.rect.height
                    bubbles[bubbles.count - 1] = prev
                    continue
                }
            }

            bubbles.append(
                MergedBubble(
                    sender: line.sender,
                    lines: [line.text],
                    rect: line.rect,
                    lastLineHeight: line.rect.height,
                    senderName: nil
                )
            )
        }

        return bubbles.compactMap { b in
            let joined = b.lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !joined.isEmpty else { return nil }
            let clipped = b.rect.minY < 0.025 || b.rect.maxY > 0.975
            return ChatMessage(
                sender: b.sender,
                senderName: b.sender == .customer ? (b.senderName ?? (isGroup ? nil : (peerName.isEmpty ? nil : peerName))) : nil,
                text: joined,
                isEdgeClipped: clipped
            )
        }
    }

    /// 计算会话上下文的稳定指纹（仅当联系人或最近消息内容实质变化时才刷新 AI）
    public static func conversationDigest(peerName: String, messages: [ChatMessage]) -> String {
        let tail = messages.suffix(12)
            .map { "\($0.sender.rawValue):\($0.text.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression))" }
            .joined(separator: "\n")
        let material = "\(peerName.trimmingCharacters(in: .whitespacesAndNewlines))|\(tail)"
        let digest = SHA256.hash(data: Data(material.utf8))
        return digest.prefix(12).map { String(format: "%02x", $0) }.joined()
    }

    /// 兜底：解析从微信直接复制粘贴的聊天记录文本
    public static func parseClipboardChat(_ raw: String, myName: String? = nil) -> [ChatMessage] {
        let normalized = raw.replacingOccurrences(of: "\r\n", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return [] }

        let lines = normalized.components(separatedBy: "\n")
        let timeOnlyRe = #"^(?:上午|下午|凌晨|早上|中午|晚上)?\s*\d{1,2}:\d{2}(?::\d{2})?$"#
        let inlineHeaderRe = #"^(.{1,40}?)\s+(?:\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?\s+)?(?:上午|下午)?\s*\d{1,2}:\d{2}(?::\d{2})?\s*:?$"#

        var result: [(sender: String, body: [String])] = []
        var i = 0
        while i < lines.count {
            let trimmed = lines[i].trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty {
                i += 1
                continue
            }
            if isTimestampOrSystemNotice(trimmed) {
                i += 1
                continue
            }
            // 微信 4.x 粘贴格式：发言人行 + 下一行 HH:MM
            if i + 1 < lines.count {
                let nextTrim = lines[i + 1].trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.count <= 40 && !trimmed.hasPrefix("http") && nextTrim.range(of: timeOnlyRe, options: .regularExpression) != nil {
                    result.append((trimmed.trimmingCharacters(in: CharacterSet(charactersIn: ":： ")), []))
                    i += 2
                    continue
                }
            }
            // 单行头：张三 10:20
            if let regex = try? NSRegularExpression(pattern: inlineHeaderRe),
               let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
               let r1 = Range(match.range(at: 1), in: trimmed)
            {
                let who = String(trimmed[r1]).trimmingCharacters(in: .whitespacesAndNewlines)
                if !who.hasPrefix("http") {
                    result.append((who, []))
                    i += 1
                    continue
                }
            }

            if result.isEmpty {
                result.append(("", [lines[i]]))
            } else {
                result[result.count - 1].body.append(lines[i])
            }
            i += 1
        }

        let myLower = myName?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        return result.compactMap { block in
            let text = block.body.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            let whoLow = block.sender.lowercased()
            let isMe = whoLow == "我" || whoLow == "me" || whoLow == "我方" || (!myLower.isEmpty && whoLow == myLower)
            return ChatMessage(
                sender: isMe ? .me : .customer,
                senderName: isMe ? nil : (block.sender.isEmpty ? nil : block.sender),
                text: text
            )
        }
    }

    /// 默认/启发式布局（当像素分割线探测结果不明显时使用，针对 macOS WeChat 4.x 实测比例）
    public static func defaultLayout(forWindowSize size: CGSize) -> DetectedWeChatLayout {
        // 弹出独立单聊窗口通常较窄（宽度 < 660pt 且宽高比 < 1.15）
        let isStandalone = size.width < 660 && (size.width / max(size.height, 1)) < 1.15
        // 实测微信 Mac 4.2 左侧图标栏 + 会话栏默认约 255px（宽窗 1179px 时约 21.6%）
        let chatMinX: CGFloat = isStandalone ? 0.0 : min(0.38, max(0.18, 255.0 / max(size.width, 700.0)))
        let headerMaxY: CGFloat = min(0.11, max(0.058, 56.0 / max(size.height, 500.0)))
        let composerMinY: CGFloat = max(0.72, min(0.86, 1.0 - (165.0 / max(size.height, 560.0))))
        return DetectedWeChatLayout(
            isStandaloneChatWindow: isStandalone,
            chatPaneMinX: chatMinX,
            headerMaxY: headerMaxY,
            composerMinY: composerMinY
        )
    }

    /// 计算微信 4.x / 3.x 底部输入框的绝对安全点击坐标（Quartz 全局坐标系）
    /// 始终落在右侧聊天窗底部输入文本区内（避开顶部工具栏图标与最底部发送按钮），不受消息列表内水平线误检影响
    public static func computeWeChatComposerClickPoint(
        quartzFrame: CGRect,
        layout: DetectedWeChatLayout?
    ) -> CGPoint {
        let effective = layout ?? defaultLayout(forWindowSize: quartzFrame.size)
        let chatMinX = effective.isStandaloneChatWindow ? 0.0 : min(0.46, max(0.24, effective.chatPaneMinX))
        let clickX = quartzFrame.origin.x + quartzFrame.width * (chatMinX + (1.0 - chatMinX) * 0.44)

        // 微信 4.x / 3.x 底部输入区通常距底边 24pt~110pt，距底边 66pt（小窗 48pt）几乎恒定落在空白输入区正中
        let offsetFromBottom = min(74.0, max(44.0, quartzFrame.height * 0.075))
        let clickY = quartzFrame.maxY - offsetFromBottom
        return CGPoint(x: round(clickX), y: round(clickY))
    }

    /// 计算贴在微信右侧（或左侧）的悬浮窗 AppKit Frame：
    /// 1) 顶边与高度严格与微信窗口像素齐平（绝不出现上下错位毛边）
    /// 2) 右侧放不下时优先翻到左侧，避免盖住微信聊天区和发送按钮
    public static func computeDockedPanelFrame(
        wechatAppKitFrame: CGRect,
        visibleScreenFrame: CGRect,
        panelWidth: CGFloat,
        dockSide: DockSide,
        collapsed: Bool,
        gap: CGFloat = 8
    ) -> CGRect {
        let effectiveWidth: CGFloat = collapsed ? 36 : max(300, min(460, panelWidth))

        // 严格对齐微信顶边与底边，仅在微信自身超出屏幕可见区时做边界约束
        let clampedTop = min(visibleScreenFrame.maxY, wechatAppKitFrame.maxY)
        let clampedBottom = max(visibleScreenFrame.minY, wechatAppKitFrame.minY)
        let alignedHeight = max(420, min(visibleScreenFrame.height, clampedTop - clampedBottom))
        let finalHeight = collapsed ? min(136, alignedHeight) : alignedHeight
        let y: CGFloat
        if collapsed {
            // 折叠耳标贴在微信右侧居中偏上位置，顺手且不挡边缘
            y = max(visibleScreenFrame.minY + 12, min(clampedTop - finalHeight - 48, wechatAppKitFrame.midY - finalHeight * 0.5))
        } else {
            y = max(visibleScreenFrame.minY, min(visibleScreenFrame.maxY - finalHeight, clampedTop - finalHeight))
        }

        let rightCandidateX = wechatAppKitFrame.maxX + gap
        let leftCandidateX = wechatAppKitFrame.minX - gap - effectiveWidth
        let fitsRight = rightCandidateX + effectiveWidth <= visibleScreenFrame.maxX
        let fitsLeft = leftCandidateX >= visibleScreenFrame.minX

        let x: CGFloat
        switch dockSide {
        case .right:
            if fitsRight {
                x = rightCandidateX
            } else if !collapsed && fitsLeft {
                // 右侧放不下但左侧有完整空间时自动翻到左侧，绝不盖住微信发送按钮
                x = leftCandidateX
            } else {
                x = visibleScreenFrame.maxX - effectiveWidth - 4
            }
        case .left:
            if fitsLeft {
                x = leftCandidateX
            } else if !collapsed && fitsRight {
                x = rightCandidateX
            } else {
                x = visibleScreenFrame.minX + 4
            }
        }

        return CGRect(
            x: round(x),
            y: round(y),
            width: round(effectiveWidth),
            height: round(finalHeight)
        )
    }

    private static func needsSpaceBetween(_ left: String, _ right: String) -> Bool {
        guard let a = left.last, let b = right.first else { return false }
        return a.isASCII && b.isASCII && !a.isWhitespace && !b.isWhitespace
    }
}

private extension String {
    var containsChinese: Bool {
        range(of: #"\p{Han}"#, options: .regularExpression) != nil
    }
}
