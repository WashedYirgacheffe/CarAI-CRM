// macOS 微信 4.x 免关 SIP 密钥提取引擎：
// 1) SIP 已关闭且微信运行中：直接 LLDB 只读附加并扫描内存（零重启、免重登）
// 2) SIP 开启（绝大多数 Mac 默认状态）：APFS 秒级克隆 /Applications/WeChat.app 到临时目录，
//    保留 App Sandbox 权限并附加 get-task-allow 进行本地 Ad-hoc 重签，通过系统 LLDB 启动该临时副本，
//    用户登录一次后自动执行三引擎内存扫描（codec_ctx 结构体 + x'<64hex><32salt>' + 16B salt 邻近槽位），
//    所有候选密钥经 SQLCipher 4 Page 1 HMAC-SHA512 校验后持久化，并立刻关闭并彻底清理临时副本。
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const PAGE_SIZE = 4096;
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "ascii");
const V2_MAGIC = Buffer.from([0x07, 0x08, 0x56, 0x32, 0x08, 0x07]);

/** 从本机微信 4.x msg/attach 目录采样一个 V2 加密 .dat 图片的前 16B 密文块，用于在同一次内存扫描中一并提取图片 AES 密钥 */
function findSampleV2ImageProbe(accountDir) {
  if (!accountDir) return null;
  const attachRoot = path.join(accountDir, "msg", "attach");
  if (!fs.existsSync(attachRoot)) return null;
  try {
    const chats = fs.readdirSync(attachRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).slice(0, 40);
    for (const c of chats) {
      const cDir = path.join(attachRoot, c.name);
      let months;
      try {
        months = fs.readdirSync(cDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().reverse().slice(0, 4);
      } catch {
        continue;
      }
      for (const m of months) {
        const imgDir = path.join(cDir, m, "Img");
        if (!fs.existsSync(imgDir)) continue;
        let files;
        try {
          files = fs.readdirSync(imgDir).filter((f) => f.toLowerCase().endsWith(".dat")).slice(0, 30);
        } catch {
          continue;
        }
        for (const f of files) {
          try {
            const full = path.join(imgDir, f);
            const fd = fs.openSync(full, "r");
            const head = Buffer.alloc(31);
            const n = fs.readSync(fd, head, 0, 31, 0);
            fs.closeSync(fd);
            if (n === 31 && head.subarray(0, 6).equals(V2_MAGIC)) {
              const aesSize = head.readUInt32LE(6);
              if (aesSize > 0) {
                return head.subarray(15, 31).toString("hex");
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

const ADHOC_ENTITLEMENTS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.get-task-allow</key>
  <true/>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
</dict>
</plist>
`;

/** 收集微信 4.x 核心加密数据库文件及其 Salt */
function collectMacTargetDbs(dbRoot) {
  const targets = [];
  const rels = ["contact/contact.db", "session/session.db", "head_image/head_image.db"];
  const msgDir = path.join(dbRoot, "message");
  if (fs.existsSync(msgDir)) {
    for (const f of fs.readdirSync(msgDir)) {
      if (/^message_\d+\.db$/i.test(f)) rels.push(`message/${f}`);
    }
  }

  for (const rel of rels) {
    const full = path.join(dbRoot, rel);
    if (!fs.existsSync(full)) continue;
    try {
      const fd = fs.openSync(full, "r");
      const page1 = Buffer.alloc(PAGE_SIZE);
      const n = fs.readSync(fd, page1, 0, PAGE_SIZE, 0);
      fs.closeSync(fd);
      if (n < PAGE_SIZE) continue;
      if (page1.subarray(0, 16).equals(SQLITE_HEADER)) continue;
      const salt = page1.subarray(0, 16).toString("hex").toLowerCase();
      targets.push({ rel, full, salt });
    } catch {
      /* 忽略无法读取的文件 */
    }
  }
  return targets;
}

/** 生成 LLDB 内嵌 Python 扫描脚本（三引擎只读内存扫描 + 实时 Page 1 HMAC-SHA512 校验） */
function buildLldbScannerPython() {
  return `
import ctypes
import hashlib
import hmac
import json
import os
import re
import struct
import sys
import time
import lldb

PAGE_SIZE = 4096
CODEC_SIG = struct.pack('<7I', 256000, 2, 16, 32, 16, 16, 4096)
HEX_LIT_RE = re.compile(rb"[xX]'([0-9a-fA-F]{64,192})'")
ASCII_KEY_RE = re.compile(rb"(?<![0-9a-fA-F])([0-9a-fA-F]{16}|[0-9a-fA-F]{32})(?![0-9a-fA-F])")
UTF16_KEY_RE = re.compile(rb"(?:[0-9a-fA-F]\\x00){16,32}")
WIN_XOR_MASK = bytes.fromhex("d2c7442458020000004889442450488b450048844c2448488944254048584c24")

_libsystem = None
try:
    _libsystem = ctypes.CDLL('/usr/lib/libSystem.B.dylib')
    _libsystem.CCCrypt.argtypes = [
        ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32,
        ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p,
        ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t),
    ]
    _libsystem.CCCrypt.restype = ctypes.c_int32
except Exception:
    _libsystem = None

def verify_img_aes_key(cand_ascii_bytes, probe_block):
    if not _libsystem or len(cand_ascii_bytes) != 16 or len(probe_block) != 16:
        return False
    out_buf = ctypes.create_string_buffer(32)
    moved = ctypes.c_size_t(0)
    # kCCDecrypt=1, kCCAlgorithmAES=0, kCCOptionECBMode=2
    st = _libsystem.CCCrypt(1, 0, 2, cand_ascii_bytes, 16, None, probe_block, 16, out_buf, 32, ctypes.byref(moved))
    if st != 0 or moved.value < 16:
        return False
    b = out_buf.raw[:12]
    if b[0] == 0xff and b[1] == 0xd8 and b[2] == 0xff:
        return True
    if b[:4] == b'\\x89PNG':
        return True
    if b[:4] == b'GIF8':
        return True
    if b[:4] == b'RIFF' and b[8:12] == b'WEBP':
        return True
    return False

def recover_key_from_99b_blob(blob, salt_hex):
    if len(blob) != 99 or len(salt_hex) != 32:
        return None
    for s in (salt_hex.lower(), salt_hex.upper()):
        suffix = s.encode('ascii')
        mask = bytearray(32)
        for j in range(66, 98):
            mask[j % 32] = blob[j] ^ suffix[j - 66]
        dec = bytes(blob[i] ^ mask[i % 32] for i in range(99))
        if dec[0] not in (0x78, 0x58) or dec[1] != 0x27 or dec[98] != 0x27:
            continue
        try:
            hex_part = dec[2:66].decode('ascii').lower()
            kb = bytes.fromhex(hex_part)
            if is_probable_key(kb):
                return kb
        except Exception:
            pass
    return None

def verify_raw_key(key_bytes, page1):
    if len(key_bytes) != 32 or len(page1) < PAGE_SIZE:
        return False
    salt = page1[:16]
    mac_salt = bytes(b ^ 0x3a for b in salt)
    mac_key = hashlib.pbkdf2_hmac('sha512', key_bytes, mac_salt, 2, dklen=32)
    h = hmac.new(mac_key, page1[16:4032], hashlib.sha512)
    h.update(struct.pack('<I', 1))
    return hmac.compare_digest(h.digest(), page1[4032:4096])

def is_probable_key(kb):
    return len(kb) == 32 and len(set(kb)) >= 14

def scan_process_memory(process, targets, matched, img_state):
    """在已暂停的进程上执行三引擎只读内存扫描（含 V2 图片 AES 密钥 ASCII / Qt UTF-16LE 双形态扫描）"""
    remaining = [t for t in targets if t['rel'] not in matched]
    need_img = bool(img_state.get('probe') and not img_state.get('key'))
    if not remaining and not need_img:
        return

    # 预加载未命中 DB 的 page1 与 16B salt
    salt_map = {}
    for t in remaining:
        salt_b = bytes.fromhex(t['salt'])
        salt_map.setdefault(salt_b, []).append(t)

    tried_keys = set()
    tried_img_keys = img_state.setdefault('tried', set())
    img_probe = img_state.get('probe')
    regions = process.GetMemoryRegions()
    region_count = regions.GetSize()
    info = lldb.SBMemoryRegionInfo()
    chunk_size = 2 * 1024 * 1024
    overlap = 256

    def try_key_for_targets(kb, target_list):
        if not is_probable_key(kb):
            return
        khex = kb.hex()
        for t in target_list:
            if t['rel'] in matched:
                continue
            pair = (t['rel'], khex)
            if pair in tried_keys:
                continue
            tried_keys.add(pair)
            if verify_raw_key(kb, t['page1']):
                matched[t['rel']] = khex

    for i in range(region_count):
        if len(matched) == len(targets) and (not img_probe or img_state.get('key')):
            break
        if not regions.GetMemoryRegionAtIndex(i, info):
            continue
        if not info.IsReadable() or not info.IsWritable():
            continue
        base = info.GetRegionBase()
        end = info.GetRegionEnd()
        size = end - base
        if size < 4096 or size > 256 * 1024 * 1024:
            continue

        off = 0
        while off < size and (len(matched) < len(targets) or (img_probe and not img_state.get('key'))):
            read_len = min(chunk_size, size - off)
            err = lldb.SBError()
            data = process.ReadMemory(base + off, read_len, err)
            if err.Fail() or not data:
                off += chunk_size
                continue

            # 图片 V2 AES 密钥扫描（同时支持 ASCII 与 Qt UTF-16LE 内存形态）
            if img_probe and not img_state.get('key'):
                for m in ASCII_KEY_RE.finditer(data):
                    cand = m.group(1)[:16]
                    if cand not in tried_img_keys:
                        tried_img_keys.add(cand)
                        if verify_img_aes_key(cand, img_probe):
                            img_state['key'] = cand.decode('ascii')
                            break
                if not img_state.get('key'):
                    for m in UTF16_KEY_RE.finditer(data):
                        raw16 = m.group(0)
                        if len(raw16) in (32, 64):
                            cand = raw16[0:32:2]
                            if cand not in tried_img_keys:
                                tried_img_keys.add(cand)
                                if verify_img_aes_key(cand, img_probe):
                                    img_state['key'] = cand.decode('ascii')
                                    break

            if len(matched) == len(targets):
                off += chunk_size - overlap
                continue

            # 引擎 1：扫描明文 x'<64hex>[<32salt>]'
            for m in HEX_LIT_RE.finditer(data):
                run = m.group(1).decode('ascii', errors='ignore').lower()
                if len(run) >= 64:
                    try:
                        kb = bytes.fromhex(run[:64])
                        if len(run) >= 96:
                            emb_salt = bytes.fromhex(run[64:96])
                            if emb_salt in salt_map:
                                try_key_for_targets(kb, salt_map[emb_salt])
                                continue
                        try_key_for_targets(kb, remaining)
                    except Exception:
                        pass

            # 引擎 2：扫描 SQLCipher 4 codec_ctx 结构体特征 [256000,2,16,32,16,16,4096]
            # 精确两级指针解引用：codec_ctx -> kdf_salt (16B) & codec_ctx -> read_ctx/write_ctx -> key (32B / 99B blob)
            pos = 0
            while True:
                idx = data.find(CODEC_SIG, pos)
                if idx < 0:
                    break
                pos = idx + 4
                ctx_addr = base + off + idx - 4
                cerr = lldb.SBError()
                ctx = process.ReadMemory(ctx_addr, 176, cerr)
                if cerr.Success() and ctx and len(ctx) >= 128:
                    # 1) 在 codec_ctx +56..+104 查找 kdf_salt 指针
                    matched_targets = None
                    matched_s_off = None
                    for s_off in range(48, min(112, len(ctx) - 8), 8):
                        s_ptr = struct.unpack_from('<Q', ctx, s_off)[0]
                        if 0x100000000 <= s_ptr <= 0x7fffffffffff:
                            serr = lldb.SBError()
                            ref_salt = process.ReadMemory(s_ptr, 16, serr)
                            if serr.Success() and ref_salt and ref_salt in salt_map:
                                matched_targets = salt_map[ref_salt]
                                matched_s_off = s_off
                                break
                    tlist = matched_targets if matched_targets else remaining
                    # 2) 遍历 codec_ctx 中的 cipher_ctx 指针（read_ctx / write_ctx），二级解引用取 32B key / 99B blob
                    c_start = matched_s_off + 8 if matched_s_off is not None else 48
                    for c_off in range(c_start, min(168, len(ctx) - 8), 8):
                        c_ptr = struct.unpack_from('<Q', ctx, c_off)[0]
                        if not (0x100000000 <= c_ptr <= 0x7fffffffffff):
                            continue
                        ci_err = lldb.SBError()
                        cipher = process.ReadMemory(c_ptr, 96, ci_err)
                        if not (ci_err.Success() and cipher and len(cipher) >= 48):
                            continue
                        # 尝试 cipher_ctx 内联或一级指针指向的 32B raw key / 99B blob
                        for k_off in range(0, min(88, len(cipher) - 8), 8):
                            k_ptr = struct.unpack_from('<Q', cipher, k_off)[0]
                            if not (0x100000000 <= k_ptr <= 0x7fffffffffff):
                                continue
                            kerr = lldb.SBError()
                            kb = process.ReadMemory(k_ptr, 99, kerr)
                            if kerr.Success() and kb:
                                if len(kb) >= 32:
                                    try_key_for_targets(kb[:32], tlist)
                                if len(kb) >= 68:
                                    for m in HEX_LIT_RE.finditer(kb):
                                        run = m.group(1).decode('ascii', errors='ignore').lower()
                                        if len(run) >= 64:
                                            try:
                                                try_key_for_targets(bytes.fromhex(run[:64]), tlist)
                                            except Exception:
                                                pass
                                if len(kb) == 99:
                                    for t in tlist:
                                        rec = recover_key_from_99b_blob(kb, t['salt'])
                                        if rec:
                                            try_key_for_targets(rec, [t])
                                    dec = bytes(kb[j] ^ WIN_XOR_MASK[j % 32] for j in range(99))
                                    if dec[:2] in (b"x'", b"X'") and dec[98:99] == b"'":
                                        try:
                                            try_key_for_targets(bytes.fromhex(dec[2:66].decode('ascii')), tlist)
                                        except Exception:
                                            pass

            # 引擎 3：扫描目标 DB 的 16B 二进制 salt，检测邻近 32B raw key 槽位
            for salt_b, tlist in salt_map.items():
                if all(t['rel'] in matched for t in tlist):
                    continue
                spos = 0
                while True:
                    sidx = data.find(salt_b, spos)
                    if sidx < 0:
                        break
                    spos = sidx + 16
                    # 在 salt 前后 [-256, +256] 按 8 字节对齐尝试 32B 候选 key
                    lo = max(0, sidx - 256)
                    hi = min(len(data) - 32, sidx + 256)
                    for k_off in range(lo, hi + 1, 8):
                        try_key_for_targets(data[k_off:k_off + 32], tlist)
                    # 同时检查邻近指针指向的 32B key
                    p_hi = min(len(data) - 8, sidx + 128)
                    for p_off in range(max(0, sidx - 128), p_hi + 1, 8):
                        ptr = struct.unpack_from('<Q', data, p_off)[0]
                        if 0x100000000 <= ptr <= 0x7fffffffffff:
                            perr = lldb.SBError()
                            pb = process.ReadMemory(ptr, 32, perr)
                            if perr.Success() and pb and len(pb) == 32:
                                try_key_for_targets(pb, tlist)

            off += chunk_size - overlap

def has_core_matches(matched):
    has_contact = 'contact/contact.db' in matched
    has_session = 'session/session.db' in matched
    has_msg = any(k.startswith('message/message_') for k in matched)
    return has_contact and has_session and has_msg

def run_scanner(debugger, command, result, internal_dict):
    cfg_path = command.strip()
    with open(cfg_path, 'r', encoding='utf-8') as f:
        cfg = json.load(f)

    targets = []
    for t in cfg['targets']:
        with open(t['full'], 'rb') as dbf:
            page1 = dbf.read(PAGE_SIZE)
        if len(page1) == PAGE_SIZE:
            targets.append({'rel': t['rel'], 'salt': t['salt'], 'page1': page1})

    matched = {}
    img_probe_hex = cfg.get('imgProbeHex')
    img_state = {'probe': bytes.fromhex(img_probe_hex) if img_probe_hex else None, 'key': None}
    mode = cfg.get('mode', 'launch')
    timeout_sec = int(cfg.get('timeoutSec', 120))
    debugger.SetAsync(True)

    if mode == 'attach':
        pid = int(cfg['pid'])
        target = debugger.CreateTarget('')
        err = lldb.SBError()
        process = target.AttachToProcessWithID(debugger.GetListener(), pid, err)
        if err.Fail() or not process.IsValid():
            print('CHECHE_RESULT_JSON:' + json.dumps({'ok': False, 'error': 'LLDB 附加进程失败: ' + str(err)}))
            return
        try:
            # 等待 attach 稳定进入 stopped 状态
            for _ in range(40):
                if process.GetState() == lldb.eStateStopped:
                    break
                time.sleep(0.05)
            scan_process_memory(process, targets, matched, img_state)
        finally:
            if cfg.get('killAfterScan'):
                try:
                    process.Kill()
                except Exception:
                    pass
            else:
                process.Detach()
        print('CHECHE_RESULT_JSON:' + json.dumps({
            'ok': len(matched) > 0,
            'keyMap': matched,
            'imgAesKey': img_state.get('key'),
            'totalCount': len(targets),
            'method': cfg.get('methodLabel', 'mac-lldb-attach'),
        }))
        return

    # launch 模式：启动临时 Ad-hoc 签名的非沙盒 WeChat 副本，并将 HOME 指向原容器数据目录
    exe_path = cfg['exePath']
    container_home = cfg.get('containerHome')
    target = debugger.CreateTarget(exe_path)
    if not target.IsValid():
        print('CHECHE_RESULT_JSON:' + json.dumps({'ok': False, 'error': '无法加载临时微信可执行文件'}))
        return

    launch_info = lldb.SBLaunchInfo([])
    launch_info.SetWorkingDirectory(os.path.dirname(exe_path))
    if container_home:
        launch_info.SetEnvironmentEntries(['HOME=' + container_home], True)
    err = lldb.SBError()
    process = target.Launch(launch_info, err)
    if err.Fail() or not process.IsValid():
        print('CHECHE_RESULT_JSON:' + json.dumps({'ok': False, 'error': '启动临时微信失败: ' + str(err)}))
        return

    def wait_for_state(want_state, max_sec=2.0):
        deadline = time.time() + max_sec
        while time.time() < deadline:
            if process.GetState() == want_state:
                return True
            time.sleep(0.05)
        return process.GetState() == want_state

    start_ts = time.time()
    settle_passes = 0
    try:
        # 先等待 4 秒让微信窗口完成初始化渲染
        time.sleep(4.0)
        while time.time() - start_ts < timeout_sec:
            state = process.GetState()
            if state in (lldb.eStateExited, lldb.eStateCrashed, lldb.eStateDetached):
                break
            if state == lldb.eStateStopped:
                process.Continue()
                wait_for_state(lldb.eStateRunning, 1.0)
            time.sleep(3.0)
            state = process.GetState()
            if state in (lldb.eStateExited, lldb.eStateCrashed, lldb.eStateDetached):
                break
            if state == lldb.eStateRunning:
                stop_err = process.Stop()
                if not stop_err.Success():
                    continue
                if not wait_for_state(lldb.eStateStopped, 2.0):
                    continue
            scan_process_memory(process, targets, matched, img_state)
            if len(matched) == len(targets) and (not img_state['probe'] or img_state.get('key')):
                break
            if has_core_matches(matched):
                settle_passes += 1
                if settle_passes >= 2:
                    break
            process.Continue()
            wait_for_state(lldb.eStateRunning, 1.0)
    finally:
        try:
            if process.IsValid():
                process.Kill()
        except Exception:
            pass

    print('CHECHE_RESULT_JSON:' + json.dumps({
        'ok': len(matched) > 0,
        'keyMap': matched,
        'imgAesKey': img_state.get('key'),
        'totalCount': len(targets),
        'method': 'mac-lldb-temp-clone',
    }))

def __lldb_init_module(debugger, internal_dict):
    debugger.HandleCommand('command script add -f scan.run_scanner cheche_scan')
`;
}

/** 克隆并 Ad-hoc 重签名临时 WeChat.app 副本（不改动官方 /Applications/WeChat.app） */
async function prepareTempSignedWechat(tmpRoot) {
  const srcApp = "/Applications/WeChat.app";
  const dstApp = path.join(tmpRoot, "WeChat.app");
  const entPath = path.join(tmpRoot, "entitlements.plist");

  // 优先使用 APFS 写时复制克隆（<0.3s，不占额外磁盘），失败再降级普通 cp -R
  try {
    await execFileAsync("cp", ["-c", "-R", srcApp, dstApp], { timeout: 30_000 });
  } catch {
    await execFileAsync("cp", ["-R", srcApp, dstApp], { timeout: 60_000 });
  }

  try {
    await execFileAsync("xattr", ["-cr", dstApp], { timeout: 15_000 });
  } catch {
    /* ignore */
  }

  fs.writeFileSync(entPath, ADHOC_ENTITLEMENTS_PLIST, "utf8");

  // 对主 App 进行本地 Ad-hoc 签名并注入 get-task-allow + 保留 App Sandbox
  await execFileAsync(
    "codesign",
    ["--force", "--sign", "-", "--entitlements", entPath, dstApp],
    { timeout: 30_000 },
  );

  return path.join(dstApp, "Contents", "MacOS", "WeChat");
}

/** 等待临时微信进程真正登录并打开 db_storage 加密数据库（全程不挂载 LLDB，UI 零卡顿） */
async function waitForWechatDbOpen(child, pid, timeoutSec) {
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  const deadline = Date.now() + timeoutSec * 1000;
  let coreOpenedAt = 0;
  while (Date.now() < deadline) {
    if (exited) return false;
    try {
      const { stdout } = await execFileAsync("lsof", ["-p", String(pid)], { timeout: 3000, maxBuffer: 4 * 1024 * 1024 });
      const hasCore = /db_storage\/(contact\/contact\.db|session\/session\.db)/i.test(stdout);
      const hasMsg = /db_storage\/message\/message_\d+\.db/i.test(stdout);
      if (hasCore && hasMsg) {
        // 核心库与消息分库均已打开，稍等 1.5 秒让其余分库初始化完成
        await new Promise((r) => setTimeout(r, 1500));
        return !exited;
      }
      if (hasCore) {
        if (!coreOpenedAt) coreOpenedAt = Date.now();
        // 最多额外等待 10 秒等微信打开 message_*.db，超时后直接扫描已打开的库
        if (Date.now() - coreOpenedAt >= 10_000) {
          return !exited;
        }
      }
    } catch {
      /* 进程可能尚未打开文件 */
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  return false;
}

/**
 * macOS 微信 4.x 密钥提取主入口
 */
export async function scanMacWechatKeys(det, { timeoutSec = 120 } = {}) {
  if (!det?.wechatInstalled || !fs.existsSync("/Applications/WeChat.app")) {
    return {
      ok: false,
      code: "WECHAT_NOT_FOUND",
      error: "未检测到 /Applications/WeChat.app，请先安装并登录微信 Mac 4.x。",
    };
  }

  if (det.fullDiskAccess === false) {
    return {
      ok: false,
      code: "FULL_DISK_ACCESS_REQUIRED",
      error: "请先在「系统设置 → 隐私与安全性 → 完全磁盘访问权限」中勾选「车车 CRM」，重启桌面版后再连接微信。",
    };
  }

  if (!det.dbRoot || !fs.existsSync(det.dbRoot)) {
    return {
      ok: false,
      code: "DB_NOT_FOUND",
      error: "未找到微信 4.x 本地数据库目录（xwechat_files/db_storage），请确认已登录过微信 Mac 4.x 且已授予完全磁盘访问权限。",
    };
  }

  if (det.wxVersion !== 4) {
    return {
      ok: false,
      code: "MANUAL_KEY_REQUIRED",
      error: `当前检测到微信 ${det.wxVersionString || det.wxVersion || "旧版"}，Mac 自动连接目前针对微信 4.x；3.x 请在高级设置中手动填入 64 位密钥或使用 chatlog 服务。`,
    };
  }

  if (!det.xcodeCliInstalled) {
    return {
      ok: false,
      code: "XCODE_CLI_REQUIRED",
      error: "Mac 自动提取密钥需要系统自带的命令行工具（lldb / codesign）。请在「终端」运行 xcode-select --install 安装后再点连接。",
    };
  }

  const targets = collectMacTargetDbs(det.dbRoot);
  if (targets.length === 0) {
    return {
      ok: false,
      error: "未在微信数据目录中找到加密数据库文件，请确认微信已同步过本地消息。",
    };
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cheche-wxmac-"));
  let stoppedOfficialWechat = false;
  let tempWechatChild = null;
  try {
    const pyPath = path.join(tmpRoot, "scan.py");
    const cfgPath = path.join(tmpRoot, "targets.json");
    fs.writeFileSync(pyPath, buildLldbScannerPython(), "utf8");

    const imgProbeHex = findSampleV2ImageProbe(det.dataDir);
    const useDirectAttach = det.sipEnabled === false && det.wechatRunning && det.pid;
    let targetPid;
    let killAfterScan = false;
    let methodLabel = "mac-lldb-attach";

    if (useDirectAttach) {
      targetPid = det.pid;
    } else {
      // 微信 4.x 是单实例应用：启动临时副本前必须先优雅退出正在运行的官方微信，提取完后再自动恢复打开
      if (det.wechatRunning) {
        try {
          await execFileAsync("pkill", ["-TERM", "-x", "WeChat"], { timeout: 5000 });
          stoppedOfficialWechat = true;
          for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 200));
            try {
              await execFileAsync("pgrep", ["-x", "WeChat"], { timeout: 1000 });
            } catch {
              break;
            }
          }
        } catch {
          /* ignore */
        }
      }
      const exePath = await prepareTempSignedWechat(tmpRoot);
      const containerHome = path.join(os.homedir(), "Library", "Containers", "com.tencent.xinWeChat", "Data");
      const env = { ...process.env };
      if (fs.existsSync(containerHome)) env.HOME = containerHome;

      // 普通方式直接启动 Ad-hoc 临时微信（不挂 LLDB，UI 零卡顿，用户点「进入微信」秒进）
      tempWechatChild = spawn(exePath, [], {
        cwd: path.dirname(exePath),
        env,
        stdio: "ignore",
      });

      const opened = await waitForWechatDbOpen(tempWechatChild, tempWechatChild.pid, timeoutSec);
      if (!opened) {
        return {
          ok: false,
          error: "等待微信登录超时，请在弹出的微信窗口中点击「进入微信」完成登录后重试。",
        };
      }
      targetPid = tempWechatChild.pid;
      killAfterScan = true;
      methodLabel = "mac-lldb-temp-clone";
    }

    const cfg = {
      mode: "attach",
      pid: targetPid,
      killAfterScan,
      methodLabel,
      targets,
      imgProbeHex,
      timeoutSec: 45,
    };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg), "utf8");

    const rawOut = await new Promise((resolve, reject) => {
      const child = spawn(
        "/usr/bin/lldb",
        [
          "--batch",
          "-o",
          `command script import "${pyPath}"`,
          "-o",
          `cheche_scan ${cfgPath}`,
        ],
        {
          cwd: tmpRoot,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      let stdout = "";
      let stderr = "";
      const killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
        reject(new Error("扫描微信内存超时，请重试。"));
      }, 60 * 1000);

      child.stdout.on("data", (d) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      child.on("error", (err) => {
        clearTimeout(killTimer);
        reject(err);
      });
      child.on("close", () => {
        clearTimeout(killTimer);
        resolve({ stdout, stderr });
      });
    });

    const lines = `${rawOut.stdout}\n${rawOut.stderr}`.split(/\r?\n/);
    const jsonLine = lines.find((l) => l.includes("CHECHE_RESULT_JSON:"));
    if (!jsonLine) {
      return {
        ok: false,
        error: "未能在临时微信会话中捕获到数据库密钥，请重试。",
      };
    }

    const parsed = JSON.parse(jsonLine.slice(jsonLine.indexOf("CHECHE_RESULT_JSON:") + "CHECHE_RESULT_JSON:".length));
    if (!parsed.ok || !parsed.keyMap || Object.keys(parsed.keyMap).length === 0) {
      return {
        ok: false,
        error: parsed.error || "未能匹配到本机微信数据库密钥，请确认微信已进入聊天主界面后重试。",
      };
    }

    const keyMap = parsed.keyMap;
    const primaryKey =
      keyMap["contact/contact.db"] ||
      keyMap["session/session.db"] ||
      Object.values(keyMap)[0] ||
      null;

    return {
      ok: true,
      method: parsed.method || methodLabel,
      wxVersionString: det.wxVersionString || "4.x",
      dbKey: primaryKey,
      keyMap,
      imgAesKey: parsed.imgAesKey || null,
      matchedCount: Object.keys(keyMap).length,
      totalCount: parsed.totalCount || targets.length,
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  } finally {
    if (tempWechatChild && !tempWechatChild.killed) {
      try {
        tempWechatChild.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    if (stoppedOfficialWechat) {
      try {
        await execFileAsync("open", ["-a", "/Applications/WeChat.app"], { timeout: 5000 });
      } catch {
        /* ignore */
      }
    }
  }
}
