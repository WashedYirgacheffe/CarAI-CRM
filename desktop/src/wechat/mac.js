// macOS 平台微信 4.x / 3.x 本地桥接适配器（支持 4.x xwechat_files 探测、权限检测、防串框一键上屏）
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { clipboard, shell, systemPreferences } from "electron";

const execFileAsync = promisify(execFile);

function isRawWxid(v) {
  return typeof v === "string" && /^wxid_[a-z0-9_-]{4,}$/i.test(v.trim());
}

/** 读取已安装的 /Applications/WeChat.app 版本号 */
async function readWechatAppVersion() {
  const plistPath = "/Applications/WeChat.app/Contents/Info.plist";
  if (!fs.existsSync(plistPath)) return null;
  try {
    const { stdout } = await execFileAsync("defaults", ["read", plistPath, "CFBundleShortVersionString"], { timeout: 3000 });
    const ver = stdout.trim();
    return ver || null;
  } catch {
    return null;
  }
}

/** 检测 Xcode Command Line Tools (lldb / codesign) 是否已真实安装 */
async function checkXcodeCliInstalled() {
  try {
    const { stdout } = await execFileAsync("xcode-select", ["-p"], { timeout: 3000 });
    const devDir = stdout.trim();
    if (!devDir || !fs.existsSync(devDir)) return false;
    return fs.existsSync("/usr/bin/lldb") && fs.existsSync("/usr/bin/codesign");
  } catch {
    return false;
  }
}

/** 检测 macOS SIP 状态 */
async function checkSipEnabled() {
  try {
    const { stdout } = await execFileAsync("csrutil", ["status"], { timeout: 3000 });
    return !/disabled/i.test(stdout);
  } catch {
    return true;
  }
}

/** 检测进程列表 */
async function detectWechatProcesses() {
  const pids = [];
  let processName = null;
  for (const name of ["WeChat", "Weixin"]) {
    try {
      const { stdout } = await execFileAsync("pgrep", ["-x", name], { timeout: 3000 });
      const ids = stdout
        .split(/\r?\n/)
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (ids.length > 0) {
        if (!processName) processName = name;
        for (const id of ids) {
          if (!pids.includes(id)) pids.push(id);
        }
      }
    } catch {
      /* 未运行 */
    }
  }
  return { processName, pid: pids[0] || null, pids };
}

/** 扫描 macOS 微信 4.x xwechat_files 根目录下活跃账号 */
function findActiveV4AccountDir(rootDir) {
  if (!rootDir) return { active: null, permissionDenied: false };
  try {
    if (!fs.existsSync(rootDir)) return { active: null, permissionDenied: false };
    const entries = fs.readdirSync(rootDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    const candidates = [];
    for (const d of entries) {
      if (/^(all_users|All Users|Applet|WMPF|Backup|Temp)$/i.test(d.name)) continue;
      const full = path.join(rootDir, d.name);
      const v4Db = path.join(full, "db_storage");
      if (fs.existsSync(v4Db)) {
        let mtime = 0;
        try {
          mtime = fs.statSync(v4Db).mtimeMs;
          // 优先按 message/session 修改时间排序，准确命中最近活跃账号
          for (const sub of ["session", "message", "contact"]) {
            const subDir = path.join(v4Db, sub);
            if (fs.existsSync(subDir)) {
              const sm = fs.statSync(subDir).mtimeMs;
              if (sm > mtime) mtime = sm;
            }
          }
        } catch {
          /* ignore */
        }
        candidates.push({ accountDir: full, dbRoot: v4Db, wxVersion: 4, wxid: d.name, mtime });
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    return { active: candidates[0] || null, permissionDenied: false };
  } catch (err) {
    const code = err && typeof err === "object" ? err.code : "";
    if (code === "EPERM" || code === "EACCES") {
      return { active: null, permissionDenied: true };
    }
    return { active: null, permissionDenied: false };
  }
}

/** 兼容探测 macOS 微信 3.x 数据目录 */
function findActiveV3AccountDir(v3Root) {
  if (!v3Root) return { active: null, permissionDenied: false };
  try {
    if (!fs.existsSync(v3Root)) return { active: null, permissionDenied: false };
    const versions = fs
      .readdirSync(v3Root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^2\.0b4\./i.test(d.name));
    const candidates = [];
    for (const v of versions) {
      const vDir = path.join(v3Root, v.name);
      for (const acc of fs.readdirSync(vDir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
        if (!/^[0-9a-f]{32}$/i.test(acc.name)) continue;
        const msgDir = path.join(vDir, acc.name, "Message");
        if (fs.existsSync(msgDir)) {
          const mtime = fs.statSync(msgDir).mtimeMs;
          candidates.push({
            accountDir: path.join(vDir, acc.name),
            dbRoot: msgDir,
            wxVersion: 3,
            wxid: acc.name,
            mtime,
          });
        }
      }
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    return { active: candidates[0] || null, permissionDenied: false };
  } catch (err) {
    const code = err && typeof err === "object" ? err.code : "";
    if (code === "EPERM" || code === "EACCES") {
      return { active: null, permissionDenied: true };
    }
    return { active: null, permissionDenied: false };
  }
}

/** 打开 macOS 系统设置隐私面板（fullDisk | accessibility） */
export async function openSystemSettings(pane = "fullDisk") {
  const url =
    pane === "accessibility"
      ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
      : "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";
  try {
    await shell.openExternal(url);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export async function detectWechat() {
  const home = os.homedir();
  const containerBase = path.join(home, "Library", "Containers", "com.tencent.xinWeChat", "Data");
  const v4Root = path.join(containerBase, "Documents", "xwechat_files");
  const v3Root = path.join(containerBase, "Library", "Application Support", "com.tencent.xinWeChat");

  const [wxVersionString, proc, xcodeCliInstalled, sipEnabled] = await Promise.all([
    readWechatAppVersion(),
    detectWechatProcesses(),
    checkXcodeCliInstalled(),
    checkSipEnabled(),
  ]);

  const appInstalled = fs.existsSync("/Applications/WeChat.app");
  const v4 = findActiveV4AccountDir(v4Root);
  const v3 = !v4.active ? findActiveV3AccountDir(v3Root) : { active: null, permissionDenied: false };

  const active = v4.active || v3.active || null;
  const permissionDenied = v4.permissionDenied || v3.permissionDenied;

  // 若能实际读到容器目录或未触发 EPERM，即视为具备磁盘访问权限
  let fullDiskAccess = !permissionDenied;
  if (fullDiskAccess && active?.dbRoot) {
    try {
      fs.readdirSync(active.dbRoot);
    } catch (err) {
      if (err && (err.code === "EPERM" || err.code === "EACCES")) {
        fullDiskAccess = false;
      }
    }
  }

  let accessibilityGranted = false;
  try {
    accessibilityGranted = !!systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    accessibilityGranted = false;
  }

  const majorFromStr = wxVersionString ? Number(wxVersionString.split(".")[0]) : null;
  const wxVersion = active?.wxVersion || (Number.isFinite(majorFromStr) ? majorFromStr : null);
  const dataDir = active?.accountDir || (fs.existsSync(v4Root) ? v4Root : fs.existsSync(v3Root) ? v3Root : null);

  return {
    platform: "darwin",
    wechatInstalled: appInstalled || !!dataDir || !!proc.processName,
    wechatRunning: !!proc.processName,
    processName: proc.processName,
    pid: proc.pid,
    pids: proc.pids,
    wxVersion,
    wxVersionString,
    wxid: active?.wxid || null,
    dataDir,
    dbRoot: active?.dbRoot || null,
    fullDiskAccess,
    accessibilityGranted,
    xcodeCliInstalled,
    sipEnabled,
  };
}

/**
 * macOS 半自动一键上屏（防串框优化）：
 * 1) 绝不拿原始 wxid_xxx 去搜（微信搜索框搜不到原始 wxid，会导致焦点留在搜索框）
 * 2) 写入正文到剪贴板并唤起微信
 * 3) 若用户已授予 macOS 辅助功能权限，尝试 Cmd+F 定位并 Cmd+V 粘贴（绝不按最终 Return）
 * 4) 未授权限时优雅降级为「已复制并唤起微信，请按 Cmd+V 粘贴后回车」
 */
export async function stageSend({ searchKey, text, autoLocate }) {
  const body = String(text || "");
  if (!body.trim()) return { ok: false, error: "发送内容为空" };

  clipboard.writeText(body);
  const rawKey = autoLocate && searchKey ? String(searchKey).trim() : "";
  const skippedRawWxid = isRawWxid(rawKey);
  const key = skippedRawWxid ? "" : rawKey;

  try {
    await execFileAsync("osascript", ["-e", 'tell application "WeChat" to activate'], { timeout: 5000 });
  } catch {
    return {
      ok: true,
      mode: "clipboard_only",
      hint: "正文已复制到剪贴板，请手动打开微信后按 Cmd+V 粘贴发送",
    };
  }

  try {
    if (key) {
      clipboard.writeText(key);
      await execFileAsync(
        "osascript",
        [
          "-e",
          `tell application "System Events"
            delay 0.25
            keystroke "f" using command down
            delay 0.25
            keystroke "a" using command down
            delay 0.08
            key code 51
            delay 0.08
            keystroke "v" using command down
            delay 0.65
            key code 36
          end tell`,
        ],
        { timeout: 8000 },
      );
      clipboard.writeText(body);
      await execFileAsync(
        "osascript",
        [
          "-e",
          `tell application "System Events"
            delay 0.3
            keystroke "v" using command down
          end tell`,
        ],
        { timeout: 5000 },
      );
      return {
        ok: true,
        mode: "located_and_pasted",
        hint: `已定位「${key}」并粘贴到微信输入框，请核对对方头像后按 Return 发送`,
      };
    }

    await execFileAsync(
      "osascript",
      [
        "-e",
        `tell application "System Events"
          delay 0.25
          keystroke "v" using command down
        end tell`,
      ],
      { timeout: 5000 },
    );
    return {
      ok: true,
      mode: "pasted",
      hint: skippedRawWxid
        ? "已唤起微信并粘贴到当前输入框（该联系人暂无备注/昵称，请核对当前会话后按 Return 发送）"
        : "已唤起微信并粘贴到当前输入框，请核对联系人后按 Return 发送",
    };
  } catch {
    clipboard.writeText(body);
    return {
      ok: true,
      mode: "clipboard_activated",
      hint: "已唤起微信并复制正文，请按 Cmd+V 粘贴后回车（在系统设置 → 隐私与安全性 → 辅助功能 中授予车车 CRM 权限即可自动定位粘贴）",
    };
  }
}
