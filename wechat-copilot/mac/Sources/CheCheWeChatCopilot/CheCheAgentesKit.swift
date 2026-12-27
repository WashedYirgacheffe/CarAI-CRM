import SwiftUI
import AppKit

// MARK: - 车车外贸 CRM (agentes) 原始色板与设计令牌（与 src/app/globals.css & engine.js 100% 对齐）

public enum CheCheTheme {
    // ── Light Tokens (src/app/globals.css :root) ──
    public static let bgLight = Color(hex: 0xFBFBFA)          // --bg 近白纸面
    public static let raisedLight = Color(hex: 0xFFFFFF)      // --raised 纯白卡片
    public static let sunkenLight = Color(hex: 0xF3F3F0)      // --sunken 凹陷底
    public static let sideLight = Color(hex: 0xF6F9FD)        // --side 侧边栏招牌冰蓝底
    public static let inkLight = Color(hex: 0x151514)         // --ink 主墨色
    public static let ink2Light = Color(hex: 0x2A2A28)        // --ink2
    public static let faintLight = Color(hex: 0x6F6F6A)       // --faint 次级说明
    public static let agentLight = Color(hex: 0x0063D1)       // --agent Agent 蓝
    public static let agent2Light = Color(hex: 0x8CC3FF)      // --mod-top 天蓝顶部
    public static let agentSoftLight = Color(hex: 0xE3EEFD)   // --agent-soft
    public static let avatarTileLight = Color(hex: 0xEBF3FE)  // .ac-avatar--framed
    public static let okLight = Color(hex: 0x12804A)          // --ok
    public static let okSoftLight = Color(hex: 0xDCF7E6)      // --ok-soft
    public static let warnLight = Color(hex: 0xB25E00)        // --warn
    public static let warnSoftLight = Color(hex: 0xFFEFD2)    // --warn-soft
    public static let dangerLight = Color(hex: 0xB42A20)      // --destructive
    public static let dangerSoftLight = Color(hex: 0xFDE4E4)  // --danger-soft

    // ── Dark Tokens (src/app/globals.css .dark) ──
    public static let bgDark = Color(hex: 0x0F0F0E)
    public static let raisedDark = Color(hex: 0x1C1C1B)
    public static let sunkenDark = Color(hex: 0x0A0A09)
    public static let sideDark = Color(hex: 0x0B0D11)
    public static let inkDark = Color(hex: 0xEFEFEC)
    public static let ink2Dark = Color(hex: 0xD6D6D2)
    public static let faintDark = Color(hex: 0x8F8F89)
    public static let agentDark = Color(hex: 0x5AA8FF)
    public static let agent2Dark = Color(hex: 0x8CC3FF)
    public static let agentSoftDark = Color(hex: 0x11253F)
    public static let avatarTileDark = Color(hex: 0x172538)
    public static let okDark = Color(hex: 0x5FD896)
    public static let okSoftDark = Color(hex: 0x10301E)
    public static let warnDark = Color(hex: 0xF5B04A)
    public static let warnSoftDark = Color(hex: 0x3A2A0C)
    public static let dangerDark = Color(hex: 0xF08A80)
    public static let dangerSoftDark = Color(hex: 0x3A1414)

    // ── 模块色（src/lib/module-color.ts + engine.js）──
    // wechat / whatsapp = green
    public static let wechatTop = Color(hex: 0x5FCF8B)
    public static let wechatBottom = Color(hex: 0x1F8A4C)
    // AI / dashboard / customers = sky
    public static let skyTop = Color(hex: 0x8CC3FF)
    public static let skyBottom = Color(hex: 0x0063D1)
    // memory / leads = amber
    public static let amberTop = Color(hex: 0xF3C25C)
    public static let amberBottom = Color(hex: 0xC07D0B)

    // ── 响应式颜色读取 ──
    public static func bg(_ s: ColorScheme) -> Color { s == .dark ? bgDark : bgLight }
    public static func raised(_ s: ColorScheme) -> Color { s == .dark ? raisedDark : raisedLight }
    public static func sunken(_ s: ColorScheme) -> Color { s == .dark ? sunkenDark : sunkenLight }
    public static func side(_ s: ColorScheme) -> Color { s == .dark ? sideDark : sideLight }
    public static func ink(_ s: ColorScheme) -> Color { s == .dark ? inkDark : inkLight }
    public static func ink2(_ s: ColorScheme) -> Color { s == .dark ? ink2Dark : ink2Light }
    public static func faint(_ s: ColorScheme) -> Color { s == .dark ? faintDark : faintLight }
    public static func agent(_ s: ColorScheme) -> Color { s == .dark ? agentDark : agentLight }
    public static func agentSoft(_ s: ColorScheme) -> Color { s == .dark ? agentSoftDark : agentSoftLight }
    public static func avatarTile(_ s: ColorScheme) -> Color { s == .dark ? avatarTileDark : avatarTileLight }
    public static func ok(_ s: ColorScheme) -> Color { s == .dark ? okDark : okLight }
    public static func okSoft(_ s: ColorScheme) -> Color { s == .dark ? okSoftDark : okSoftLight }
    public static func warn(_ s: ColorScheme) -> Color { s == .dark ? warnDark : warnLight }
    public static func warnSoft(_ s: ColorScheme) -> Color { s == .dark ? warnSoftDark : warnSoftLight }
    public static func danger(_ s: ColorScheme) -> Color { s == .dark ? dangerDark : dangerLight }
    public static func dangerSoft(_ s: ColorScheme) -> Color { s == .dark ? dangerSoftDark : dangerSoftLight }

    public static func line(_ s: ColorScheme) -> Color {
        s == .dark ? Color.white.opacity(0.10) : Color(hex: 0x171716).opacity(0.07)
    }

    public static func line2(_ s: ColorScheme) -> Color {
        s == .dark ? Color.white.opacity(0.16) : Color(hex: 0x171716).opacity(0.12)
    }

    public static func lineStrong(_ s: ColorScheme) -> Color {
        s == .dark ? Color(hex: 0x71716C) : Color(hex: 0x82827D).opacity(0.45)
    }
}

public extension Color {
    init(hex: UInt32, alpha: Double = 1.0) {
        let r = Double((hex >> 16) & 0xFF) / 255.0
        let g = Double((hex >> 8) & 0xFF) / 255.0
        let b = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: r, green: g, blue: b, opacity: alpha)
    }
}

// MARK: - 车车 CRM agentes 招牌「三圆角 + 左下切角」形状（BODY_RADIUS=0.29, BODY_CUT=0.054）

public struct AgentCutShape: Shape {
    public var mainRadiusFraction: CGFloat = 0.29
    public var cutRadiusFraction: CGFloat = 0.085

    public init(mainRadiusFraction: CGFloat = 0.29, cutRadiusFraction: CGFloat = 0.085) {
        self.mainRadiusFraction = mainRadiusFraction
        self.cutRadiusFraction = cutRadiusFraction
    }

    public func path(in rect: CGRect) -> Path {
        let side = min(rect.width, rect.height)
        let r = side * mainRadiusFraction
        let c = side * cutRadiusFraction
        var p = Path()
        p.move(to: CGPoint(x: rect.minX + r, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
        p.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.minY), tangent2End: CGPoint(x: rect.maxX, y: rect.minY + r), radius: r)
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
        p.addArc(tangent1End: CGPoint(x: rect.maxX, y: rect.maxY), tangent2End: CGPoint(x: rect.maxX - r, y: rect.maxY), radius: r)
        p.addLine(to: CGPoint(x: rect.minX + c, y: rect.maxY))
        p.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.maxY), tangent2End: CGPoint(x: rect.minX, y: rect.maxY - c), radius: c)
        p.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
        p.addArc(tangent1End: CGPoint(x: rect.minX, y: rect.minY), tangent2End: CGPoint(x: rect.minX + r, y: rect.minY), radius: r)
        p.closeSubpath()
        return p
    }
}

// MARK: - 车车 CRM 活体 AI 助手头像（完整还原 src/lib/agentes/agent/engine.js）

public enum CheCheAgentMood: Equatable {
    case idle
    case thinking
    case writing
}

public struct CheCheAgentAvatar: View {
    public let size: CGFloat
    public let mood: CheCheAgentMood
    public let isWeChatTint: Bool
    @Environment(\.colorScheme) private var scheme

    public init(size: CGFloat = 36, mood: CheCheAgentMood = .idle, isWeChatTint: Bool = false) {
        self.size = size
        self.mood = mood
        self.isWeChatTint = isWeChatTint
    }

    private var topColor: Color { isWeChatTint ? CheCheTheme.wechatTop : CheCheTheme.skyTop }
    private var bottomColor: Color { isWeChatTint ? CheCheTheme.wechatBottom : CheCheTheme.skyBottom }
    private var running: Bool { mood == .thinking || mood == .writing }

    public var body: some View {
        TimelineView(.animation(minimumInterval: running ? 0.08 : 0.25)) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate
            let bodySize = size * 0.68
            let blinkPhase = t.truncatingRemainder(dividingBy: 4.4)
            let isBlinking = mood == .idle && blinkPhase > 4.24
            let glanceX: CGFloat = mood == .thinking ? CGFloat(sin(t * 3.8)) * bodySize * 0.055 : 0
            let bobY: CGFloat = running ? CGFloat(sin(t * 4.2)) * 1.1 : 0

            ZStack {
                // .ac-avatar--framed 外框小方块（带顶部白色高光与微弱边框）
                RoundedRectangle(cornerRadius: size * 0.30, style: .continuous)
                    .fill(isWeChatTint ? CheCheTheme.okSoft(scheme).opacity(scheme == .dark ? 0.9 : 0.72) : CheCheTheme.avatarTile(scheme))
                    .overlay(
                        RoundedRectangle(cornerRadius: size * 0.30, style: .continuous)
                            .stroke(CheCheTheme.line(scheme), lineWidth: 1)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: size * 0.30, style: .continuous)
                            .stroke(
                                LinearGradient(
                                    colors: [Color.white.opacity(scheme == .dark ? 0.14 : 0.65), .clear],
                                    startPoint: .top,
                                    endPoint: .center
                                ),
                                lineWidth: 1
                            )
                    )

                // 运行中呼吸光环（.ac-avatar--running）
                if running {
                    let pulse = (t * 0.8).truncatingRemainder(dividingBy: 1.0)
                    RoundedRectangle(cornerRadius: size * 0.32, style: .continuous)
                        .stroke(bottomColor.opacity((1.0 - pulse) * 0.55), lineWidth: 1.8)
                        .scaleEffect(0.96 + pulse * 0.16)
                }

                // 助手本体（三圆角 + 左下切角 + 天蓝/翠绿渐变 + 白色胶囊双眸）
                ZStack {
                    AgentCutShape()
                        .fill(
                            LinearGradient(
                                colors: [topColor, bottomColor],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                        .shadow(color: bottomColor.opacity(0.28), radius: 3, x: 0, y: 1.5)

                    // 双眼：严格遵循 engine.js EYE_X = [0.375, 0.625]
                    Canvas { ctx, sz in
                        let w = sz.width
                        let h = sz.height
                        let eyeW: CGFloat
                        let eyeH: CGFloat
                        let cy: CGFloat

                        if mood == .writing {
                            eyeW = w * 0.16
                            eyeH = max(1.6, h * 0.085)
                            cy = h * 0.52
                        } else if isBlinking {
                            eyeW = w * 0.14
                            eyeH = max(1.5, h * 0.065)
                            cy = h * 0.48
                        } else {
                            eyeW = w * 0.105
                            eyeH = h * 0.28
                            cy = h * 0.465
                        }

                        for fx in [0.375, 0.625] as [CGFloat] {
                            let rect = CGRect(
                                x: w * fx - eyeW * 0.5 + glanceX,
                                y: cy - eyeH * 0.5,
                                width: eyeW,
                                height: eyeH
                            )
                            let path = Path(roundedRect: rect, cornerRadius: eyeW * 0.5)
                            ctx.fill(path, with: .color(.white))
                        }
                    }
                }
                .frame(width: bodySize, height: bodySize)
                .offset(y: bobY)
            }
        }
        .frame(width: size, height: size)
    }
}

// MARK: - 车车 CRM 像素轨道加载器（精确还原 src/components/agentes/pixel-spinner.tsx）

public struct CheChePixelSpinner: View {
    public let size: CGFloat
    public let tint: Color

    private let ring: [(Int, Int)] = [
        (0, 0), (1, 0), (2, 0),
        (2, 1), (2, 2), (1, 2),
        (0, 2), (0, 1),
    ]

    public init(size: CGFloat = 12, tint: Color = CheCheTheme.agentLight) {
        self.size = size
        self.tint = tint
    }

    public var body: some View {
        TimelineView(.periodic(from: .now, by: 0.11)) { timeline in
            let step = Int(timeline.date.timeIntervalSinceReferenceDate / 0.11) % 8
            Canvas { ctx, sz in
                let cell = sz.width / 3.0
                let gap = max(0.6, cell * 0.12)
                for (i, pos) in ring.enumerated() {
                    let dist = (step - i + 8) % 8
                    let opacity: Double
                    switch dist {
                    case 0: opacity = 1.0
                    case 1: opacity = 0.62
                    case 2: opacity = 0.38
                    default: opacity = 0.16
                    }
                    let rect = CGRect(
                        x: CGFloat(pos.0) * cell + gap * 0.5,
                        y: CGFloat(pos.1) * cell + gap * 0.5,
                        width: cell - gap,
                        height: cell - gap
                    )
                    ctx.fill(Path(rect), with: .color(tint.opacity(opacity)))
                }
            }
        }
        .frame(width: size, height: size)
    }
}

/// 车车 CRM 完成状态绿色小像素点（.ac-pixdone）
public struct CheChePixDot: View {
    public let color: Color
    public var size: CGFloat = 5

    public init(color: Color, size: CGFloat = 5) {
        self.color = color
        self.size = size
    }

    public var body: some View {
        Rectangle()
            .fill(color)
            .frame(width: size, height: size)
    }
}

// MARK: - 车车 CRM 招牌像素天空顶饰（Bayer 4×4 抖动天光，还原 src/components/agentes/sky.tsx HeaderSky）

public struct CheChePixelSky: View {
    public enum Tone { case sky, green }
    public let tone: Tone
    @Environment(\.colorScheme) private var scheme

    private static let bayer4: [Double] = [
        0, 8, 2, 10,
        12, 4, 14, 6,
        3, 11, 1, 9,
        15, 7, 13, 5,
    ].map { ($0 + 0.5) / 16.0 }

    public init(tone: Tone = .sky) {
        self.tone = tone
    }

    public var body: some View {
        Canvas { ctx, sz in
            let pixel: CGFloat = 3.5
            let cols = Int(ceil(sz.width / pixel))
            let rows = Int(ceil(sz.height / pixel))
            let accentTop: Color = tone == .green ? CheCheTheme.wechatTop : CheCheTheme.skyTop
            let accentBot: Color = tone == .green ? CheCheTheme.wechatBottom : CheCheTheme.skyBottom
            let maxAlpha: Double = scheme == .dark ? 0.34 : 0.42

            for r in 0..<rows {
                let v = Double(r) / Double(max(1, rows))
                // 底部柔和淡出进背景，不留硬边
                let foot = min(1.0, max(0.0, 1.35 * (1.0 - v)))
                for c in 0..<cols {
                    let u = Double(c) / Double(max(1, cols))
                    // 从右侧 26% 处向右上角温柔升起一片模块色天光
                    let s = max(0.0, (u - 0.24) / 0.76)
                    let smooth = s * s * (3.0 - 2.0 * s)
                    let intensity = smooth * foot
                    guard intensity > 0.04 else { continue }

                    let threshold = Self.bayer4[(r & 3) * 4 + (c & 3)]
                    let level = intensity * 3.2
                    let band = floor(level) + ((level - floor(level)) > threshold ? 1.0 : 0.0)
                    guard band > 0 else { continue }

                    let alpha = min(maxAlpha, (band / 4.0) * maxAlpha)
                    let color = band >= 3.0 ? accentBot : accentTop
                    let rect = CGRect(x: CGFloat(c) * pixel, y: CGFloat(r) * pixel, width: pixel, height: pixel)
                    ctx.fill(Path(rect), with: .color(color.opacity(alpha)))
                }
            }
        }
        .allowsHitTesting(false)
    }
}

// MARK: - 车车官方 CarAI 品牌图标（读取应用包内 public/brand/icon-512.png 实装素材）

public struct CheCheBrandMark: View {
    public let size: CGFloat

    public init(size: CGFloat = 24) {
        self.size = size
    }

    public var body: some View {
        Group {
            if let img = Self.cachedImage {
                Image(nsImage: img)
                    .resizable()
                    .interpolation(.high)
                    .aspectRatio(contentMode: .fit)
            } else {
                // 调试无 bundle 时回退到同源配色方块
                ZStack {
                    RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [Color(hex: 0x9D92FF), Color(hex: 0x6C5CE7), Color(hex: 0x4F6FF0)],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                    Text("C")
                        .font(.system(size: size * 0.56, weight: .bold, design: .rounded))
                        .foregroundStyle(.white)
                }
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.25, style: .continuous))
    }

    private static let cachedImage: NSImage? = {
        if let url = Bundle.main.url(forResource: "carai-mark", withExtension: "png"),
           let img = NSImage(contentsOf: url)
        {
            return img
        }
        return nil
    }()
}

// MARK: - 车车 CRM 模块色切角图块（.ac-tile）

public struct CheCheModuleTile: View {
    public let systemName: String
    public let topColor: Color
    public let bottomColor: Color
    public var size: CGFloat = 26

    public init(systemName: String, topColor: Color = CheCheTheme.wechatTop, bottomColor: Color = CheCheTheme.wechatBottom, size: CGFloat = 26) {
        self.systemName = systemName
        self.topColor = topColor
        self.bottomColor = bottomColor
        self.size = size
    }

    public var body: some View {
        ZStack {
            AgentCutShape()
                .fill(LinearGradient(colors: [topColor, bottomColor], startPoint: .topLeading, endPoint: .bottomTrailing))
                .overlay(
                    AgentCutShape()
                        .stroke(
                            LinearGradient(colors: [Color.white.opacity(0.38), .clear], startPoint: .top, endPoint: .center),
                            lineWidth: 1
                        )
                )
                .shadow(color: bottomColor.opacity(0.32), radius: 4, x: 0, y: 2)
            Image(systemName: systemName)
                .font(.system(size: size * 0.48, weight: .semibold))
                .foregroundStyle(.white)
        }
        .frame(width: size, height: size)
    }
}

// MARK: - 车车 CRM 标准按钮体系（对应 src/components/ui/button.tsx）

public struct CheCheButtonStyle: ButtonStyle {
    public enum Variant {
        case ink        // default：墨色主按钮（CRM 主操作）
        case brand      // brand：Agent 蓝实心按钮（AI 核心操作）
        case outline    // outline：白底发丝线次按钮
        case softBrand  // 浅 Agent 蓝柔和按钮
        case ghost      // 轻量文字/图标按钮
    }

    public let variant: Variant
    public let compact: Bool
    @Environment(\.colorScheme) private var scheme
    @State private var hovered = false

    public init(_ variant: Variant, compact: Bool = false) {
        self.variant = variant
        self.compact = compact
    }

    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, compact ? 9 : 12)
            .padding(.vertical, compact ? 5 : 7.5)
            .background(bg(pressed: configuration.isPressed))
            .foregroundStyle(fg)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(borderColor, lineWidth: variant == .outline ? 1 : 0)
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1.0)
            .animation(.easeOut(duration: 0.14), value: configuration.isPressed)
            .animation(.easeOut(duration: 0.14), value: hovered)
            .onHover { hovered = $0 }
    }

    private var fg: Color {
        switch variant {
        case .ink: return CheCheTheme.bg(scheme)
        case .brand: return .white
        case .outline, .ghost: return CheCheTheme.ink(scheme)
        case .softBrand: return CheCheTheme.agent(scheme)
        }
    }

    private func bg(pressed: Bool) -> Color {
        switch variant {
        case .ink:
            let base = CheCheTheme.ink(scheme)
            return pressed ? base.opacity(0.78) : (hovered ? base.opacity(0.86) : base)
        case .brand:
            let base = CheCheTheme.agent(scheme)
            return pressed ? base.opacity(0.82) : (hovered ? base.opacity(0.90) : base)
        case .outline:
            return pressed ? CheCheTheme.sunken(scheme) : (hovered ? CheCheTheme.sunken(scheme).opacity(0.8) : CheCheTheme.raised(scheme))
        case .softBrand:
            let base = CheCheTheme.agentSoft(scheme)
            return pressed ? base.opacity(0.75) : (hovered ? base.opacity(0.95) : base.opacity(0.82))
        case .ghost:
            return pressed ? CheCheTheme.sunken(scheme) : (hovered ? CheCheTheme.sunken(scheme).opacity(0.75) : .clear)
        }
    }

    private var borderColor: Color {
        hovered ? CheCheTheme.lineStrong(scheme) : CheCheTheme.line2(scheme)
    }
}
