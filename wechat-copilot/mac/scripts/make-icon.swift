#!/usr/bin/env swift
import AppKit
import CoreGraphics

// 生成简洁克制的 macOS 应用图标 AppIcon.icns（暖墨底 + 极简白与深钴蓝对话翼标，零紫调、零噪点）
guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: make-icon.swift <output.icns>\n", stderr)
    exit(1)
}

let outputICNS = CommandLine.arguments[1]
let tmpIconset = (NSTemporaryDirectory() as NSString).appendingPathComponent("CheCheCopilot-\(UUID().uuidString).iconset")
try FileManager.default.createDirectory(atPath: tmpIconset, withIntermediateDirectories: true)

func renderIcon(px: Int) -> Data {
    let size = CGSize(width: px, height: px)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let ctx = CGContext(
        data: nil,
        width: px,
        height: px,
        bitsPerComponent: 8,
        bytesPerRow: px * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!

    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)

    let pad = CGFloat(px) * 0.08
    let box = CGRect(x: pad, y: pad, width: CGFloat(px) - pad * 2, height: CGFloat(px) - pad * 2)
    let radius = box.width * 0.225

    // 1. 暖墨底色 (#151514) 连续圆角卡片
    let bgPath = CGPath(roundedRect: box, cornerWidth: radius, cornerHeight: radius, transform: nil)
    ctx.addPath(bgPath)
    ctx.setFillColor(CGColor(red: 0.082, green: 0.082, blue: 0.078, alpha: 1.0))
    ctx.fillPath()

    // 极细 1px 顶部高光描边
    ctx.addPath(bgPath)
    ctx.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.14))
    ctx.setLineWidth(max(1.0, CGFloat(px) * 0.008))
    ctx.strokePath()

    // 2. 极简几何对话主块（白色实心 + 右侧深钴蓝副驾竖条）
    let s = box.width
    let ox = box.minX
    let oy = box.minY

    let leftBubble = CGRect(x: ox + s * 0.18, y: oy + s * 0.24, width: s * 0.44, height: s * 0.52)
    let leftPath = CGPath(roundedRect: leftBubble, cornerWidth: s * 0.10, cornerHeight: s * 0.10, transform: nil)
    ctx.addPath(leftPath)
    ctx.setFillColor(CGColor(red: 0.98, green: 0.98, blue: 0.97, alpha: 1.0))
    ctx.fillPath()

    // 右侧贴边钴蓝副驾条 (#0063D1) —— 直接视觉化「贴着微信右侧的 AI 副驾」
    let sidePanel = CGRect(x: ox + s * 0.67, y: oy + s * 0.24, width: s * 0.15, height: s * 0.52)
    let sidePath = CGPath(roundedRect: sidePanel, cornerWidth: s * 0.07, cornerHeight: s * 0.07, transform: nil)
    ctx.addPath(sidePath)
    ctx.setFillColor(CGColor(red: 0.0, green: 0.388, blue: 0.820, alpha: 1.0))
    ctx.fillPath()

    // 左侧气泡内两条极简深色文字横线
    let lineColor = CGColor(red: 0.082, green: 0.082, blue: 0.078, alpha: 0.85)
    let l1 = CGRect(x: leftBubble.minX + s * 0.08, y: leftBubble.minY + s * 0.30, width: s * 0.28, height: s * 0.055)
    let l2 = CGRect(x: leftBubble.minX + s * 0.08, y: leftBubble.minY + s * 0.18, width: s * 0.19, height: s * 0.055)
    ctx.addPath(CGPath(roundedRect: l1, cornerWidth: s * 0.025, cornerHeight: s * 0.025, transform: nil))
    ctx.addPath(CGPath(roundedRect: l2, cornerWidth: s * 0.025, cornerHeight: s * 0.025, transform: nil))
    ctx.setFillColor(lineColor)
    ctx.fillPath()

    let cgImg = ctx.makeImage()!
    let rep = NSBitmapImageRep(cgImage: cgImg)
    rep.size = size
    return rep.representation(using: .png, properties: [:])!
}

let specs: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

for (name, px) in specs {
    let data = renderIcon(px: px)
    let dst = (tmpIconset as NSString).appendingPathComponent(name)
    try data.write(to: URL(fileURLWithPath: dst))
}

let proc = Process()
proc.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
proc.arguments = ["-c", "icns", tmpIconset, "-o", outputICNS]
try proc.run()
proc.waitUntilExit()
try? FileManager.default.removeItem(atPath: tmpIconset)

if proc.terminationStatus != 0 {
    fputs("iconutil failed with status \(proc.terminationStatus)\n", stderr)
    exit(1)
}
