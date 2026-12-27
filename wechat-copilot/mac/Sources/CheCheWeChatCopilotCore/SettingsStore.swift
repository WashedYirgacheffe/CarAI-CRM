import Foundation
import Combine

public final class SettingsStore: ObservableObject {
    private let defaults: UserDefaults
    private let keychain: KeychainStore

    private enum Keys {
        static let mode = "copilot.mode"
        static let crmBaseURL = "copilot.crmBaseURL"
        static let crmTokenAccount = "crm_access_token"
        static let directBaseURL = "copilot.directBaseURL"
        static let directModel = "copilot.directModel"
        static let directKeyAccount = "direct_ai_api_key"
        static let autoSuggest = "copilot.autoSuggest"
        static let autoSyncMemoryToCRM = "copilot.autoSyncMemoryToCRM"
        static let autoEnterOnApply = "copilot.autoEnterOnApply"
        static let restoreClipboard = "copilot.restoreClipboard"
        static let autoHideWhenInactive = "copilot.autoHideWhenInactive"
        static let dockSide = "copilot.dockSide"
        static let panelWidth = "copilot.panelWidth"
        static let defaultTone = "copilot.defaultTone"
        static let replyLanguage = "copilot.replyLanguage"
        static let pollIntervalSec = "copilot.pollIntervalSec"
        static let salesPersonName = "copilot.salesPersonName"
        static let companyProfile = "copilot.companyProfile"
    }

    @Published public var mode: ConnectionMode {
        didSet { defaults.set(mode.rawValue, forKey: Keys.mode) }
    }
    @Published public var crmBaseURL: String {
        didSet { defaults.set(crmBaseURL, forKey: Keys.crmBaseURL) }
    }
    @Published public var crmToken: String {
        didSet { keychain.save(crmToken, account: Keys.crmTokenAccount) }
    }
    @Published public var directBaseURL: String {
        didSet { defaults.set(directBaseURL, forKey: Keys.directBaseURL) }
    }
    @Published public var directModel: String {
        didSet { defaults.set(directModel, forKey: Keys.directModel) }
    }
    @Published public var directAPIKey: String {
        didSet { keychain.save(directAPIKey, account: Keys.directKeyAccount) }
    }
    @Published public var autoSuggest: Bool {
        didSet { defaults.set(autoSuggest, forKey: Keys.autoSuggest) }
    }
    @Published public var autoSyncMemoryToCRM: Bool {
        didSet { defaults.set(autoSyncMemoryToCRM, forKey: Keys.autoSyncMemoryToCRM) }
    }
    @Published public var autoEnterOnApply: Bool {
        didSet { defaults.set(autoEnterOnApply, forKey: Keys.autoEnterOnApply) }
    }
    @Published public var restoreClipboard: Bool {
        didSet { defaults.set(restoreClipboard, forKey: Keys.restoreClipboard) }
    }
    @Published public var autoHideWhenInactive: Bool {
        didSet { defaults.set(autoHideWhenInactive, forKey: Keys.autoHideWhenInactive) }
    }
    @Published public var dockSide: DockSide {
        didSet { defaults.set(dockSide.rawValue, forKey: Keys.dockSide) }
    }
    @Published public var panelWidth: Double {
        didSet { defaults.set(panelWidth, forKey: Keys.panelWidth) }
    }
    @Published public var defaultTone: ReplyTone {
        didSet { defaults.set(defaultTone.rawValue, forKey: Keys.defaultTone) }
    }
    @Published public var replyLanguage: ReplyLanguageOption {
        didSet { defaults.set(replyLanguage.rawValue, forKey: Keys.replyLanguage) }
    }
    @Published public var pollIntervalSec: Double {
        didSet { defaults.set(pollIntervalSec, forKey: Keys.pollIntervalSec) }
    }
    @Published public var salesPersonName: String {
        didSet { defaults.set(salesPersonName, forKey: Keys.salesPersonName) }
    }
    @Published public var companyProfile: String {
        didSet { defaults.set(companyProfile, forKey: Keys.companyProfile) }
    }

    public init(defaults: UserDefaults = .standard, keychain: KeychainStore = KeychainStore()) {
        self.defaults = defaults
        self.keychain = keychain

        self.mode = ConnectionMode(rawValue: defaults.string(forKey: Keys.mode) ?? "") ?? .crm
        self.crmBaseURL = defaults.string(forKey: Keys.crmBaseURL) ?? "http://localhost:3000"
        self.crmToken = keychain.read(account: Keys.crmTokenAccount)
        self.directBaseURL = defaults.string(forKey: Keys.directBaseURL) ?? "https://api.deepseek.com"
        self.directModel = defaults.string(forKey: Keys.directModel) ?? "deepseek-chat"
        self.directAPIKey = keychain.read(account: Keys.directKeyAccount)
        self.autoSuggest = defaults.object(forKey: Keys.autoSuggest) as? Bool ?? true
        self.autoSyncMemoryToCRM = defaults.object(forKey: Keys.autoSyncMemoryToCRM) as? Bool ?? false
        self.autoEnterOnApply = defaults.object(forKey: Keys.autoEnterOnApply) as? Bool ?? false
        self.restoreClipboard = defaults.object(forKey: Keys.restoreClipboard) as? Bool ?? true
        self.autoHideWhenInactive = defaults.object(forKey: Keys.autoHideWhenInactive) as? Bool ?? false
        self.dockSide = DockSide(rawValue: defaults.string(forKey: Keys.dockSide) ?? "") ?? .right
        let storedWidth = defaults.double(forKey: Keys.panelWidth)
        self.panelWidth = storedWidth >= 300 && storedWidth <= 460 ? storedWidth : 348
        self.defaultTone = ReplyTone(rawValue: defaults.string(forKey: Keys.defaultTone) ?? "") ?? .balanced
        self.replyLanguage = ReplyLanguageOption(rawValue: defaults.string(forKey: Keys.replyLanguage) ?? "") ?? .auto
        let storedPoll = defaults.double(forKey: Keys.pollIntervalSec)
        self.pollIntervalSec = storedPoll >= 0.8 && storedPoll <= 10 ? storedPoll : 1.5
        self.salesPersonName = defaults.string(forKey: Keys.salesPersonName) ?? ""
        self.companyProfile = defaults.string(forKey: Keys.companyProfile) ?? ""

        // 若本机已通过 carcrm CLI 登录过，首次启动自动复用其 CRM 地址与令牌，零手动配置
        if self.crmToken.isEmpty, let cli = Self.readLocalCarcrmConfig() {
            if let u = cli.url, !u.isEmpty { self.crmBaseURL = u }
            if let t = cli.token, !t.isEmpty { self.crmToken = t }
        }
    }

    public struct LocalCarcrmConfig: Sendable {
        public let url: String?
        public let token: String?
    }

    /// 读取 ~/.carcrm/config.json（如本机用过 carcrm login，可一键直接复用）
    public static func readLocalCarcrmConfig() -> LocalCarcrmConfig? {
        let path = (NSHomeDirectory() as NSString).appendingPathComponent(".carcrm/config.json")
        guard let data = FileManager.default.contents(atPath: path),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        let url = (obj["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let token = (obj["token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        if (url ?? "").isEmpty && (token ?? "").isEmpty { return nil }
        return LocalCarcrmConfig(url: url, token: token)
    }

    @discardableResult
    public func importFromLocalCarcrm() -> Bool {
        guard let cli = Self.readLocalCarcrmConfig() else { return false }
        if let u = cli.url, !u.isEmpty { self.crmBaseURL = u }
        if let t = cli.token, !t.isEmpty { self.crmToken = t }
        self.mode = .crm
        return !(cli.token ?? "").isEmpty
    }

    public var normalizedCrmBaseURL: String {
        crmBaseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    public var normalizedDirectBaseURL: String {
        directBaseURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    public var isConfigured: Bool {
        switch mode {
        case .crm:
            return !normalizedCrmBaseURL.isEmpty && !crmToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .directAI:
            return !normalizedDirectBaseURL.isEmpty && !directAPIKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }
}
