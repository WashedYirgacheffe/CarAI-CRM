import Foundation
import CryptoKit

// MARK: - 长期持久化会话模型（严格保序 + 全局去重 + 边缘残片升级）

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
    /// 真正新增在尾部的新消息数
    public let addedCount: Int
    /// 向上翻页补录到头部/中间的历史消息数
    public let prependedCount: Int
    public let visibleCount: Int
    /// 是否处于未锚定的大幅跳跃浏览（避免把跳跃到的老消息错追加到最新末尾）
    public let skippedUnanchoredScroll: Bool
}

/// 本地持久化长上下文存储与 LCS 单调锚点序列对齐引擎：
/// 1) 严格按时间顺序维护消息时间线，绝不把向上翻看的历史消息错追加到末尾
/// 2) 即使屏幕中间某一条 OCR 略微抖动或被拆合，仍能通过多锚点 LCS 精准对齐整屏位置
/// 3) 自动吸收边缘半截气泡（升级为完整版），全局去重，来回滚动 100 次 10 条对话仍是精准 10 条
/// 4) 短时间大幅跳滚且无锚点重叠时拒绝污染顺序；跨时段回来有全新消息再安全追加
public final class ConversationMemoryStore {
    public static let maxMessagesPerConversation = 500
    /// 短时间内无锚点重叠的跳跃（如拖滚动条跳到很早以前）不追加到末尾，防止顺序错乱
    public static let unanchoredAppendMinGapSeconds: TimeInterval = 45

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
              var conv = try? decoder.decode(StoredConversation.self, from: data)
        else { return nil }
        // 自动清洗旧版本滚动产生的重复与碎片记录
        let cleaned = Self.compactDuplicates(conv.messages)
        if cleaned.count != conv.messages.count {
            conv.messages = cleaned
            save(conv)
        } else {
            cache[key] = conv
        }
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
               var conv = try? decoder.decode(StoredConversation.self, from: data)
            {
                let cleaned = Self.compactDuplicates(conv.messages)
                if cleaned.count != conv.messages.count {
                    conv.messages = cleaned
                    save(conv)
                } else {
                    cache[conv.key] = conv
                }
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
        now: Date = Date(),
        allowUnanchoredAppend: Bool = false
    ) -> MemoryMergeResult {
        let cleanPeer = peerName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanPeer.isEmpty else {
            return MemoryMergeResult(
                conversation: StoredConversation(key: "unnamed", peerName: "", isGroup: isGroup),
                addedCount: 0,
                prependedCount: 0,
                visibleCount: visibleMessages.count,
                skippedUnanchoredScroll: true
            )
        }

        let key = Self.conversationKey(for: cleanPeer)
        var existing = load(peerName: cleanPeer)
            ?? StoredConversation(key: key, peerName: cleanPeer, isGroup: isGroup, messages: [], rollingSummary: "", updatedAt: now)

        existing.peerName = cleanPeer
        if isGroup { existing.isGroup = true }

        let canAppendIfUnanchored = allowUnanchoredAppend
            || existing.messages.isEmpty
            || now.timeIntervalSince(existing.updatedAt) >= Self.unanchoredAppendMinGapSeconds

        let stitched = Self.stitchMessages(
            existing: existing.messages,
            incoming: visibleMessages,
            now: now,
            allowUnanchoredAppend: canAppendIfUnanchored
        )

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
            visibleCount: visibleMessages.count,
            skippedUnanchoredScroll: stitched.skippedUnanchoredScroll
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

    public func clearAll() {
        cache.removeAll()
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: baseDirectory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else { return }
        for url in files where url.pathExtension == "json" {
            try? FileManager.default.removeItem(at: url)
        }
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

    // MARK: - LCS 单调锚点序列对齐拼接引擎（严格保序 + 零重复 + 碎片吸收）

    public struct StitchOutput: Equatable, Sendable {
        public let messages: [StoredChatMessage]
        public let addedCount: Int
        public let prependedCount: Int
        public let skippedUnanchoredScroll: Bool
    }

    public static func stitchMessages(
        existing: [StoredChatMessage],
        incoming: [ChatMessage],
        now: Date = Date(),
        maxCount: Int = maxMessagesPerConversation,
        allowUnanchoredAppend: Bool = true
    ) -> StitchOutput {
        // 1. 清洗输入并折叠同一屏内可能因气泡拆行产生的紧邻重复残片
        let cleaned = sanitizeIncoming(incoming)
        guard !cleaned.isEmpty else {
            return StitchOutput(messages: existing, addedCount: 0, prependedCount: 0, skippedUnanchoredScroll: false)
        }

        // 首次建档：过滤掉顶底边缘极短残片（<4字且标记 isEdgeClipped）
        if existing.isEmpty {
            let initial = cleaned.filter { !($0.isEdgeClipped && normalizeForCompare($0.text).count < 4) }
            let seeded = (initial.isEmpty ? cleaned : initial).suffix(maxCount).map {
                StoredChatMessage(sender: $0.sender, senderName: $0.senderName, text: $0.text, firstSeenAt: now)
            }
            return StitchOutput(messages: Array(seeded), addedCount: seeded.count, prependedCount: 0, skippedUnanchoredScroll: false)
        }

        // 2. 合并被 OCR 拆分成两条的相邻气泡（对齐已有单条完整气泡）
        let normalizedIncoming = coalesceSplitBubbles(incoming: cleaned, against: existing)

        // 3. 计算 existing 与 normalizedIncoming 之间的最长单调锚点对齐（LCS）
        let anchors = computeMonotonicAnchors(existing: existing, incoming: normalizedIncoming)

        // 无任何锚点重合：
        if anchors.isEmpty {
            // 如果用户正在短时间内大幅滚动翻老记录，拒绝把老消息错追加到最新末尾！
            guard allowUnanchoredAppend else {
                return StitchOutput(messages: existing, addedCount: 0, prependedCount: 0, skippedUnanchoredScroll: true)
            }
            // 跨时段（>45s）回来出现全新对话：再做一次全局去重后按顺序追加到末尾
            var timeline = existing
            var added = 0
            for msg in normalizedIncoming {
                if msg.isEdgeClipped && normalizeForCompare(msg.text).count < 4 { continue }
                if containsGlobally(msg, in: timeline) { continue }
                timeline.append(StoredChatMessage(sender: msg.sender, senderName: msg.senderName, text: msg.text, firstSeenAt: now))
                added += 1
            }
            timeline = compactDuplicates(timeline)
            if timeline.count > maxCount { timeline = Array(timeline.suffix(maxCount)) }
            return StitchOutput(messages: timeline, addedCount: added, prependedCount: 0, skippedUnanchoredScroll: false)
        }

        // 4. 按锚点精准分三段归位（头部补录 / 中间补齐与升级 / 尾部新增），严格保序！
        var result: [StoredChatMessage] = []
        var prependedCount = 0
        var addedCount = 0

        let firstE = anchors[0].eIdx
        let firstI = anchors[0].iIdx
        let lastE = anchors[anchors.count - 1].eIdx
        let lastI = anchors[anchors.count - 1].iIdx

        // 4A. 首个锚点之前：保留 existing[0..<firstE]
        if firstE > 0 {
            result.append(contentsOf: existing[0..<firstE])
        }

        // 仅当首个锚点位于或极接近 existing 头部（firstE <= 1），且新屏前面有更早的历史消息时，向前补录（Prepend）
        if firstI > 0 {
            let earlierSlice = Array(normalizedIncoming[0..<firstI])
            if firstE == 0 {
                // 严格插入到 existing[0] 之前，保持时间从早到晚
                var toPrepend: [StoredChatMessage] = []
                for msg in earlierSlice {
                    if msg.isEdgeClipped && normalizeForCompare(msg.text).count < 4 { continue }
                    if containsGlobally(msg, in: existing) || containsGlobally(msg, in: toPrepend) { continue }
                    toPrepend.append(StoredChatMessage(sender: msg.sender, senderName: msg.senderName, text: msg.text, firstSeenAt: now))
                }
                result.insert(contentsOf: toPrepend, at: 0)
                prependedCount += toPrepend.count
            } else {
                // firstE > 0：用户只是回看中间历史，尝试用更完整的 incoming 升级已有边缘残片，不乱插！
                for msg in earlierSlice {
                    upgradeMatchingInSlice(&result, range: 0..<result.count, with: msg)
                }
            }
        }

        // 4B. 逐个处理锚点及其间隔
        for aIdx in 0..<anchors.count {
            let cur = anchors[aIdx]
            var anchorMsg = existing[cur.eIdx]
            upgradeMessage(&anchorMsg, with: normalizedIncoming[cur.iIdx])
            result.append(anchorMsg)

            guard aIdx + 1 < anchors.count else { break }
            let next = anchors[aIdx + 1]
            let existingGap = (cur.eIdx + 1)..<next.eIdx
            let incomingGap = (cur.iIdx + 1)..<next.iIdx

            if existingGap.isEmpty && !incomingGap.isEmpty {
                // 原本中间漏识别的消息，现在滚清晰了：按原顺序精准插回两个锚点之间！
                for idx in incomingGap {
                    let msg = normalizedIncoming[idx]
                    if msg.isEdgeClipped && normalizeForCompare(msg.text).count < 4 { continue }
                    if isFragmentOfAdjacent(msg, prev: result.last, next: existing[next.eIdx]) { continue }
                    if containsGlobally(msg, in: existing) || containsGlobally(msg, in: result) { continue }
                    result.append(StoredChatMessage(sender: msg.sender, senderName: msg.senderName, text: msg.text, firstSeenAt: now))
                    prependedCount += 1
                }
            } else if !existingGap.isEmpty {
                // 保留原有中间消息，并用 incomingGap 中更完整的内容做原位升级（绝不重复添加）
                var gapCopy = Array(existing[existingGap])
                for idx in incomingGap {
                    upgradeMatchingInSlice(&gapCopy, range: 0..<gapCopy.count, with: normalizedIncoming[idx])
                }
                result.append(contentsOf: gapCopy)
            }
        }

        // 4C. 最后一个锚点之后
        if lastE + 1 < existing.count {
            var tailCopy = Array(existing[(lastE + 1)..<existing.count])
            if lastI + 1 < normalizedIncoming.count {
                // 用户停在历史中间，不是最底部：仅尝试原位升级后续已存气泡，绝不往末尾追加！
                for idx in (lastI + 1)..<normalizedIncoming.count {
                    upgradeMatchingInSlice(&tailCopy, range: 0..<tailCopy.count, with: normalizedIncoming[idx])
                }
            }
            result.append(contentsOf: tailCopy)
        } else if lastI + 1 < normalizedIncoming.count {
            // lastE 已经是时间线最底端：新屏后面的消息就是最新到达的消息，按顺序追加！
            for idx in (lastI + 1)..<normalizedIncoming.count {
                let msg = normalizedIncoming[idx]
                if msg.isEdgeClipped && normalizeForCompare(msg.text).count < 4 { continue }
                if isFragmentOfAdjacent(msg, prev: result.last, next: nil) { continue }
                if containsGlobally(msg, in: result) { continue }
                result.append(StoredChatMessage(sender: msg.sender, senderName: msg.senderName, text: msg.text, firstSeenAt: now))
                addedCount += 1
            }
        }

        // 5. 最终清理相邻碎片与重复，并截断至最大容量
        result = compactDuplicates(result)
        if result.count > maxCount {
            result = Array(result.suffix(maxCount))
        }

        return StitchOutput(
            messages: result,
            addedCount: addedCount,
            prependedCount: prependedCount,
            skippedUnanchoredScroll: false
        )
    }

    // MARK: - 锚点对齐 & 去重核心辅助

    private struct AnchorPair {
        let eIdx: Int
        let iIdx: Int
    }

    /// 用动态规划求 existing 与 incoming 的最长单调匹配锚点序列（兼容边缘截断与轻微 OCR 误差）
    private static func computeMonotonicAnchors(
        existing: [StoredChatMessage],
        incoming: [ChatMessage]
    ) -> [AnchorPair] {
        let n = existing.count
        let m = incoming.count
        guard n > 0, m > 0 else { return [] }

        // 仅对齐 existing 最近 160 条（覆盖绝大部分回翻与新消息），保证 O(n*m) 亚毫秒级
        let offsetE = max(0, n - 160)
        let sliceE = Array(existing[offsetE..<n])
        let sn = sliceE.count

        // dp[i][j] = 最长匹配对数（偏好更靠近尾部的匹配）
        var dp = Array(repeating: Array(repeating: 0, count: m + 1), count: sn + 1)
        var matchMatrix = Array(repeating: Array(repeating: false, count: m), count: sn)

        for i in 0..<sn {
            for j in 0..<m {
                let isEdge = i == 0 || i == sn - 1 || j == 0 || j == m - 1 || incoming[j].isEdgeClipped
                if messagesMatch(sliceE[i], incoming[j], allowEdgeClip: isEdge) {
                    matchMatrix[i][j] = true
                    dp[i + 1][j + 1] = dp[i][j] + 1
                } else {
                    dp[i + 1][j + 1] = max(dp[i][j + 1], dp[i + 1][j])
                }
            }
        }

        guard dp[sn][m] > 0 else { return [] }

        // 回溯还原严格递增的锚点序列（当分数相同时优先偏向最新/靠后锚点）
        var anchors: [AnchorPair] = []
        var i = sn
        var j = m
        while i > 0 && j > 0 {
            if matchMatrix[i - 1][j - 1] && dp[i][j] == dp[i - 1][j - 1] + 1 {
                anchors.append(AnchorPair(eIdx: offsetE + i - 1, iIdx: j - 1))
                i -= 1
                j -= 1
            } else if dp[i - 1][j] >= dp[i][j - 1] {
                i -= 1
            } else {
                j -= 1
            }
        }
        anchors.reverse()

        // 防止单条极短常见词（如「好的」「ok」「嗯」）误锚定到几十条前的无关位置：
        // 若仅命中 1 个锚点且文本极短（<=3 字符）且不在两端，视作不可靠锚点
        if anchors.count == 1 {
            let a = anchors[0]
            let normLen = normalizeForCompare(incoming[a.iIdx].text).count
            let atBoundary = a.eIdx == existing.count - 1 || a.eIdx == 0
            if normLen <= 3 && !atBoundary {
                return []
            }
        }

        return anchors
    }

    /// 合并同一屏内因行距稍大而被 OCR 拆成两条、但实际上等于 existing 中某条完整气泡的相邻项
    private static func coalesceSplitBubbles(incoming: [ChatMessage], against existing: [StoredChatMessage]) -> [ChatMessage] {
        guard incoming.count >= 2, !existing.isEmpty else { return incoming }
        var out: [ChatMessage] = []
        var i = 0
        while i < incoming.count {
            if i + 1 < incoming.count && incoming[i].sender == incoming[i + 1].sender {
                let mergedText = incoming[i].text + "\n" + incoming[i + 1].text
                let candidate = ChatMessage(
                    sender: incoming[i].sender,
                    senderName: incoming[i].senderName ?? incoming[i + 1].senderName,
                    text: mergedText,
                    isEdgeClipped: incoming[i].isEdgeClipped || incoming[i + 1].isEdgeClipped
                )
                if existing.contains(where: { messagesMatch($0, candidate, allowEdgeClip: false) }) {
                    out.append(candidate)
                    i += 2
                    continue
                }
            }
            out.append(incoming[i])
            i += 1
        }
        return out
    }

    private static func sanitizeIncoming(_ incoming: [ChatMessage]) -> [ChatMessage] {
        var out: [ChatMessage] = []
        for raw in incoming {
            let text = raw.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            let msg = ChatMessage(
                id: raw.id,
                sender: raw.sender,
                senderName: raw.senderName,
                text: text,
                isEdgeClipped: raw.isEdgeClipped
            )
            if let last = out.last,
               last.sender == msg.sender,
               normalizeForCompare(last.text) == normalizeForCompare(msg.text),
               normalizeForCompare(msg.text).count >= 4
            {
                continue
            }
            out.append(msg)
        }
        return out
    }

    /// 清理已有时间线中的连续重复与被完整气泡包含的残片（自愈历史脏数据）
    public static func compactDuplicates(_ messages: [StoredChatMessage]) -> [StoredChatMessage] {
        guard messages.count >= 2 else { return messages }
        var out: [StoredChatMessage] = []
        for msg in messages {
            let norm = normalizeForCompare(msg.text)
            guard !norm.isEmpty else { continue }

            // 检查是否与最近 6 条中的某条重复或互为半截残片
            let windowStart = max(0, out.count - 6)
            var mergedIntoExisting = false
            for idx in windowStart..<out.count {
                let prev = out[idx]
                guard prev.sender == msg.sender else { continue }
                let prevNorm = normalizeForCompare(prev.text)
                if prevNorm == norm && norm.count >= 4 {
                    if out[idx].senderName == nil, let sn = msg.senderName { out[idx].senderName = sn }
                    mergedIntoExisting = true
                    break
                }
                if min(prevNorm.count, norm.count) >= 6 {
                    if prevNorm.contains(norm) {
                        mergedIntoExisting = true
                        break
                    }
                    if norm.contains(prevNorm) {
                        out[idx].text = msg.text
                        if out[idx].senderName == nil, let sn = msg.senderName { out[idx].senderName = sn }
                        mergedIntoExisting = true
                        break
                    }
                    if diceSimilarity(prevNorm, norm) >= 0.88 && numbersCompatible(prevNorm, norm) {
                        if msg.text.count > out[idx].text.count { out[idx].text = msg.text }
                        mergedIntoExisting = true
                        break
                    }
                }
            }
            if !mergedIntoExisting {
                out.append(msg)
            }
        }
        return out
    }

    private static func containsGlobally(_ msg: ChatMessage, in list: [StoredChatMessage]) -> Bool {
        let norm = normalizeForCompare(msg.text)
        guard !norm.isEmpty else { return true }
        // 极短常见回复（如「好的」「收到」「ok」）允许在不同时间点再次出现，只查最近 3 条防连刷
        if norm.count <= 4 {
            return list.suffix(3).contains { $0.sender == msg.sender && normalizeForCompare($0.text) == norm }
        }
        // 长文本/正常消息：在最近 80 条中全局防重
        return list.suffix(80).contains { item in
            messagesMatch(item, msg, allowEdgeClip: msg.isEdgeClipped)
        }
    }

    private static func isFragmentOfAdjacent(_ msg: ChatMessage, prev: StoredChatMessage?, next: StoredChatMessage?) -> Bool {
        let norm = normalizeForCompare(msg.text)
        guard norm.count >= 3 else { return false }
        for neighbor in [prev, next].compactMap({ $0 }) where neighbor.sender == msg.sender {
            let nn = normalizeForCompare(neighbor.text)
            if nn.count > norm.count && nn.contains(norm) {
                return true
            }
        }
        return false
    }

    private static func upgradeMatchingInSlice(_ list: inout [StoredChatMessage], range: Range<Int>, with incoming: ChatMessage) {
        for idx in range {
            if messagesMatch(list[idx], incoming, allowEdgeClip: true) {
                upgradeMessage(&list[idx], with: incoming)
                return
            }
        }
    }

    private static func upgradeMessage(_ existing: inout StoredChatMessage, with incoming: ChatMessage) {
        if existing.senderName == nil, let name = incoming.senderName, !name.isEmpty {
            existing.senderName = name
        }
        if !incoming.isEdgeClipped && incoming.text.count > existing.text.count + 1 {
            let normOld = normalizeForCompare(existing.text)
            let normNew = normalizeForCompare(incoming.text)
            if !normOld.isEmpty && (normNew.contains(normOld) || diceSimilarity(normOld, normNew) >= 0.75) {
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
            if shorter >= 6 && (na.contains(nb) || nb.contains(na)) {
                return true
            }
        }
        // 外贸聊天里不同价格/数量/型号（数字不同）绝不能误判为同一条消息
        guard numbersCompatible(na, nb) else { return false }
        if min(na.count, nb.count) >= 6 {
            return diceSimilarity(na, nb) >= 0.84
        }
        return false
    }

    private static func numbersCompatible(_ a: String, _ b: String) -> Bool {
        let da = extractDigitTokens(a)
        let db = extractDigitTokens(b)
        if da.isEmpty && db.isEmpty { return true }
        return da == db
    }

    private static func extractDigitTokens(_ s: String) -> [String] {
        var tokens: [String] = []
        var cur = ""
        for ch in s {
            if ch.isASCII && ch.isNumber {
                cur.append(ch)
            } else if !cur.isEmpty {
                tokens.append(cur)
                cur = ""
            }
        }
        if !cur.isEmpty { tokens.append(cur) }
        return tokens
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
