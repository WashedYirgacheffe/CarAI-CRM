// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "CheCheWeChatCopilot",
    defaultLocalization: "zh-Hans",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "CheCheWeChatCopilotCore",
            targets: ["CheCheWeChatCopilotCore"]
        ),
        .executable(
            name: "CheCheWeChatCopilot",
            targets: ["CheCheWeChatCopilot"]
        ),
        .executable(
            name: "CheCheWeChatCopilotSelfTest",
            targets: ["CheCheWeChatCopilotSelfTest"]
        ),
    ],
    targets: [
        .target(
            name: "CheCheWeChatCopilotCore",
            path: "Sources/CheCheWeChatCopilotCore",
            swiftSettings: [
                .swiftLanguageMode(.v5),
            ]
        ),
        .executableTarget(
            name: "CheCheWeChatCopilot",
            dependencies: ["CheCheWeChatCopilotCore"],
            path: "Sources/CheCheWeChatCopilot",
            swiftSettings: [
                .swiftLanguageMode(.v5),
            ],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("Vision"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("Carbon"),
                .linkedFramework("Security"),
            ]
        ),
        .executableTarget(
            name: "CheCheWeChatCopilotSelfTest",
            dependencies: ["CheCheWeChatCopilotCore"],
            path: "Sources/CheCheWeChatCopilotSelfTest",
            swiftSettings: [
                .swiftLanguageMode(.v5),
            ]
        ),
    ]
)
