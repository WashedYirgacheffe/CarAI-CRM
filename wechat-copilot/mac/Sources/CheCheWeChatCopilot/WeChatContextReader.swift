import Foundation
import CoreGraphics
import ScreenCaptureKit
import Vision
import CheCheWeChatCopilotCore

public enum CaptureError: LocalizedError, Sendable {
    case permissionDenied
    case windowUnavailable
    case captureFailed(String)

    public var errorDescription: String? {
        switch self {
        case .permissionDenied:
            return "尚未授予「屏幕录制」权限，无法读取微信聊天上下文"
        case .windowUnavailable:
            return "未检测到打开的微信聊天窗口"
        case .captureFailed(let msg):
            return "抓取微信画面失败：\(msg)"
        }
    }
}

public struct CaptureOutcome: Sendable {
    public let context: CapturedChatContext?
    public let layout: DetectedWeChatLayout
    public let unchanged: Bool
}

/// 微信 4.x / 3.x 实时上下文读取引擎：
/// 1) ScreenCaptureKit 单窗口只读截屏（不截取悬浮窗本身、零侵入、零封号风险）
/// 2) 48x48 低功耗像素指纹变化检测（聊天画面未变化时 0 OCR、0 AI 开销）
/// 3) 自动探测微信左侧会话栏与底部输入栏分割线
/// 4) Apple Vision 原生高精度中英多语种 OCR + 微信绿气泡背景像素采样区分「我方 / 客户」
public actor WeChatContextReader {
    private var lastFrameFingerprint: [UInt8]?
    private var lastWindowID: CGWindowID = 0
    private var lastLayout: DetectedWeChatLayout?

    public init() {}

    public func resetCache() {
        lastFrameFingerprint = nil
        lastWindowID = 0
        lastLayout = nil
    }

    public func captureContext(
        for window: WeChatWindowSnapshot,
        forceOCR: Bool = false
    ) async throws -> CaptureOutcome {
        guard CGPreflightScreenCaptureAccess() else {
            throw CaptureError.permissionDenied
        }

        let cgImage = try await captureSingleWindowImage(windowID: window.windowID, fallbackSize: window.quartzFrame.size)
        var layout = detectLayout(in: cgImage, windowPointSize: window.quartzFrame.size)

        // 低功耗像素变化检测：覆盖宽幅顶栏 + 消息历史区（确保切换对话瞬间就能感知到顶栏变化！）
        let watchRect = CGRect(
            x: layout.isStandaloneChatWindow ? 0.0 : 0.16,
            y: 0.0,
            width: layout.isStandaloneChatWindow ? 1.0 : 0.84,
            height: layout.composerMinY
        )
        let fingerprint = computeFingerprint(image: cgImage, normalizedROI: watchRect)

        if !forceOCR,
           window.windowID == lastWindowID,
           let prev = lastFrameFingerprint,
           !hasSignificantPixelChange(prev: prev, curr: fingerprint)
        {
            self.lastLayout = layout
            return CaptureOutcome(context: nil, layout: layout, unchanged: true)
        }

        // 滚动防抖：画面刚发生变动时等待 280ms 复核，避免抓取滚动中途的模糊残帧导致碎片消息
        var settledImage = cgImage
        var settledFingerprint = fingerprint
        if !forceOCR {
            try? await Task.sleep(nanoseconds: 280_000_000)
            if let retryImg = try? await captureSingleWindowImage(windowID: window.windowID, fallbackSize: window.quartzFrame.size) {
                let retryFp = computeFingerprint(image: retryImg, normalizedROI: watchRect)
                if hasSignificantPixelChange(prev: fingerprint, curr: retryFp) {
                    // 用户仍在持续滚轮滚动中：等下一轮稳定后再做 OCR，绝不录半截滚动帧
                    lastFrameFingerprint = retryFp
                    lastWindowID = window.windowID
                    self.lastLayout = layout
                    return CaptureOutcome(context: nil, layout: layout, unchanged: true)
                }
                settledImage = retryImg
                settledFingerprint = retryFp
                layout = detectLayout(in: retryImg, windowPointSize: window.quartzFrame.size)
            }
        }

        lastWindowID = window.windowID
        lastFrameFingerprint = settledFingerprint

        // 1. 宽幅顶部标题栏 OCR：覆盖微信 4.x 任意侧栏宽度，精准拿到联系人/群聊名并校准 chatPaneMinX
        let wideHeaderRect = layout.wideHeaderScanRectNormalized
        var peerTitle = ""
        var isGroup = false
        if let headerImage = crop(image: settledImage, normalizedTopLeftRect: wideHeaderRect) {
            let headerObs = try recognizeText(in: headerImage, sampleBubbleColor: false)
            let extracted = ChatParser.extractHeaderPeer(
                observations: headerObs,
                scanRect: wideHeaderRect,
                isStandalone: layout.isStandaloneChatWindow
            )
            peerTitle = extracted.title
            isGroup = extracted.isGroup
            if let inferredX = extracted.inferredChatPaneMinX {
                layout = DetectedWeChatLayout(
                    isStandaloneChatWindow: layout.isStandaloneChatWindow,
                    chatPaneMinX: inferredX,
                    headerMaxY: layout.headerMaxY,
                    composerMinY: layout.composerMinY
                )
            }
        }

        // 若宽幅顶栏仍未读到（例如独立弹窗），仅在窗口标题不是泛称「微信」时兜底
        if peerTitle.isEmpty {
            let fallbackTitle = ChatParser.cleanPeerTitle(window.title)
            peerTitle = fallbackTitle.title
            isGroup = fallbackTitle.isGroup
        }

        self.lastLayout = layout

        // 2. 识别聊天消息区气泡（含边缘截断标记与绿气泡像素采样）
        let messagesImage = crop(image: settledImage, normalizedTopLeftRect: layout.messagesRectNormalized)
        let messageObs: [OCRObservation]
        if let messagesImage {
            messageObs = try recognizeText(in: messagesImage, sampleBubbleColor: true)
        } else {
            messageObs = []
        }

        let messages = ChatParser.buildConversation(
            observations: messageObs,
            peerName: peerTitle,
            isGroup: isGroup
        )
        let digest = ChatParser.conversationDigest(peerName: peerTitle, messages: messages)

        let ctx = CapturedChatContext(
            peerName: peerTitle,
            isGroup: isGroup,
            messages: messages,
            digest: digest,
            capturedAt: Date(),
            source: .screenOCR,
            chatPaneMinXFraction: layout.chatPaneMinX,
            composerMinYFraction: layout.composerMinY
        )
        return CaptureOutcome(context: ctx, layout: layout, unchanged: false)
    }

    // MARK: - ScreenCaptureKit 精准单窗口捕获

    private func captureSingleWindowImage(windowID: CGWindowID, fallbackSize: CGSize) async throws -> CGImage {
        let content: SCShareableContent
        do {
            content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        } catch {
            throw CaptureError.captureFailed(error.localizedDescription)
        }

        guard let targetWindow = content.windows.first(where: { $0.windowID == windowID }) else {
            throw CaptureError.windowUnavailable
        }

        let filter = SCContentFilter(desktopIndependentWindow: targetWindow)
        let cfg = SCStreamConfiguration()
        // 保持 2x 清晰度以保证中英小字 OCR 精准，但限制最大宽 2200px 控制耗时 <80ms
        let baseW = max(targetWindow.frame.width, fallbackSize.width)
        let baseH = max(targetWindow.frame.height, fallbackSize.height)
        let scale = min(2.0, 2200.0 / max(baseW, 1.0))
        cfg.width = max(320, Int((baseW * scale).rounded()))
        cfg.height = max(300, Int((baseH * scale).rounded()))
        cfg.showsCursor = false
        cfg.scalesToFit = true
        cfg.ignoreShadowsSingleWindow = true

        do {
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
        } catch {
            throw CaptureError.captureFailed(error.localizedDescription)
        }
    }

    // MARK: - Apple Vision OCR + 气泡背景色采样

    private func recognizeText(in image: CGImage, sampleBubbleColor: Bool) throws -> [OCRObservation] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.minimumTextHeight = 0.011
        request.automaticallyDetectsLanguage = true

        let preferredLangs = ["zh-Hans", "en-US", "zh-Hant", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "ru-RU"]
        if let supported = try? request.supportedRecognitionLanguages() {
            let valid = preferredLangs.filter { supported.contains($0) }
            if !valid.isEmpty {
                request.recognitionLanguages = valid
            }
        }

        let handler = VNImageRequestHandler(cgImage: image, options: [:])
        try handler.perform([request])

        guard let results = request.results, !results.isEmpty else {
            return []
        }

        let rgbaBuffer = sampleBubbleColor ? extractRGBABuffer(from: image) : nil

        return results.compactMap { obs in
            guard let candidate = obs.topCandidates(1).first else { return nil }
            let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }

            // Vision boundingBox 是左下角原点归一化，转换为左上角原点归一化
            let vb = obs.boundingBox
            let topLeft = CGRect(
                x: vb.origin.x,
                y: max(0, 1.0 - vb.origin.y - vb.height),
                width: vb.width,
                height: vb.height
            )

            let rgb: RGBSample? = rgbaBuffer.flatMap { buf in
                sampleBubbleBackgroundColor(buffer: buf, topLeftNormalized: topLeft)
            }

            return OCRObservation(
                text: text,
                topLeftRect: topLeft,
                confidence: candidate.confidence,
                bubbleRGB: rgb
            )
        }
    }

    // MARK: - 微信 4.x / 3.x 分栏自动探测（竖直会话分割线 & 水平输入栏分割线）

    private func detectLayout(in image: CGImage, windowPointSize: CGSize) -> DetectedWeChatLayout {
        let fallback = ChatParser.defaultLayout(forWindowSize: windowPointSize)
        guard !fallback.isStandaloneChatWindow else { return fallback }

        // 缩放到 240x180 灰度图快速扫描分割线（耗时 < 2ms）
        let sw = 240
        let sh = 180
        guard let gray = renderGrayscale(image: image, width: sw, height: sh) else {
            return fallback
        }

        // 1. 探测左侧会话列表与右侧聊天区之间的竖直分割线（x ∈ [16%, 45%]）
        // 微信 4.2 宽屏时会话栏约占 20%~24%，且仅此分割线会从顶部标题栏一直贯通到底部输入栏（不被聊天区图片干扰）
        let xStart = Int(Double(sw) * 0.16)
        let xEnd = Int(Double(sw) * 0.45)
        let yTop = Int(Double(sh) * 0.04)
        let yBot = Int(Double(sh) * 0.96)
        let sampleRows = max(1, yBot - yTop)

        var bestSplitX = fallback.chatPaneMinX
        var bestVerticalScore: Double = 0

        for x in xStart..<xEnd {
            var uniformCount = 0
            var edgeSum: Double = 0
            let refVal = Int(gray[(yTop + 8) * sw + x])
            for y in yTop..<yBot {
                let idx = y * sw + x
                let cur = Int(gray[idx])
                let left = Int(gray[idx - 1])
                let right = Int(gray[idx + 1])
                if abs(cur - refVal) <= 12 {
                    uniformCount += 1
                }
                edgeSum += Double(abs(right - left))
            }
            let uniformity = Double(uniformCount) / Double(sampleRows)
            let avgEdge = edgeSum / Double(sampleRows)
            // 优先匹配贴近标准宽度（20%~34%）且上下完全贯通的真实分栏线
            let normX = CGFloat(x) / CGFloat(sw)
            let proximityBonus = (normX >= 0.18 && normX <= 0.36) ? 1.25 : 0.85
            let score = uniformity * min(avgEdge, 24.0) * proximityBonus
            if uniformity > 0.78 && avgEdge >= 1.5 && score > bestVerticalScore {
                bestVerticalScore = score
                bestSplitX = normX
            }
        }

        // 2. 探测聊天历史与底部输入区之间的水平分割线（收紧到 y ∈ [72%, 90%]，避免被消息气泡横线干扰）
        let paneXStart = min(sw - 10, Int(Double(bestSplitX) * Double(sw)) + 6)
        let paneXEnd = sw - 6
        let paneCols = max(1, paneXEnd - paneXStart)
        let hyStart = Int(Double(sh) * 0.72)
        let hyEnd = Int(Double(sh) * 0.90)

        var bestComposerY = fallback.composerMinY
        var bestHorizScore: Double = 0

        for y in hyStart..<hyEnd {
            var uniformCount = 0
            var diffSum: Double = 0
            let ref = Int(gray[y * sw + paneXStart])
            for x in paneXStart..<paneXEnd {
                let cur = Int(gray[y * sw + x])
                let above = Int(gray[(y - 1) * sw + x])
                let below = Int(gray[(y + 1) * sw + x])
                if abs(cur - ref) <= 8 {
                    uniformCount += 1
                }
                let localDiff = max(abs(cur - above), abs(cur - below))
                diffSum += Double(localDiff)
            }
            let uniformity = Double(uniformCount) / Double(paneCols)
            let avgDiff = diffSum / Double(paneCols)
            let score = uniformity * min(avgDiff, 24.0)
            if uniformity > 0.84 && avgDiff >= 2.0 && score > bestHorizScore {
                bestHorizScore = score
                bestComposerY = CGFloat(y) / CGFloat(sh)
            }
        }

        return DetectedWeChatLayout(
            isStandaloneChatWindow: false,
            chatPaneMinX: bestSplitX,
            headerMaxY: fallback.headerMaxY,
            composerMinY: bestComposerY
        )
    }

    // MARK: - 像素工具（裁切、指纹、RGBA 气泡色采样）

    private func crop(image: CGImage, normalizedTopLeftRect rect: CGRect) -> CGImage? {
        let w = CGFloat(image.width)
        let h = CGFloat(image.height)
        let pixelRect = CGRect(
            x: max(0, (rect.origin.x * w).rounded(.down)),
            y: max(0, (rect.origin.y * h).rounded(.down)),
            width: min(w, (rect.width * w).rounded(.up)),
            height: min(h, (rect.height * h).rounded(.up))
        ).intersection(CGRect(x: 0, y: 0, width: w, height: h))
        guard pixelRect.width >= 20, pixelRect.height >= 20 else { return nil }
        return image.cropping(to: pixelRect)
    }

    private func computeFingerprint(image: CGImage, normalizedROI: CGRect) -> [UInt8] {
        let target = crop(image: image, normalizedTopLeftRect: normalizedROI) ?? image
        return renderGrayscale(image: target, width: 48, height: 48) ?? []
    }

    private func hasSignificantPixelChange(prev: [UInt8], curr: [UInt8]) -> Bool {
        guard prev.count == curr.count, !prev.isEmpty else { return true }
        var diffSum = 0
        var changedPixels = 0
        for i in 0..<prev.count {
            let d = abs(Int(prev[i]) - Int(curr[i]))
            diffSum += d
            if d > 10 { changedPixels += 1 }
        }
        let mae = Double(diffSum) / Double(prev.count)
        let changedRatio = Double(changedPixels) / Double(prev.count)
        return mae > 1.8 || changedRatio > 0.015
    }

    private func renderGrayscale(image: CGImage, width: Int, height: Int) -> [UInt8]? {
        var bytes = [UInt8](repeating: 0, count: width * height)
        let colorSpace = CGColorSpaceCreateDeviceGray()
        guard let ctx = CGContext(
            data: &bytes,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ) else { return nil }
        ctx.interpolationQuality = .low
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return bytes
    }

    private struct RGBABuffer {
        let width: Int
        let height: Int
        let bytes: [UInt8]
    }

    private func extractRGBABuffer(from image: CGImage) -> RGBABuffer? {
        // 降采样到最长边 900px 采样气泡色足够精准且内存/CPU 极低
        let maxDim: CGFloat = 900
        let scale = min(1.0, maxDim / CGFloat(max(image.width, image.height)))
        let w = max(16, Int((CGFloat(image.width) * scale).rounded()))
        let h = max(16, Int((CGFloat(image.height) * scale).rounded()))
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        guard let ctx = CGContext(
            data: &bytes,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: w * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else { return nil }
        ctx.interpolationQuality = .low
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return RGBABuffer(width: w, height: h, bytes: bytes)
    }

    /// 在 OCR 文字框外侧一圈采样气泡底色（避开文字笔画），返回最具代表性的背景像素色
    private func sampleBubbleBackgroundColor(buffer: RGBABuffer, topLeftNormalized rect: CGRect) -> RGBSample? {
        let w = buffer.width
        let h = buffer.height
        let x0 = Int((rect.minX * CGFloat(w)).rounded())
        let x1 = Int((rect.maxX * CGFloat(w)).rounded())
        let y0 = Int((rect.minY * CGFloat(h)).rounded())
        let y1 = Int((rect.maxY * CGFloat(h)).rounded())
        let midY = (y0 + y1) / 2
        let padX = max(4, min(12, (y1 - y0) / 3))
        let padY = max(3, min(8, (y1 - y0) / 4))

        // 采样点：文字框左外侧、右外侧、上外侧、下外侧（均仍在气泡内部 padding 区域）
        let candidatePoints: [(Int, Int)] = [
            (x0 - padX, midY),
            (x1 + padX, midY),
            ((x0 + x1) / 2, y0 - padY),
            ((x0 + x1) / 2, y1 + padY),
            (x0 + (x1 - x0) / 4, y0 - padY),
            (x0 + (x1 - x0) * 3 / 4, y1 + padY),
        ]

        var samples: [RGBSample] = []
        for (px, py) in candidatePoints {
            guard px >= 0, px < w, py >= 0, py < h else { continue }
            let offset = (py * w + px) * 4
            let r = Double(buffer.bytes[offset])
            let g = Double(buffer.bytes[offset + 1])
            let b = Double(buffer.bytes[offset + 2])
            samples.append(RGBSample(r: r, g: g, b: b))
        }

        guard !samples.isEmpty else { return nil }

        // 只要周围气泡内有 >=2 个点明确命中微信绿，直接返回最典型的绿色像素（抗锯齿与多行气泡高度鲁棒）
        let greenHits = samples.filter { ChatParser.isWeChatGreenBubble($0) }
        if greenHits.count >= 2 {
            let avgR = greenHits.map(\.r).reduce(0, +) / Double(greenHits.count)
            let avgG = greenHits.map(\.g).reduce(0, +) / Double(greenHits.count)
            let avgB = greenHits.map(\.b).reduce(0, +) / Double(greenHits.count)
            return RGBSample(r: avgR, g: avgG, b: avgB)
        }

        // 否则返回整体平均背景色
        let avgR = samples.map(\.r).reduce(0, +) / Double(samples.count)
        let avgG = samples.map(\.g).reduce(0, +) / Double(samples.count)
        let avgB = samples.map(\.b).reduce(0, +) / Double(samples.count)
        return RGBSample(r: avgR, g: avgG, b: avgB)
    }
}
