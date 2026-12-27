import Foundation
import CryptoKit

// MARK: - 长期持久化会话模型（支持群聊跨屏、跨天、重启后完整上下文延续）

public struct StoredChatMessage: Identifiable, Codable, Equatable, Sendable {
    public let id: String
    public let sender: ChatSender
    public var senderName: String?
    public var text: String
    public let firstSeenAt: Date

    public init(
        id: String = UUID().uuidString,
        sender: ChatSender,
        senderName: String? = nil,
        text: String,
        firstSeenAt: Date = Date()
    ) {
        self.id = id
        self.sender = sender
        self.senderName = senderName
        self.text = text
        self.firstSeenAt = firstSeenAt
    }

    public var asChatMessage: ChatMessage {
        ChatMessage(id: id, sender: sender, senderName: senderName, text: text)
    }
}

public struct StoredConversation: Identifiable, Codable, Equatable, Sendable {
    public var id: String { key }
    public let key: String
    public var peerName: String
    public var isGroup: Bool
    public var messages: [StoredChatMessage]
    public var rollingSummary: String
    public var updatedAt: Date

    public init(
        key: String,
        peerName: String,
        isGroup: Bool,
        messages: [StoredChatMessage] = [],
        rollingSummary: String = "",
        updatedAt: Date = Date()
    ) {
        self.key = key
        self.peerName = peerName
        self.isGroup = isGroup
        self.messages = messages
        self.rollingSummary = rollingSummary
        self.updatedAt = updatedAt
    }
}

public struct MemoryMergeResult: Equatable, Sendable {
    public let conversation: StoredConversation
    public let addedCount: Int
    public let prependedCount: Int
    public let visibleCount: Int
}

/// 本地持久化长上下文存储与跨屏重叠拼接引擎：
/// - 将每个群聊/单聊的 OCR 上下文按会话持久保存在 ~/Library/Application Support/CheCheWeChatCopilot/conversations/
/// - 向上翻历史记录时自动向前拼接（Prepend），收到新消息下滑时自动向后去重拼接（Append）
/// - 容忍轻微 OCR 字符抖动（Dice 相似度 ≥ 0.85 或子串补全），优先保留更完整的气泡与群发言人昵称
/// - 单会话最高保存 500 条原文 + AI 滚动更新的长期记忆摘要（rollingSummary）
public final class ConversationMemoryStore {
    public static let maxMessagesPerConversation = 500

    private let baseDirectory: URL
    private var cache: [String: StoredConversation] = [:]
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    public init(directory: URL? = nil) {
        if let directory {
            self.baseDirectory = directory
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? URL(fileURLWithPath: NSTemporaryDirectory())
            self.baseDirectory = appSupport
                .appendingPathComponent("CheCheWeChatCopilot", isDirectory: true)
                .appendingPathComponent("conversations", isDirectory: true)
        }
        try? FileManager.default.createDirectory(at: self.baseDirectory, withIntermediateDirectories: true)

        let enc = JSONEncoder()
        enc.dateEncodingStrategy = .iso8601
        enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        self.encoder = enc

        let dec = JSONDecoder()
        dec.dateDecodingStrategy = .iso8601
        self.decoder = dec
    }

    // MARK: - 公开 API

    public static func conversationKey(for peerName: String) -> String {
        let norm = peerName
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
        guard !norm.isEmpty else { return "unnamed" }
        let digest = SHA256.hash(data: Data(norm.utf8))
        return digest.prefix(10).map { String(format: "%02x", $0) }.joined()
    }

    public func load(peerName: String) -> StoredConversation? {
        let key = Self.conversationKey(for: peerName)
        if let hit = cache[key] { return hit }
        let url = fileURL(forKey: key)
        guard let data = try? Data(contentsOf: url),
              let conv = try? decoder.decode(StoredConversation.self, from: data)
        else { return nil }
        cache[key] = conv
        return conv
    }

    public func loadAll() -> [StoredConversation] {
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: baseDirectory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else { return [] }

        var list: [StoredConversation] = []
        for url in files where url.pathExtension == "json" {
            if let data = try? Data(contentsOf: url),
               let conv = try? decoder.decode(StoredConversation.self, from: data)
            {
                cache[conv.key] = conv
                list.append(conv)
            }
        }
        return list.sorted { $0.updatedAt > $1.updatedAt }
    }

    @discardableResult
    public func ingest(
        peerName: String,
        isGroup: Bool,
        visibleMessages: [ChatMessage],
        now: Date = Date()
    ) -> MemoryMergeResult {
        let cleanPeer = peerName.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectivePeer = cleanPeer.isEmpty ? "当前微信会话" : cleanPeer
        let key = Self.conversationKey(for: effectivePeer)

        var existing = load(peerName: effectivePeer)
            ?? StoredConversation(key: key, peerName: effectivePeer, isGroup: isGroup, messages: [], rollingSummary: "", updatedAt: now)

        existing.peerName = effectivePeer
        if isGroup { existing.isGroup = true }

        let stitched = Self.stitchMessages(existing: existing.messages, incoming: visibleMessages, now: now)
        let changed = stitched.addedCount > 0 || stitched.prependedCount > 0 || stitched.messages != existing.messages

        existing.messages = stitched.messages
        if changed {
            existing.updatedAt = now
            save(existing)
        } else {
            cache[key] = existing
        }

        return MemoryMergeResult(
            conversation: existing,
            addedCount: stitched.addedCount,
            prependedCount: stitched.prependedCount,
            visibleCount: visibleMessages.count
        )
    }

    public func updateRollingSummary(peerName: String, summary: String) {
        let clean = summary.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        guard var conv = load(peerName: peerName) else { return }
        guard conv.rollingSummary != clean else { return }
        conv.rollingSummary = String(clean.prefix(600))
        conv.updatedAt = Date()
        save(conv)
    }

    public func clear(peerName: String) {
        let key = Self.conversationKey(for: peerName)
        cache.removeValue(forKey: key)
        try? FileManager.default.removeItem(at: fileURL(forKey: key))
    }

    private func save(_ conversation: StoredConversation) {
        cache[conversation.key] = conversation
        let url = fileURL(forKey: conversation.key)
        if let data = try? encoder.encode(conversation) {
            try? data.write(to: url, options: .atomic)
        }
    }

    private func fileURL(forKey key: String) -> URL {
        baseDirectory.appendingPathComponent("\(key).json")
    }

    // MARK: - 核心拼接算法（纯函数，可直接单测）

    public struct StitchOutput: Equatable, Sendable {
        public let messages: [StoredChatMessage]
        public let addedCount: Int
        public let prependedCount: Int
    }

    public static func stitchMessages(
        existing: [StoredChatMessage],
        incoming: [ChatMessage],
        now: Date = Date(),
        maxCount: Int = maxMessagesPerConversation
    ) -> StitchOutput {
        let cleanedIncoming = incoming.filter { !$0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard !cleanedIncoming.isEmpty else {
            return StitchOutput(messages: existing, addedCount: 0, prependedCount: 0)
        }

        if existing.isEmpty {
            let seeded = cleanedIncoming.suffix(maxCount).map {
                StoredChatMessage(sender: $0.sender, senderName: $0.senderName, text: $0.text, firstSeenAt: now)
            }
            return StitchOutput(messages: Array(seeded), addedCount: seeded.count, prependedCount: 0)
        }

        var timeline = existing

        // 1. 检查当前画面是否已完整落于已有历史中的某个连续窗口（用户往上翻旧记录回看时避免重复）
        if let matchStart = findContainedWindowStart(in: timeline, pattern: cleanedIncoming) {
            for offset in 0..<cleanedIncoming.count {
                upgradeMessage(&timeline[matchStart + offset], with: cleanedIncoming[offset])
            }
            return StitchOutput(messages: timeline, addedCount: 0, prependedCount: 0)
        }

        // 2. 正常向下新增：寻找「已有尾部」与「新屏头部」的最长模糊重叠
        let maxTailOverlap = min(timeline.count, cleanedIncoming.count)
        for overlap in stride(from: maxTailOverlap, through: 1, by: -1) {
            let tailStart = timeline.count - overlap
            var allMatched = true
            for i in 0..<overlap {
                if !messagesMatch(timeline[tailStart + i], cleanedIncoming[i], allowEdgeClip: i == 0 || i == overlap - 1) {
                    allMatched = false
                    break
                }
            }
            if allMatched {
                for i in 0..<overlap {
                    upgradeMessage(&timeline[tailStart + i], with: cleanedIncoming[i])
                }
                let appended = cleanedIncoming[overlap...].map {
                    StoredChatMessage(sender: $0.sender, senderName: $0.senderName, text: $0.text, firstSeenAt: now)
                }
                timeline.append(contentsOf: appended)
                if timeline.count > maxCount {
                    timeline = Array(timeline.suffix(maxCount))
                }
                return StitchOutput(messages: timeline, addedCount: appended.count, prependedCount: 0)
            }
        }

        // 3. 用户向上滚动补录更早的历史消息：寻找「新屏尾部」与「已有头部」的最长模糊重叠
        let maxHeadOverlap = min(timeline.count, cleanedIncoming.count)
        for overlap in stride(from: maxHeadOverlap, through: 1, by: -1) {
            let incStart = cleanedIncoming.count - overlap
            var allMatched = true
            for i in 0..<overlap {
                if !messagesMatch(timeline[i], cleanedIncoming[incStart + i], allowEdgeClip: i == 0 || i == overlap - 1) {
                    allMatched = false
                    break
                }
            }
            if allMatched {
                for i in 0..<overlap {
                    upgradeMessage(&timeline[i], with: cleanedIncoming[incStart + i])
                }
                let earlier = cleanedIncoming[..<incStart].map {
                    StoredChatMessage(sender: $0.sender, senderName: $0.senderName, text: $0.text, firstSeenAt: now)
                }
                timeline.insert(contentsOf: earlier, at: 0)
                if timeline.count > maxCount {
                    timeline = Array(timeline.suffix(maxCount))
                }
                return StitchOutput(messages: timeline, addedCount: 0, prependedCount: earlier.count)
            }
        }

        // 4. 跨长时间无重叠（例如群里刷了几十条之后重新点进来）：对照最近 15 条去重后顺序追加
        let recentTail = Array(timeline.suffix(15))
        var genuinelyNew: [StoredChatMessage] = []
        for msg in cleanedIncoming {
            let duplicate = recentTail.contains { messagesMatch($0, msg, allowEdgeClip: true) }
            if !duplicate {
                genuinelyNew.append(StoredChatMessage(sender: msg.sender, senderName: msg.senderName, text: msg.text, firstSeenAt: now))
            }
        }
        timeline.append(contentsOf: genuinelyNew)
        if timeline.count > maxCount {
            timeline = Array(timeline.suffix(maxCount))
        }
        return StitchOutput(messages: timeline, addedCount: genuinelyNew.count, prependedCount: 0)
    }

    private static func findContainedWindowStart(in timeline: [StoredChatMessage], pattern: [ChatMessage]) -> Int? {
        guard !pattern.isEmpty, pattern.count <= timeline.count else { return nil }
        // 从尾部往回搜，优先匹配最近出现的位置
        for start in stride(from: timeline.count - pattern.count, through: 0, by: -1) {
            var matched = true
            for i in 0..<pattern.count {
                if !messagesMatch(timeline[start + i], pattern[i], allowEdgeClip: i == 0 || i == pattern.count - 1) {
                    matched = false
                    break
                }
            }
            if matched { return start }
        }
        return nil
    }

    private static func upgradeMessage(_ existing: inout StoredChatMessage, with incoming: ChatMessage) {
        if existing.senderName == nil, let name = incoming.senderName, !name.isEmpty {
            existing.senderName = name
        }
        // 屏幕边缘半截气泡滚动完整后，自动替换为更完整的正文
        if incoming.text.count > existing.text.count + 2 {
            let normOld = normalizeForCompare(existing.text)
            let normNew = normalizeForCompare(incoming.text)
            if !normOld.isEmpty && (normNew.contains(normOld) || diceSimilarity(normOld, normNew) >= 0.72) {
                existing.text = incoming.text
            }
        }
    }

    public static func messagesMatch(_ a: StoredChatMessage, _ b: ChatMessage, allowEdgeClip: Bool) -> Bool {
        guard a.sender == b.sender else { return false }
        let na = normalizeForCompare(a.text)
        let nb = normalizeForCompare(b.text)
        if na == nb { return true }
        guard !na.isEmpty, !nb.isEmpty else { return false }

        if allowEdgeClip {
            let shorter = min(na.count, nb.count)
            if shorter >= 4 && (na.contains(nb) || nb.contains(na)) {
                return true
            }
        }
        if min(na.count, nb.count) >= 6 {
            return diceSimilarity(na, nb) >= 0.85
        }
        return false
    }

    private static func normalizeForCompare(_ text: String) -> String {
        let lower = text.lowercased()
        let filtered = lower.unicodeScalars.filter { scalar in
            CharacterSet.alphanumerics.contains(scalar) || (scalar.value >= 0x4E00 && scalar.value <= 0x9FFF)
        }
        return String(String.UnicodeScalarView(filtered))
    }

    private static func diceSimilarity(_ a: String, _ b: String) -> Double {
        let ca = Array(a)
        let cb = Array(b)
        guard ca.count >= 2, cb.count >= 2 else { return a == b ? 1.0 : 0.0 }
        var counts: [String: Int] = [:]
        for i in 0..<(ca.count - 1) {
            let bg = String([ca[i], ca[i + 1]])
            counts[bg, default: 0] += 1
        }
        var overlap = 0
        for i in 0..<(cb.count - 1) {
            let bg = String([cb[i], cb[i + 1]])
            if let c = counts[bg], c > 0 {
                overlap += 1
                counts[bg] = c - 1
            }
        }
        return (2.0 * Double(overlap)) / Double((ca.count - 1) + (cb.count - 1))
    }
}
