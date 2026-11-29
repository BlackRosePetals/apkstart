'use strict';
/**
 * Magisk（面具）root 支持 —— issue #128 / #155。
 *
 * Android Emulator 不像真机那样有可 fastboot 刷写的 boot.img，所以经典 Magisk
 * 「刷入修补 boot」流程在这里不适用。可行的两条路：
 *
 *  1) 修补 ramdisk（推荐）：用 Magisk App 对镜像的 ramdisk.img 打补丁，得到
 *     `ramdisk-magisk.img`，emulator 用 `-ramdisk <文件>` 直接加载它；Magisk 的
 *     magiskinit 会在第一阶段接管 /init 并挂载 su。
 *  2) 用户自带的 Magisk 修补系统镜像目录（复用 customSysImgDir）：里面若带
 *     已修补的 ramdisk.img，同样走 `-ramdisk`。
 *
 * 本模块只做「发现 / 校验 / 生成启动参数 / 状态检测」，绝不联网下载 Magisk
 * 二进制，也不自动改写用户的系统镜像 —— root 是用户显式开启并自备补丁的行为，
 * 失败时给出可读提示而不是把系统搞到开不了机。
 *
 * 所有判断基于文件与 adb 输出，不依赖翻译后的文案，避免多语言下判断漂移。
 */
const fs = require('fs');
const path = require('path');
const store = require('./store');

/** ramdisk 魔数：gzip(1f 8b) / lz4(04 22 4d 18) / cpio(newc/odc) / 未压缩的 magisk ramdisk */
function sniffRamdisk(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    fs.closeSync(fd);
    if (n < 4) return 'unknown';
    if (buf[0] === 0x1f && buf[1] === 0x8b) return 'gzip';
    if (buf[0] === 0x04 && buf[1] === 0x22 && buf[2] === 0x4d && buf[3] === 0x18) return 'lz4';
    if (buf.toString('ascii', 0, 6) === '070701') return 'cpio-newc';
    if (buf.toString('ascii', 0, 6) === '070707') return 'cpio-odc';
    return 'raw';
  } catch (_) {
    return 'unknown';
  }
}

/**
 * 解析用户配置的 Magisk ramdisk 路径。
 * 允许留空（关闭）；非空时必须是已存在的文件，且看起来像 ramdisk。
 */
function ramdiskInfo() {
  const settings = store.getSettings();
  const magisk = (settings.engine && settings.engine.magisk) || {};
  const configured = String(magisk.ramdiskPath || '').trim();
  if (!configured) {
    return { enabled: !!magisk.enabled, configured: false, ok: false, path: '', kind: '', note: '' };
  }
  if (!path.isAbsolute(configured)) {
    return {
      enabled: !!magisk.enabled, configured: true, ok: false, path: configured, kind: '',
      note: 'ramdisk 路径需要是绝对路径',
    };
  }
  try {
    const st = fs.statSync(configured);
    if (!st.isFile()) throw new Error('not a file');
    const kind = sniffRamdisk(configured);
    if (kind === 'unknown') throw new Error('empty or unreadable');
    return {
      enabled: !!magisk.enabled, configured: true, ok: true,
      path: configured, kind, size: st.size, note: '',
    };
  } catch (e) {
    return {
      enabled: !!magisk.enabled, configured: true, ok: false, path: configured, kind: '',
      note: `找不到或无法读取 ramdisk：${e.message}`,
    };
  }
}

/**
 * 给 emulator.buildArgs() 用的启动参数。
 * 只有「显式开启 + 配置了有效的 ramdisk」才注入 -ramdisk；任何异常都返回空数组，
 * 保证开了 Magisk 开关但文件失效时仍能正常开机（只是没有 root），而不是干脆打不开。
 */
function launchArgs() {
  const info = ramdiskInfo();
  if (!info.enabled || !info.ok) return [];
  return ['-ramdisk', info.path];
}

/**
 * 从一段 adb 输出里解析 Magisk / root 状态。
 * 纯函数，方便单测；不发起任何进程调用。
 */
function parseStatus({ su = '', magiskVersion = '', suVersion = '', ro = '' } = {}) {
  const suText = String(su || '').trim();
  const hasSu = /^( \d+|[0-9]+|.*\/su)$/m.test(suText) || /\bsu\b/.test(suText);
  const version = String(magiskVersion || '').trim();
  const magiskOk = !!version && !/not found|no such|denied/i.test(version);
  const roDebuggable = /1|true/i.test(String(ro || '').trim());
  return {
    rooted: hasSu || magiskOk,
    magisk: magiskOk,
    version: magiskOk ? version : '',
    suVersion: String(suVersion || '').trim(),
    debuggable: roDebuggable,
  };
}

/**
 * 用 adb 探测 guest 里的 root / Magisk 状态。只读命令，不改变系统状态。
 * @param {{shell:(cmd:string,opts?:object)=>Promise<string>}} client AdbClient
 */
async function detect(client) {
  if (!client || typeof client.shell !== 'function') return parseStatus({});
  const run = (cmd) => client.shell(cmd, { timeout: 8000 }).catch(() => '');
  const [su, magiskVersion, suVersion, ro] = await Promise.all([
    run('which su 2>/dev/null || command -v su 2>/dev/null'),
    run('magisk -v 2>/dev/null'),
    run('su -V 2>/dev/null'),
    run('getprop ro.debuggable'),
  ]);
  return parseStatus({ su, magiskVersion, suVersion, ro });
}

module.exports = {
  sniffRamdisk,
  ramdiskInfo,
  launchArgs,
  parseStatus,
  detect,
};
