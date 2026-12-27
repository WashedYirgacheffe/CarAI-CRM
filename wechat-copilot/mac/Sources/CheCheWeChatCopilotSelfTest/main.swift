import Foundation
import CoreGraphics
import CheCheWeChatCopilotCore

var passed = 0
var failed = 0

func check(_ condition: @autoclosure () -> Bool, _ name: String) {
    if condition() {
        passed += 1
        print("  ✔ \(name)")
    } else {
        failed += 1
        fputs("  ✖ FAILED: \(name)\n", stderr)
    }
}

print("▶ CheCheWeChatCopilotCore Self-Test Suite")

// 1. Green bubble detection (light & dark mode)
check(ChatParser.isWeChatGreenBubble(RGBSample(r: 149, g: 236, b: 105)), "detects WeChat light-mode green bubble")
check(ChatParser.isWeChatGreenBubble(RGBSample(r: 62, g: 181, b: 117)), "detects WeChat dark-mode green bubble")
check(!ChatParser.isWeChatGreenBubble(RGBSample(r: 252, g: 252, b: 252)), "does not flag white bubble as green")
check(!ChatParser.isWeChatGreenBubble(RGBSample(r: 44, g: 44, b: 46)), "does not flag dark gray bubble as green")

// 2. Peer title cleaning
let g1 = ChatParser.cleanPeerTitle("德国客户项目群 (12)")
check(g1.title == "德国客户项目群" && g1.isGroup, "strips group member count and sets isGroup=true")
let p1 = ChatParser.cleanPeerTitle("客户-Alex AutoParts")
check(p1.title == "客户-Alex AutoParts" && !p1.isGroup, "preserves 1-on-1 peer title with isGroup=false")

// 3. Timestamps & system notices
check(ChatParser.isTimestampOrSystemNotice("14:32", centeredX: true), "filters HH:MM timestamp")
check(ChatParser.isTimestampOrSystemNotice("昨天 09:15", centeredX: true), "filters Chinese relative timestamp")
check(ChatParser.isTimestampOrSystemNotice("2026年12月26日 18:20", centeredX: true), "filters full date timestamp")
check(ChatParser.isTimestampOrSystemNotice("对方撤回了一条消息", centeredX: true), "filters recalled message notice")
check(!ChatParser.isTimestampOrSystemNotice("Can you quote FOB Shenzhen for 500 pcs?"), "keeps English trade inquiry")
check(!ChatParser.isTimestampOrSystemNotice("没问题，15天交货"), "keeps Chinese trade reply")

// 4. Multi-line bubble grouping & attribution
let observations: [OCRObservation] = [
    OCRObservation(text: "10:28", topLeftRect: CGRect(x: 0.46, y: 0.05, width: 0.08, height: 0.025)),
    OCRObservation(text: "Hi Kevin, can you quote FOB price", topLeftRect: CGRect(x: 0.11, y: 0.14, width: 0.52, height: 0.03), bubbleRGB: RGBSample(r: 255, g: 255, b: 255)),
    OCRObservation(text: "for 500 pcs of SKU-8820?", topLeftRect: CGRect(x: 0.11, y: 0.18, width: 0.40, height: 0.03), bubbleRGB: RGBSample(r: 255, g: 255, b: 255)),
    OCRObservation(text: "Sure! Let me check latest lead time", topLeftRect: CGRect(x: 0.34, y: 0.30, width: 0.54, height: 0.03), bubbleRGB: RGBSample(r: 149, g: 236, b: 105)),
    OCRObservation(text: "and get back to you right away.", topLeftRect: CGRect(x: 0.34, y: 0.34, width: 0.45, height: 0.03), bubbleRGB: RGBSample(r: 149, g: 236, b: 105)),
]
let msgs = ChatParser.buildConversation(observations: observations, peerName: "Alex", isGroup: false)
check(msgs.count == 2, "merges multi-line bubbles into 2 messages")
check(msgs.first?.sender == .customer && msgs.first?.senderName == "Alex", "attributes left white bubble to customer")
check(msgs.first?.text == "Hi Kevin, can you quote FOB price\nfor 500 pcs of SKU-8820?", "joins multi-line customer text")
check(msgs.last?.sender == .me, "attributes right green bubble to me")
check(msgs.last?.text == "Sure! Let me check latest lead time\nand get back to you right away.", "joins multi-line outgoing text")
check(
    ChatParser.conversationDigest(peerName: "Alex", messages: msgs) == ChatParser.conversationDigest(peerName: "Alex", messages: msgs),
    "conversation digest is deterministic"
)

// 5. Right-edge magnetic docking math (pixel-aligned top/bottom + smart left flip)
let screen = CGRect(x: 0, y: 89, width: 1920, height: 961)
let wechatNormal = CGRect(x: 115, y: 89, width: 1179, height: 961)
let docked = ChatParser.computeDockedPanelFrame(
    wechatAppKitFrame: wechatNormal,
    visibleScreenFrame: screen,
    panelWidth: 348,
    dockSide: .right,
    collapsed: false
)
check(docked.origin.x == 115 + 1179 + 8 && docked.origin.y == 89 && docked.height == 961 && docked.width == 348, "docks flush right with exact top & bottom alignment")

let wechatAtEdge = CGRect(x: 700, y: 89, width: 1200, height: 961)
let flipped = ChatParser.computeDockedPanelFrame(
    wechatAppKitFrame: wechatAtEdge,
    visibleScreenFrame: screen,
    panelWidth: 348,
    dockSide: .right,
    collapsed: false
)
check(flipped.maxX <= wechatAtEdge.minX && flipped.minX >= screen.minX, "flips to left when right edge has no room instead of covering WeChat")

// 5b. Composer click point always stays inside bottom input area
let composerPt = ChatParser.computeWeChatComposerClickPoint(
    quartzFrame: CGRect(x: 115, y: 30, width: 1179, height: 961),
    layout: DetectedWeChatLayout(isStandaloneChatWindow: false, chatPaneMinX: 0.32, headerMaxY: 0.06, composerMinY: 0.62)
)
check(composerPt.y >= 991 - 80 && composerPt.y <= 991 - 40 && composerPt.x > 500, "composer click point anchors cleanly in bottom WeChat input box")

// 6. Clipboard fallback parser
let clipRaw = """
2026年12月26日
Alex
14:20
Hello, any update on my sample shipment?

我
14:22
DHL tracking number is 1234567890, arriving Friday.
"""
let clipMsgs = ChatParser.parseClipboardChat(clipRaw)
check(clipMsgs.count == 2 && clipMsgs[0].sender == .customer && clipMsgs[1].sender == .me, "parses pasted WeChat 4.x clipboard log")

// 7. Direct OpenAI JSON response extraction
let sampleOpenAI = """
{
  "choices": [
    {
      "message": {
        "content": "```json\\n{\\"intent\\":\\"询价议价\\",\\"stage\\":\\"报价谈判\\",\\"summaryZh\\":\\"客户询问 500 件 FOB 价格\\",\\"customerLang\\":\\"en\\",\\"riskAlert\\":null,\\"suggestions\\":[{\\"label\\":\\"专业推进\\",\\"tag\\":\\"推荐\\",\\"text\\":\\"Hi Alex, for 500 pcs the FOB Shenzhen price is [待填:单价].\\",\\"translationZh\\":\\"你好 Alex，500 件的深圳 FOB 价是 [待填:单价]。\\",\\"strategy\\":\\"给出清晰报价框架\\"}]}\\n```"
      }
    }
  ]
}
"""
if let parsed = try? AISuggestionClient.parseDirectOpenAIResponse(Data(sampleOpenAI.utf8)) {
    check(parsed.analysis.intent == "询价议价" && parsed.suggestions.count == 1 && parsed.suggestions[0].translationZh != nil, "parses fenced JSON from OpenAI-compatible response")
} else {
    check(false, "parses fenced JSON from OpenAI-compatible response")
}

// 8. Long-term persistent ConversationMemoryStore: overlap stitching, scroll-up prepend, disk reload
let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("cheche-mem-test-\(UUID().uuidString)", isDirectory: true)
defer { try? FileManager.default.removeItem(at: tmpDir) }
let store = ConversationMemoryStore(directory: tmpDir)

let page1 = [
    ChatMessage(sender: .customer, senderName: "张总", text: "这批 500 套阀件能下周交货吗"),
    ChatMessage(sender: .me, text: "正在跟工厂核对排产"),
    ChatMessage(sender: .customer, senderName: "王工", text: "图纸已经发邮箱了，请确认 M12 接口"),
]
let r1 = store.ingest(peerName: "德国项目群", isGroup: true, visibleMessages: page1)
check(r1.conversation.messages.count == 3 && r1.addedCount == 3, "seeds initial group chat timeline")

// Screen scrolls down: overlaps last 2 messages + adds 2 new ones (with slight OCR jitter)
let page2 = [
    ChatMessage(sender: .me, text: "正在跟工厂核对排产"),
    ChatMessage(sender: .customer, senderName: "王工", text: "图纸已经发邮箱了, 请确认 M12 接口"),
    ChatMessage(sender: .customer, senderName: "Alex", text: "Also please share FOB Shenzhen unit price."),
    ChatMessage(sender: .me, text: "收到，下午 3 点前出正式报价"),
]
let r2 = store.ingest(peerName: "德国项目群", isGroup: true, visibleMessages: page2)
check(r2.conversation.messages.count == 5 && r2.addedCount == 2, "stitches forward overlap with fuzzy OCR jitter tolerance")

// User scrolls UP to load earlier history before page1
let earlierPage = [
    ChatMessage(sender: .customer, senderName: "张总", text: "大家早上好，今天对齐一下德国订单"),
    ChatMessage(sender: .customer, senderName: "张总", text: "这批 500 套阀件能下周交货吗"),
    ChatMessage(sender: .me, text: "正在跟工厂核对排产"),
]
let r3 = store.ingest(peerName: "德国项目群", isGroup: true, visibleMessages: earlierPage)
check(r3.conversation.messages.count == 6 && r3.prependedCount == 1 && r3.conversation.messages.first?.text.contains("德国订单") == true, "prepends older group messages when user scrolls up")

// Re-viewing already stored window produces zero duplicates
let r4 = store.ingest(peerName: "德国项目群", isGroup: true, visibleMessages: page1)
check(r4.conversation.messages.count == 6 && r4.addedCount == 0 && r4.prependedCount == 0, "does not duplicate messages when re-viewing earlier window")

// Rolling summary persists across fresh store reload (simulating app restart)
store.updateRollingSummary(peerName: "德国项目群", summary: "张总催 500 套阀件下周交期；王工已发 M12 图纸；Alex 询 FOB 深圳单价。")
let reloadedStore = ConversationMemoryStore(directory: tmpDir)
let loaded = reloadedStore.load(peerName: "德国项目群")
check(loaded?.messages.count == 6 && loaded?.rollingSummary.contains("M12") == true, "persists full group timeline and rolling summary across restarts")

// 9. Stress test: 10 real messages scrolled up & down 12 times with edge-clipped fragments & OCR jitter -> MUST stay exactly 10 in exact order!
let stressStore = ConversationMemoryStore(directory: tmpDir)
let truth: [ChatMessage] = (1...10).map { i in
    ChatMessage(
        sender: i % 2 == 1 ? .customer : .me,
        senderName: i % 2 == 1 ? "Alex" : nil,
        text: "Message number \(i): confirming hydraulic valve SKU-882\(i) spec and delivery schedule."
    )
}
let baseTime = Date()
// Start viewing latest bottom 5 messages [6..10]
_ = stressStore.ingest(peerName: "Alex Stress", isGroup: false, visibleMessages: Array(truth[5...9]), now: baseTime)

// Scroll UP step-by-step with half-clipped top/bottom edge bubbles + minor OCR jitter
let windows: [(Range<Int>, Bool, Bool)] = [
    (4..<9, true, true),   // scroll up 1
    (3..<8, true, true),   // scroll up 2
    (1..<6, true, false),  // scroll up 4
    (0..<5, false, true),  // reached top [1..5]
    (2..<7, true, true),   // scroll back down
    (5..<10, true, false), // back to bottom [6..10]
    (3..<8, true, true),   // scroll up again
    (0..<5, false, true),  // scroll to top again
    (4..<9, true, true),   // scroll down again
    (5..<10, false, false) // settle at bottom
]

for (step, spec) in windows.enumerated() {
    var slice = Array(truth[spec.0])
    if spec.1, let first = slice.first {
        // Simulate top bubble clipped to its second half
        let half = String(first.text.suffix(first.text.count / 2))
        slice[0] = ChatMessage(sender: first.sender, senderName: first.senderName, text: half, isEdgeClipped: true)
    }
    if spec.2, let last = slice.last {
        // Simulate bottom bubble clipped to its first half
        let half = String(last.text.prefix(last.text.count / 2))
        slice[slice.count - 1] = ChatMessage(sender: last.sender, senderName: last.senderName, text: half, isEdgeClipped: true)
    }
    _ = stressStore.ingest(
        peerName: "Alex Stress",
        isGroup: false,
        visibleMessages: slice,
        now: baseTime.addingTimeInterval(Double(step + 1) * 1.5),
        allowUnanchoredAppend: false
    )
}

let finalStress = stressStore.load(peerName: "Alex Stress")!
check(finalStress.messages.count == 10, "10-message chat scrolled up & down 10+ times stays EXACTLY 10 messages (got \(finalStress.messages.count))")
let exactOrderOK = finalStress.messages.enumerated().allSatisfy { idx, msg in
    msg.text == truth[idx].text
}
check(exactOrderOK, "all 10 messages remain in exact chronological order 1..10 with complete unclipped text")

// 10. Sudden unanchored scroll jump to very old messages within 3 seconds MUST NOT append out-of-order to tail
let ancientJump = [
    ChatMessage(sender: .customer, senderName: "Alex", text: "Ancient message from last month about initial catalog."),
    ChatMessage(sender: .me, text: "Ancient reply sending PDF brochure from last month."),
]
let jumpRes = stressStore.ingest(
    peerName: "Alex Stress",
    isGroup: false,
    visibleMessages: ancientJump,
    now: baseTime.addingTimeInterval(18),
    allowUnanchoredAppend: false
)
check(jumpRes.skippedUnanchoredScroll && jumpRes.conversation.messages.count == 10, "rejects unanchored rapid scroll jump instead of appending old messages after new ones")

// 11. Wide header extraction accurately detects peer switch & ignores left search bar noise
let scanRect = CGRect(x: 0.14, y: 0.004, width: 0.72, height: 0.072)
let headerObsA: [OCRObservation] = [
    OCRObservation(text: "搜索", topLeftRect: CGRect(x: 0.02, y: 0.35, width: 0.06, height: 0.30)),
    OCRObservation(text: "母上大人", topLeftRect: CGRect(x: 0.15, y: 0.32, width: 0.12, height: 0.35)),
]
let peerA = ChatParser.extractHeaderPeer(observations: headerObsA, scanRect: scanRect, isStandalone: false)
check(peerA.title == "母上大人" && !peerA.isGroup && (peerA.inferredChatPaneMinX ?? 0) > 0.20, "extracts peer A from wide WeChat 4.2 header while ignoring search box")

let headerObsB: [OCRObservation] = [
    OCRObservation(text: "Carlab 工程群", topLeftRect: CGRect(x: 0.15, y: 0.32, width: 0.16, height: 0.35)),
    OCRObservation(text: "(18)", topLeftRect: CGRect(x: 0.32, y: 0.34, width: 0.05, height: 0.30)),
]
let peerB = ChatParser.extractHeaderPeer(observations: headerObsB, scanRect: scanRect, isStandalone: false)
check(peerB.title == "Carlab 工程群" && peerB.isGroup, "extracts switched group peer B and merges split member count")

// Switching chats keeps separate conversation memories strictly isolated
let isoA = stressStore.ingest(peerName: peerA.title, isGroup: peerA.isGroup, visibleMessages: [ChatMessage(sender: .customer, text: "吃面吗？")])
let isoB = stressStore.ingest(peerName: peerB.title, isGroup: peerB.isGroup, visibleMessages: [ChatMessage(sender: .customer, senderName: "吴偲涵", text: "图纸已更新")])
check(
    isoA.conversation.key != isoB.conversation.key &&
    stressStore.load(peerName: "母上大人")?.messages.count == 1 &&
    stressStore.load(peerName: "Carlab 工程群")?.messages.count == 1,
    "strictly isolates memories between different contacts/groups"
)

print("Summary: \(passed) passed, \(failed) failed")
if failed > 0 { exit(1) }
