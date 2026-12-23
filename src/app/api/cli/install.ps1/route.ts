import { CARCRM_VERSION, resolveCliBaseUrl } from "@/lib/carcrm-skill";

export function GET(req: Request) {
  const baseUrl = resolveCliBaseUrl(req);
  const script = `$ErrorActionPreference = 'Stop'

$BaseUrl = '${baseUrl}'
$Version = '${CARCRM_VERSION}'

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Error "未检测到 Node.js（需要 Node.js >= 18）。请先安装：https://nodejs.org/ 或国内镜像 https://npmmirror.com/mirrors/node/"
  exit 1
}

$nodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($nodeMajor -lt 18) {
  Write-Error "当前 Node.js 版本过低，需要 Node.js >= 18。"
  exit 1
}

$InstallDir = if ($env:CARCRM_INSTALL_DIR) { $env:CARCRM_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'carcrm' }
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null

$BundlePath = Join-Path $InstallDir 'carcrm.mjs'
$TmpPath = Join-Path $InstallDir 'carcrm.mjs.tmp'
$CmdPath = Join-Path $InstallDir 'carcrm.cmd'

Write-Host "正在从 $BaseUrl 下载 carcrm v$Version ..."
Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/api/cli/bundle.mjs" -OutFile $TmpPath

$firstLine = Get-Content -Path $TmpPath -TotalCount 1
if (-not ($firstLine -like '#!/usr/bin/env node*')) {
  Remove-Item -Force $TmpPath -ErrorAction SilentlyContinue
  Write-Error "下载内容校验失败，请确认 $BaseUrl 服务可正常访问。"
  exit 1
}

Move-Item -Force $TmpPath $BundlePath

$cmdContent = "@echo off\`r\`nnode \`"%~dp0carcrm.mjs\`" %*\`r\`n"
Set-Content -Path $CmdPath -Value $cmdContent -Encoding Ascii -NoNewline

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$parts = @()
if ($userPath) { $parts = $userPath -split ';' | Where-Object { $_ -ne '' } }
if (-not ($parts | Where-Object { $_.TrimEnd('\\') -ieq $InstallDir.TrimEnd('\\') })) {
  $newPath = ($parts + $InstallDir) -join ';'
  [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
  Write-Host "已将 $InstallDir 添加到用户环境变量 PATH。"
}
if (-not (($env:Path -split ';') | Where-Object { $_.TrimEnd('\\') -ieq $InstallDir.TrimEnd('\\') })) {
  $env:Path = "$InstallDir;$env:Path"
}

Write-Host ""
Write-Host "✓ carcrm 已安装到：$InstallDir" -ForegroundColor Green
& $CmdPath --version
Write-Host ""
Write-Host "下一步："
Write-Host "  1. 前往 $BaseUrl/settings/api-keys 创建访问令牌（cc_pat_...）"
Write-Host "  2. 登录认证：carcrm login --url $BaseUrl --token <cc_pat_...>"
Write-Host "  3. 安装 Agent 技能（WorkBuddy / Claude Code / Codex）：carcrm skill --install"
`;

  return new Response(script, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=60",
    },
  });
}
