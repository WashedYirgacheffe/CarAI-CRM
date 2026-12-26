// 全自动更新引擎（Mac & Windows 双端全自动覆盖安装，不依赖 Mac 公证签名）：
// 1) 手动点「检查更新」立刻弹出独立小窗口显示「正在检查…」
// 2) 发现新版本后自动关闭主窗口，小窗口展示实时进度条与「正在下载」
// 3) 下载中断/失败时提供「重新下载」和「退出」两个按钮
// 4) 下载完成经 SHA-512 校验后全自动覆盖安装并自动重启新版：
//    - macOS：ditto 解压新版 .app → 后台脚本等待旧进程退出 → 覆盖原 .app + xattr -cr → 自动重启
//    - Windows：NSIS /S 静默覆盖安装并自动拉起新版
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, ipcMain } from "electron";

const execFileAsync = promisify(execFile);
const EVERY_MS = 4 * 60 * 60_000;

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

/** 解析 latest-mac.yml / latest.yml，选出当前系统与架构对应的安装包 */
function parseReleaseYml(raw) {
  const version = /^version:\s*(\S+)/m.exec(raw)?.[1]?.trim() || "";
  if (!version) return null;

  const blocks = raw.split(/\n\s*-\s+url:\s*/).slice(1);
  const items = blocks.map((b) => {
    const url = (b.split(/\r?\n/)[0] || "").trim();
    const sha512 = /^\s*sha512:\s*(\S+)/m.exec(b)?.[1]?.trim() || "";
    const size = Number(/^\s*size:\s*(\d+)/m.exec(b)?.[1] || 0);
    return { url, sha512, size };
  });

  if (process.platform === "darwin") {
    const archTag = process.arch === "arm64" ? "-arm64-" : "-x64-";
    const picked =
      items.find((i) => i.url.includes(archTag) && i.url.endsWith(".zip")) ||
      items.find((i) => i.url.endsWith(".zip")) ||
      items[0];
    return picked ? { version, ...picked } : null;
  }

  const picked = items.find((i) => i.url.endsWith(".exe")) || items[0];
  return picked ? { version, ...picked } : null;
}

/** 根据 process.execPath 定位当前运行的 macOS .app 包路径 */
function resolveCurrentMacAppPath() {
  const idx = process.execPath.indexOf(".app/Contents/");
  if (idx > 0) return process.execPath.slice(0, idx + 4);
  if (fs.existsSync("/Applications/车车 CRM.app")) return "/Applications/车车 CRM.app";
  return null;
}

/** 独立更新小弹窗 HTML（零外部依赖，支持进度条、重新下载与退出按钮） */
function buildUpdaterHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>车车 CRM 更新</title>
<style>
  * { box-sizing: border-box; user-select: none; -webkit-user-select: none; }
  html, body {
    margin: 0; padding: 0; width: 100%; height: 100%;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #ffffff; color: #18181b;
    overflow: hidden;
  }
  .wrap {
    display: flex; flex-direction: column; justify-content: space-between;
    height: 100%; padding: 22px 24px 20px;
  }
  .head { display: flex; align-items: center; gap: 12px; }
  .icon {
    width: 36px; height: 36px; border-radius: 10px;
    background: #ecfdf5; color: #059669;
    display: flex; align-items: center; justify-content: center;
    flex-shrink: 0; font-size: 18px; font-weight: 700;
  }
  .icon.err { background: #fef2f2; color: #dc2626; }
  .title { font-size: 15px; font-weight: 600; line-height: 1.3; }
  .sub { font-size: 12px; color: #71717a; margin-top: 3px; line-height: 1.4; word-break: break-word; }
  .mid { margin: 14px 0 10px; }
  .bar-track {
    width: 100%; height: 8px; border-radius: 999px;
    background: #f4f4f5; overflow: hidden;
  }
  .bar-fill {
    height: 100%; width: 0%; border-radius: 999px;
    background: linear-gradient(90deg, #10b981, #059669);
    transition: width 0.2s ease;
  }
  .bar-fill.indet {
    width: 38%;
    animation: slide 1.15s ease-in-out infinite;
  }
  @keyframes slide {
    0% { transform: translateX(-110%); }
    100% { transform: translateX(280%); }
  }
  .meta {
    display: flex; justify-content: space-between; align-items: center;
    margin-top: 8px; font-size: 11px; color: #71717a;
    font-variant-numeric: tabular-nums;
  }
  .actions {
    display: flex; justify-content: flex-end; gap: 8px;
    margin-top: 6px; min-height: 32px;
  }
  button {
    appearance: none; border: 0; border-radius: 8px;
    padding: 0 14px; height: 32px; font-size: 12px; font-weight: 500;
    cursor: pointer; transition: opacity .15s, background .15s;
  }
  button:active { opacity: 0.82; }
  .btn-primary { background: #059669; color: #ffffff; }
  .btn-primary:hover { background: #047857; }
  .btn-ghost { background: #f4f4f5; color: #3f3f46; }
  .btn-ghost:hover { background: #e4e4e7; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <div id="icon" class="icon">↓</div>
    <div style="min-width:0;flex:1">
      <div id="title" class="title">正在检查更新…</div>
      <div id="sub" class="sub">正在连接服务器获取最新版本信息</div>
    </div>
  </div>
  <div class="mid">
    <div id="track" class="bar-track">
      <div id="fill" class="bar-fill indet"></div>
    </div>
    <div id="meta" class="meta">
      <span id="metaLeft">请稍候…</span>
      <span id="metaRight"></span>
    </div>
  </div>
  <div id="actions" class="actions"></div>
</div>
<script>
  const api = window.updaterApi;
  const $ = (id) => document.getElementById(id);

  function fmtMb(bytes) {
    if (!bytes || bytes <= 0) return "0 MB";
    return (bytes / 1048576).toFixed(1) + " MB";
  }

  function render(s) {
    const icon = $("icon");
    const title = $("title");
    const sub = $("sub");
    const track = $("track");
    const fill = $("fill");
    const metaLeft = $("metaLeft");
    const metaRight = $("metaRight");
    const actions = $("actions");

    icon.className = "icon" + (s.status === "error" ? " err" : "");
    actions.innerHTML = "";

    if (s.status === "checking") {
      icon.textContent = "↻";
      title.textContent = "正在检查更新…";
      sub.textContent = "当前版本 v" + (s.currentVersion || "") + "，正在查询最新版本";
      track.classList.remove("hidden");
      fill.className = "bar-fill indet";
      fill.style.width = "";
      metaLeft.textContent = "请稍候…";
      metaRight.textContent = "";
    } else if (s.status === "up-to-date") {
      icon.textContent = "✓";
      title.textContent = "已是最新版本";
      sub.textContent = "当前版本 v" + (s.currentVersion || "") + " 已经是最新版本，无需更新。";
      track.classList.add("hidden");
      metaLeft.textContent = "";
      metaRight.textContent = "";
      const btn = document.createElement("button");
      btn.className = "btn-primary";
      btn.textContent = "知道了";
      btn.onclick = () => api.action("close");
      actions.appendChild(btn);
    } else if (s.status === "downloading") {
      icon.textContent = "↓";
      title.textContent = "正在下载新版本 v" + (s.version || "");
      sub.textContent = "下载完成后将自动覆盖安装并重启，请保持网络连接";
      track.classList.remove("hidden");
      fill.className = "bar-fill";
      const pct = Math.max(0, Math.min(100, Number(s.progress || 0)));
      fill.style.width = pct + "%";
      metaLeft.textContent = s.totalBytes
        ? fmtMb(s.receivedBytes) + " / " + fmtMb(s.totalBytes) + (s.speedText ? " · " + s.speedText : "")
        : "正在下载…";
      metaRight.textContent = pct + "%";
    } else if (s.status === "installing") {
      icon.textContent = "⚙";
      title.textContent = "正在自动更新安装…";
      sub.textContent = "新版本 v" + (s.version || "") + " 下载完成，正在覆盖安装并即将自动重启";
      track.classList.remove("hidden");
      fill.className = "bar-fill indet";
      fill.style.width = "";
      metaLeft.textContent = "请勿手动关闭电脑…";
      metaRight.textContent = "100%";
    } else if (s.status === "error") {
      icon.textContent = "!";
      title.textContent = s.stage === "download" ? "下载中断" : "检查更新失败";
      sub.textContent = s.error || "网络连接异常，请重试";
      track.classList.add("hidden");
      metaLeft.textContent = "";
      metaRight.textContent = "";

      const quitBtn = document.createElement("button");
      quitBtn.className = "btn-ghost";
      quitBtn.textContent = "退出";
      quitBtn.onclick = () => api.action("quit");
      actions.appendChild(quitBtn);

      const retryBtn = document.createElement("button");
      retryBtn.className = "btn-primary";
      retryBtn.textContent = s.stage === "download" ? "重新下载" : "重试检查";
      retryBtn.onclick = () => api.action("retry");
      actions.appendChild(retryBtn);
    }
  }

  api.onState((s) => render(s));
  api.ready();
</script>
</body>
</html>`;
}

export function startUpdater({ crmUrl, onChange, onHideMainWindow, onQuitForUpdate }) {
  const currentVersion = app.getVersion();
  const state = {
    status: "idle", // idle | checking | up-to-date | available | downloading | installing | error
    version: "",
    currentVersion,
    progress: 0,
    receivedBytes: 0,
    totalBytes: 0,
    speedText: "",
    error: "",
    stage: "check",
  };

  let popup = null;
  let activeAbort = null;
  let busy = false;
  let lastRelease = null;

  const pushPopup = () => {
    if (popup && !popup.isDestroyed()) {
      try {
        popup.webContents.send("updater:state", { ...state });
      } catch {
        /* ignore */
      }
    }
  };

  const set = (patch) => {
    Object.assign(state, patch);
    onChange?.({ ...state });
    pushPopup();
  };

  const closePopup = () => {
    if (popup && !popup.isDestroyed()) {
      try {
        popup.destroy();
      } catch {
        /* ignore */
      }
    }
    popup = null;
  };

  const ensurePopup = () => {
    if (popup && !popup.isDestroyed()) {
      popup.show();
      popup.focus();
      pushPopup();
      return popup;
    }
    popup = new BrowserWindow({
      width: 420,
      height: 224,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      center: true,
      title: "车车 CRM 更新",
      autoHideMenuBar: true,
      backgroundColor: "#ffffff",
      webPreferences: {
        preload: path.join(import.meta.dirname, "updater-preload.cjs"),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    popup.on("close", (e) => {
      // 下载或安装进行中禁止误关闭，避免中断覆盖安装
      if (state.status === "downloading" || state.status === "installing") {
        e.preventDefault();
        return;
      }
      popup = null;
    });
    const html = buildUpdaterHtml();
    void popup.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return popup;
  };

  ipcMain.removeAllListeners("updater:ready");
  ipcMain.removeAllListeners("updater:action");
  ipcMain.on("updater:ready", () => pushPopup());
  ipcMain.on("updater:action", (_e, action) => {
    if (action === "close") {
      closePopup();
    } else if (action === "quit") {
      if (activeAbort) {
        try {
          activeAbort.abort();
        } catch {
          /* ignore */
        }
      }
      closePopup();
      onQuitForUpdate?.();
    } else if (action === "retry") {
      if (lastRelease && state.stage === "download") {
        void downloadAndInstall(lastRelease);
      } else {
        void check({ interactive: true });
      }
    }
  });

  async function fetchLatestManifest() {
    // Electron 32.x（macOS 10.15–12 兼容版）走独立的 latest-mac-legacy.yml，避免误升级到要求 macOS 13+ 的标准版
    const electronMajor = Number.parseInt(String(process.versions.electron || "").split(".")[0] || "0", 10);
    const isLegacyMac = process.platform === "darwin" && electronMajor > 0 && electronMajor < 40;
    const ymlName = process.platform === "darwin" ? (isLegacyMac ? "latest-mac-legacy.yml" : "latest-mac.yml") : "latest.yml";
    const url = `${crmUrl}/api/desktop/update/${ymlName}?t=${Date.now()}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`服务器返回 HTTP ${res.status}`);
    const text = await res.text();
    const rel = parseReleaseYml(text);
    if (!rel) throw new Error("更新清单格式无效");
    return rel;
  }

  async function installDownloadedPackage(filePath, rel) {
    set({ status: "installing", version: rel.version, progress: 100, error: "" });

    if (process.platform === "darwin") {
      const targetApp = resolveCurrentMacAppPath();
      if (!targetApp) {
        throw new Error("未找到当前应用程序路径，请前往官网下载最新版覆盖安装");
      }
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheche-update-extract-"));
      await execFileAsync("ditto", ["-xk", filePath, workDir], { timeout: 120_000 });
      const entries = fs.readdirSync(workDir);
      const appName = entries.find((e) => e.endsWith(".app"));
      if (!appName) throw new Error("更新包内未找到应用程序");
      const newAppPath = path.join(workDir, appName);

      // 脱离父进程的后台替换脚本：等待旧进程完全退出 → 原子覆盖 .app → 清除隔离属性 → 自动重启新版
      const scriptPath = path.join(os.tmpdir(), `cheche-install-${Date.now()}.sh`);
      const script = `#!/bin/bash
OLD_PID=${process.pid}
TARGET_APP=${JSON.stringify(targetApp)}
NEW_APP=${JSON.stringify(newAppPath)}
WORK_DIR=${JSON.stringify(workDir)}
ZIP_FILE=${JSON.stringify(filePath)}

for i in $(seq 1 100); do
  if ! kill -0 "$OLD_PID" 2>/dev/null; then
    break
  fi
  sleep 0.2
done

BACKUP_APP="\${TARGET_APP}.bak.$$"
rm -rf "$BACKUP_APP"
if [ -d "$TARGET_APP" ]; then
  if ! mv "$TARGET_APP" "$BACKUP_APP"; then
    open -n "$TARGET_APP" 2>/dev/null || true
    rm -rf "$WORK_DIR" "$ZIP_FILE" "$0" 2>/dev/null || true
    exit 1
  fi
fi
if ditto "$NEW_APP" "$TARGET_APP"; then
  rm -rf "$BACKUP_APP"
else
  rm -rf "$TARGET_APP"
  [ -d "$BACKUP_APP" ] && mv "$BACKUP_APP" "$TARGET_APP"
  open -n "$TARGET_APP" 2>/dev/null || true
  rm -rf "$WORK_DIR" "$ZIP_FILE" "$0" 2>/dev/null || true
  exit 1
fi

xattr -cr "$TARGET_APP" 2>/dev/null || true
open -n "$TARGET_APP"
rm -rf "$WORK_DIR" "$ZIP_FILE" "$0" 2>/dev/null || true
`;
      fs.writeFileSync(scriptPath, script, { mode: 0o755 });
      const child = spawn("/bin/bash", [scriptPath], {
        detached: true,
        stdio: "ignore",
      });
      child.unref();
      setTimeout(() => onQuitForUpdate?.(), 300);
      return;
    }

    if (process.platform === "win32") {
      // NSIS /S 静默安装会跳过 Finish 页，借助后台 cmd 串联安装并在装完后自动拉起新版应用
      const batPath = path.join(os.tmpdir(), `cheche-install-${Date.now()}.cmd`);
      const esc = (s) => String(s).replace(/"/g, '""');
      const bat = `@echo off\r\n"${esc(filePath)}" /S\r\nstart "" "${esc(process.execPath)}"\r\ndel "%~f0"\r\n`;
      fs.writeFileSync(batPath, bat, "utf8");
      const child = spawn("cmd.exe", ["/c", batPath], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
      setTimeout(() => onQuitForUpdate?.(), 400);
      return;
    }

    throw new Error(`暂不支持当前系统 (${process.platform}) 自动覆盖安装`);
  }

  async function downloadAndInstall(rel) {
    if (busy) return;
    busy = true;
    lastRelease = rel;

    // 发现新版本开始下载时，关闭（隐藏）主窗口，仅保留独立更新小弹窗
    onHideMainWindow?.();
    ensurePopup();
    set({
      status: "downloading",
      stage: "download",
      version: rel.version,
      progress: 0,
      receivedBytes: 0,
      totalBytes: rel.size || 0,
      speedText: "",
      error: "",
    });

    const controller = new AbortController();
    activeAbort = controller;
    const dlDir = path.join(os.tmpdir(), "cheche-crm-updates");
    fs.mkdirSync(dlDir, { recursive: true });
    const destPath = path.join(dlDir, path.basename(rel.url));
    const tmpPath = `${destPath}.part`;

    let ws = null;
    try {
      const downloadUrl = `${crmUrl}/api/desktop/update/${encodeURIComponent(rel.url)}`;
      const res = await fetch(downloadUrl, { signal: controller.signal });
      if (!res.ok || !res.body) {
        throw new Error(`下载失败（HTTP ${res.status}）`);
      }
      const totalBytes = Number(res.headers.get("content-length") || rel.size || 0);
      const hash = crypto.createHash("sha512");
      ws = fs.createWriteStream(tmpPath);

      const reader = res.body.getReader();
      let receivedBytes = 0;
      let lastTickAt = Date.now();
      let lastTickBytes = 0;

      // 30 秒无任何数据流入视为网络中断
      while (true) {
        const chunkPromise = reader.read();
        const timeoutPromise = new Promise((_, reject) => {
          const t = setTimeout(() => reject(new Error("下载连接超时，网络已中断")), 30_000);
          chunkPromise.finally(() => clearTimeout(t));
        });
        const { done, value } = await Promise.race([chunkPromise, timeoutPromise]);
        if (done) break;
        const buf = Buffer.from(value);
        hash.update(buf);
        if (!ws.write(buf)) {
          await new Promise((resolve, reject) => {
            ws.once("drain", resolve);
            ws.once("error", reject);
          });
        }
        receivedBytes += buf.length;
        const now = Date.now();
        if (now - lastTickAt >= 200 || (totalBytes > 0 && receivedBytes >= totalBytes)) {
          const dt = Math.max(0.05, (now - lastTickAt) / 1000);
          const bps = (receivedBytes - lastTickBytes) / dt;
          const speedText = bps >= 1048576 ? `${(bps / 1048576).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`;
          const progress = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 0;
          set({
            status: "downloading",
            stage: "download",
            version: rel.version,
            progress,
            receivedBytes,
            totalBytes,
            speedText,
            error: "",
          });
          lastTickAt = now;
          lastTickBytes = receivedBytes;
        }
      }

      await new Promise((resolve, reject) => {
        ws.end((err) => (err ? reject(err) : resolve()));
      });
      ws = null;

      if (!rel.sha512) {
        throw new Error("更新清单缺少 SHA-512 校验值，已拒绝安装");
      }
      const actualSha512 = hash.digest("base64");
      if (actualSha512 !== rel.sha512) {
        throw new Error("安装包完整性校验失败，请重新下载");
      }

      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      fs.renameSync(tmpPath, destPath);

      await installDownloadedPackage(destPath, rel);
    } catch (e) {
      if (ws) {
        try {
          ws.destroy();
        } catch {
          /* ignore */
        }
      }
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        /* ignore */
      }
      const msg = e instanceof Error ? e.message : String(e);
      set({
        status: "error",
        stage: "download",
        error: /abort/i.test(msg) ? "下载已中断" : msg.slice(0, 120),
      });
    } finally {
      activeAbort = null;
      busy = false;
    }
  }

  async function check({ interactive = false } = {}) {
    if (busy) {
      if (interactive) ensurePopup();
      return;
    }
    if (!app.isPackaged && !interactive) return;

    if (interactive) {
      ensurePopup();
      set({ status: "checking", stage: "check", error: "", progress: 0 });
    }

    try {
      const rel = await fetchLatestManifest();
      const hasNew = compareSemver(rel.version, currentVersion) > 0;
      if (!hasNew) {
        lastRelease = null;
        if (interactive) {
          set({ status: "up-to-date", version: currentVersion, error: "" });
        } else {
          set({ status: "idle", version: "", error: "" });
        }
        return;
      }

      lastRelease = rel;
      if (interactive) {
        if (!app.isPackaged) {
          set({
            status: "error",
            stage: "check",
            error: `发现新版本 v${rel.version}（当前为开发运行模式，请在打包安装版中执行覆盖更新）`,
          });
          return;
        }
        await downloadAndInstall(rel);
      } else {
        // 后台静默检查发现新版本：更新菜单栏提示，等待用户点击确认后再关闭主窗口更新
        set({ status: "available", version: rel.version, error: "" });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (interactive) {
        set({ status: "error", stage: "check", error: msg.slice(0, 120) });
      } else {
        set({ status: "idle", error: "" });
      }
    }
  }

  setTimeout(() => void check({ interactive: false }), 15_000);
  setInterval(() => void check({ interactive: false }), EVERY_MS).unref();

  return {
    state,
    check: (opts) => void check({ interactive: true, ...(opts || {}) }),
    install: () => {
      if (lastRelease) void downloadAndInstall(lastRelease);
      else void check({ interactive: true });
    },
  };
}
