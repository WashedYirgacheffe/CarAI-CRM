"use client";

import { useSyncExternalStore } from "react";
import { ArrowUpRight, Globe, Laptop, Monitor, Server, ShieldCheck, Smartphone, Terminal } from "lucide-react";
import type { DesktopReleases } from "@/server/desktop-releases";

const noopSubscribe = () => () => {};
function detectOs(): "win" | "mac" | "other" {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Macintosh|Mac OS X/i.test(ua)) return "mac";
  if (/Windows/i.test(ua)) return "win";
  return "other";
}

export function DownloadSection({ releases, crmUrl }: { releases: DesktopReleases; crmUrl: string }) {
  const os = useSyncExternalStore(noopSubscribe, detectOs, () => "win" as const);

  const winVer = releases.win.version ? `v${releases.win.version}` : "最新版";
  const macVer = releases.macArm64.version ? `v${releases.macArm64.version}` : "最新版";
  const macLegacyVer = releases.macLegacyX64.version ? `v${releases.macLegacyX64.version}` : macVer;

  const bottomRows = [
    {
      key: "pwa",
      title: "手机移动版 (PWA)",
      meta: "iOS 14.5+ Safari 与 Android Chrome 添加到主屏幕",
      desc: "外出跑展会、拜访客户时随时查档案、回 WhatsApp、用 AI 助手语音查报价并快速批审批。",
      icon: Smartphone,
      href: `${crmUrl}/login`,
      cta: "手机浏览器打开",
    },
    {
      key: "chatlog",
      title: "微信 4.0 本地只读配套",
      meta: "配合桌面版 · 本机 127.0.0.1:5030 只读直连",
      desc: "内置白名单同步引擎，开启本机只读服务后每 20 秒自动增量入库并回执发送状态。",
      icon: Terminal,
      href: `${crmUrl}/wechat`,
      cta: "打开微信同步设置",
    },
    {
      key: "docker",
      title: "企业私有化部署",
      meta: "Docker Compose · PostgreSQL + Redis + Caddy",
      desc: "支持部署在企业自有阿里云或腾讯云服务器，自带 HTTPS 与每日数据库附件定时备份。",
      icon: Server,
      href: `${crmUrl}/register`,
      cta: "了解企业部署方案",
    },
  ];

  const compatMatrix = [
    {
      title: "现代系统（标准最新版）",
      badge: "Electron 45 · 推荐",
      detail: "Windows 10 / 11 (x64) 与 macOS 13 Ventura 及以上系统默认使用标准最新版，自动更新独立走主通道，性能与安全性最佳。",
    },
    {
      title: "旧版 macOS（10.15 – 12）",
      badge: "Electron 32 · 独立兼容通道",
      detail: "为停留在 Catalina / Big Sur / Monterey 的老 Mac 提供独立兼容版，内置现代 Chromium 128，走独立更新源，绝不误升破坏旧系统。",
    },
    {
      title: "Windows 7 与低版本浏览器",
      badge: "Web 专项兼容",
      detail: "Win7 推荐使用 Chrome 109 / Edge 109 / 360 极速模式直连网页版；Safari 14.1+ 已做样式与脚本兼容；双核浏览器自动切极速，真 IE 自动弹出升级指引。",
    },
  ];

  return (
    <section id="download" className="mx-auto max-w-[1160px] scroll-mt-24 px-5 py-24 sm:py-32">
      <div className="max-w-2xl">
        <h2 className="lp-h2 font-brand font-semibold text-[#151514]">
          下载车车外贸 CRM
        </h2>
        <p className="lp-body mt-4 max-w-[58ch] text-[#5c5c58]">
          桌面版与云端 CRM 实时同步，新旧系统版本独立分流、互不影响。下载安装后登录账号即自动完成本机配对，后续由系统托盘按各自通道自动检测推送更新。
        </p>
      </div>

      {/* 主平台 3 列高对比面板 */}
      <div className="mt-12 grid gap-5 md:grid-cols-3">
        {/* Windows 卡片 */}
        <div
          style={{ backgroundColor: "#e2f4ea" }}
          className="flex min-h-[400px] flex-col justify-between rounded-[26px] p-7 text-[#151514] shadow-[0_1px_2px_rgba(21,21,20,0.04),0_0_0_1px_rgba(21,21,20,0.09)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-1"
        >
          <div>
            <span className="flex size-11 items-center justify-center rounded-2xl bg-white/80 text-[#151514] ring-1 ring-black/[0.07]">
              <Monitor className="size-5 stroke-[1.6]" />
            </span>

            <h3 className="lp-body mt-6 font-semibold text-[#151514]">Windows 桌面版</h3>
            <p className="lp-sm mt-1 text-[#5c5c58] tabular-nums">
              {os === "win" ? "推荐当前系统 · " : ""}Windows 10 / 11 (x64) · {winVer}
              {releases.win.sizeMb ? ` · ${releases.win.sizeMb} MB` : ""}
            </p>
            <p className="lp-body mt-4 text-[#2a2a28]">
              含个人微信 4.0 与 3.9 零封号一键上屏桥接、白名单只读同步与社媒车车浏览器，支持系统托盘静默自动更新。
            </p>
          </div>

          <div className="mt-8 space-y-3 border-t border-black/[0.09] pt-5">
            <a
              href="/api/desktop/download?arch=win"
              className="lp-sm inline-flex w-full items-center justify-between rounded-full bg-[#151514] px-5 py-3 font-medium text-white tabular-nums transition-colors duration-150 hover:bg-[#2a2a28]"
            >
              <span>下载 Windows 10 / 11 版 ({winVer})</span>
              <ArrowUpRight className="size-4 shrink-0" />
            </a>
            <div className="rounded-xl bg-white/70 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#2a2a28] ring-1 ring-black/[0.06]">
              <span className="font-semibold text-[#151514]">Windows 7 用户：</span>
              桌面内核仅支持 Win10+，请用 Chrome 109 / Edge 109 / 360 极速模式直接访问{" "}
              <a href={`${crmUrl}/login`} className="font-semibold text-[#0063d1] underline-offset-2 hover:underline">
                已兼容优化的网页版
              </a>
              。
            </div>
          </div>
        </div>

        {/* macOS 卡片：新旧版本明确分流 */}
        <div
          style={{ backgroundColor: "#e8f1fd" }}
          className="flex min-h-[400px] flex-col justify-between rounded-[26px] p-7 text-[#151514] shadow-[0_1px_2px_rgba(21,21,20,0.04),0_0_0_1px_rgba(21,21,20,0.09)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-1"
        >
          <div>
            <span className="flex size-11 items-center justify-center rounded-2xl bg-white/80 text-[#151514] ring-1 ring-black/[0.07]">
              <Laptop className="size-5 stroke-[1.6]" />
            </span>

            <h3 className="lp-body mt-6 font-semibold text-[#151514]">macOS 桌面版</h3>
            <p className="lp-sm mt-1 text-[#5c5c58] tabular-nums">
              {os === "mac" ? "推荐当前系统 · " : ""}标准最新版支持 macOS 13+ · {macVer}
              {releases.macArm64.sizeMb ? ` · ${releases.macArm64.sizeMb} MB` : ""}
            </p>
            <p className="lp-body mt-4 text-[#2a2a28]">
              原生支持 Apple 芯片（M1 至 M4）与 Intel Mac，包含微信快捷上屏、本机只读同步与海外社媒矩阵本地运行器。
            </p>
          </div>

          <div className="mt-8 space-y-3 border-t border-black/[0.09] pt-5">
            <a
              href="/api/desktop/download?arch=arm64"
              className="lp-sm inline-flex w-full items-center justify-between rounded-full bg-[#151514] px-5 py-3 font-medium text-white tabular-nums transition-colors duration-150 hover:bg-[#2a2a28]"
            >
              <span>下载 macOS 13+ Apple 芯片版</span>
              <ArrowUpRight className="size-4 shrink-0" />
            </a>
            <a
              href="/api/desktop/download?arch=x64"
              className="lp-sm inline-flex items-center gap-1 font-medium text-[#5c5c58] underline-offset-4 transition-colors duration-150 hover:text-[#151514] hover:underline"
            >
              <span>下载 macOS 13+ Intel 芯片版 (.dmg)</span>
            </a>

            <div className="rounded-xl bg-white/75 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[#2a2a28] ring-1 ring-[#0063d1]/15">
              <p className="font-semibold text-[#151514]">
                旧版系统：macOS 10.15 – 12 兼容版（{macLegacyVer}）
              </p>
              <p className="mt-0.5 text-[12px] text-[#5c5c58]">
                独立通道，不影响 macOS 13+ 最新版：
              </p>
              <div className="mt-1.5 flex flex-wrap gap-2">
                <a
                  href="/api/desktop/download?arch=x64-legacy"
                  className="inline-flex items-center gap-1 rounded-full bg-[#e8f1fd] px-2.5 py-1 text-[12px] font-semibold text-[#0063d1] transition-colors hover:bg-[#d7e8fc]"
                >
                  Intel Mac (10.15–12)
                  <ArrowUpRight className="size-3" />
                </a>
                <a
                  href="/api/desktop/download?arch=arm64-legacy"
                  className="inline-flex items-center gap-1 rounded-full bg-[#f3f3f0] px-2.5 py-1 text-[12px] font-medium text-[#151514] transition-colors hover:bg-[#e7e7e2]"
                >
                  M 芯片 (11–12)
                  <ArrowUpRight className="size-3" />
                </a>
              </div>
            </div>
          </div>
        </div>

        {/* Web 网页版卡片 */}
        <div
          style={{ backgroundColor: "#ffffff" }}
          className="flex min-h-[400px] flex-col justify-between rounded-[26px] p-7 text-[#151514] shadow-[0_1px_2px_rgba(21,21,20,0.04),0_0_0_1px_rgba(21,21,20,0.09)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-1"
        >
          <div>
            <span className="flex size-11 items-center justify-center rounded-2xl bg-[#f3f3f0] text-[#151514] ring-1 ring-black/[0.07]">
              <Globe className="size-5 stroke-[1.6]" />
            </span>

            <h3 className="lp-body mt-6 font-semibold text-[#151514]">Web 网页版（全平台兼容）</h3>
            <p className="lp-sm mt-1 text-[#5c5c58]">
              Chrome 100+（含 Win7 Chrome 109）· Edge 100+ · Safari 14.1+
            </p>
            <p className="lp-body mt-4 text-[#2a2a28]">
              免安装即用，打开浏览器即可使用客户公海、邮件追踪、WhatsApp、AI 语音助理与外贸单据。已针对 Win7 浏览器、旧版 Safari 及 360/QQ 双核极速模式完成兼容优化。
            </p>
          </div>

          <div className="mt-8 space-y-3 border-t border-black/[0.09] pt-5">
            <a
              href={`${crmUrl}/login`}
              className="lp-sm inline-flex w-full items-center justify-between rounded-full bg-[#151514] px-5 py-3 font-medium text-white tabular-nums transition-colors duration-150 hover:bg-[#2a2a28]"
            >
              <span>直接登录 Web CRM</span>
              <ArrowUpRight className="size-4 shrink-0" />
            </a>
            <a
              href={`${crmUrl}/register`}
              className="lp-sm inline-flex items-center gap-1 font-medium text-[#5c5c58] underline-offset-4 transition-colors duration-150 hover:text-[#151514] hover:underline"
            >
              <span>60 秒注册新企业空间</span>
            </a>
          </div>
        </div>
      </div>

      {/* 系统与浏览器兼容矩阵：1px 建筑细线分隔 */}
      <div className="mt-10 rounded-[22px] bg-[#f6f9fd] p-6 ring-1 ring-[#0063d1]/12 sm:p-7">
        <div className="flex flex-wrap items-center gap-2 text-[#151514]">
          <ShieldCheck className="size-5 shrink-0 text-[#0063d1]" />
          <h3 className="lp-body font-semibold">系统与浏览器兼容说明（新旧版本分流，互不影响）</h3>
        </div>
        <div className="mt-5 grid gap-5 md:grid-cols-3">
          {compatMatrix.map((row) => (
            <div key={row.title} className="rounded-2xl bg-white p-4 ring-1 ring-black/[0.07]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="lp-sm font-semibold text-[#151514]">{row.title}</p>
                <span className="rounded-full bg-[#e8f1fd] px-2.5 py-0.5 text-[11px] font-semibold text-[#0063d1]">
                  {row.badge}
                </span>
              </div>
              <p className="mt-2 text-[13px] leading-relaxed text-[#5c5c58]">{row.detail}</p>
            </div>
          ))}
        </div>
      </div>

      {/* 延伸终端与部署：1px 细线分隔的建筑三列 */}
      <div className="mt-12 grid gap-8 border-t border-black/[0.09] pt-10 md:grid-cols-3">
        {bottomRows.map((c) => {
          const Icon = c.icon;
          return (
            <div key={c.key} className="flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2.5 text-[#151514]">
                  <Icon className="size-5 shrink-0 text-[#0063d1]" />
                  <h3 className="lp-body font-semibold">{c.title}</h3>
                </div>
                <p className="lp-sm mt-1.5 text-[#5c5c58] tabular-nums">{c.meta}</p>
                <p className="lp-body mt-3 text-[#5c5c58]">{c.desc}</p>
              </div>
              <a
                href={c.href}
                className="lp-sm mt-5 inline-flex items-center gap-1 font-medium text-[#0063d1] underline-offset-4 transition-colors duration-150 hover:underline"
              >
                <span>{c.cta}</span>
                <ArrowUpRight className="size-4" />
              </a>
            </div>
          );
        })}
      </div>

      {/* 系统安装提示细线底栏 */}
      <div className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-black/[0.09] pt-6">
        <p className="lp-sm text-[#5c5c58]">
          <strong className="font-semibold text-[#151514]">安装提示：</strong>
          Windows 首次运行若弹出 SmartScreen 保护提示，点击「更多信息」→「仍要运行」；旧版 macOS（10.15–12）请务必选择上方「旧版系统兼容版」。
        </p>
        <p className="lp-sm font-medium text-[#0063d1] tabular-nums">
          Windows {winVer} · macOS 13+ {macVer} · macOS 10.15–12 {macLegacyVer}
        </p>
      </div>
    </section>
  );
}
