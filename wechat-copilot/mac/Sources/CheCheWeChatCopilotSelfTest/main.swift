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

print("Summary: \(passed) passed, \(failed) failed")
if failed > 0 { exit(1) }
