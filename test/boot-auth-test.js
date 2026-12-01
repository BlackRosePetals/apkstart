'use strict';
/**
 * 开机授权 / 安装校验的纯 Node 测试（不需要真实模拟器、不需要网络）。
 *
 * 覆盖 0.5.3 两个真实故障的根因修复：
 *  1) 快照在「允许 USB 调试」对话框未确认时拍下 → 每次恢复都 device unauthorized →
 *     探测干等 240s×4 还被误诊成显卡问题。修复：识别 unauthorized、作废旧快照冷启动、
 *     健康时才存快照。
 *  2) PackageManager 报 installed=true，但 /data/app 文件已被快照/数据不一致弄丢 →
 *     am start 失败。修复：isInstalled 逐个核对 APK 文件真实存在。
 *
 * 运行：node test/boot-auth-test.js
 */
const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  AdbClient, parseDeviceState, isUnauthorizedError, parsePmPaths,
} = require('../src/core/adb');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}
async function atest(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

const adbDevices = (line) => `List of devices attached\n${line}\n`;

(async () => {
  console.log('\n[adb 设备状态解析]');
  test('unauthorized 与 authorized 必须能区分（get-state 分不清）', () => {
    assert.equal(parseDeviceState(adbDevices('emulator-5554\tunauthorized'), 'emulator-5554'), 'unauthorized');
    assert.equal(parseDeviceState(adbDevices('emulator-5554\tdevice'), 'emulator-5554'), 'device');
  });
  test('offline / no permissions / 无设备都要如实回报', () => {
    assert.equal(parseDeviceState(adbDevices('emulator-5554\toffline'), 'emulator-5554'), 'offline');
    assert.equal(parseDeviceState(adbDevices('emulator-5554\tno permissions'), 'emulator-5554'), 'unauthorized');
    assert.equal(parseDeviceState(adbDevices(''), 'emulator-5554'), 'no-device');
  });
  test('只认本 serial 的状态行，不被别的设备干扰', () => {
    const out = adbDevices('emulator-5556\tdevice\nemulator-5554\tunauthorized');
    assert.equal(parseDeviceState(out, 'emulator-5554'), 'unauthorized');
  });
  test('报错文本命中 unauthorized（含官方 ADB_VENDOR_KEYS 提示）', () => {
    assert.equal(isUnauthorizedError('error: device unauthorized.'), true);
    assert.equal(isUnauthorizedError("This adb server's $ADB_VENDOR_KEYS is not set. error: device unauthorized"), true);
    assert.equal(isUnauthorizedError('error: device offline'), false);
    assert.equal(isUnauthorizedError('error: no devices/emulators found'), false);
  });

  console.log('\n[pm path 解析 + 文件真实性校验]');
  test('pm path 多分片（split APK）要全部解析出来', () => {
    const out = 'package:/data/app/~~x/com.foo-1/base.apk\npackage:/data/app/~~x/com.foo-1/split_arm64.apk\n';
    assert.deepEqual(parsePmPaths(out), [
      '/data/app/~~x/com.foo-1/base.apk',
      '/data/app/~~x/com.foo-1/split_arm64.apk',
    ]);
  });
  test('pm path 空输出 = 未安装', () => {
    assert.deepEqual(parsePmPaths(''), []);
    assert.deepEqual(parsePmPaths('Error: package not found'), []);
  });

  await atest('PM 说已装但 APK 文件没了 → isInstalled 返回 false', async () => {
    const c = Object.create(AdbClient.prototype);
    c.shell = async (cmd) => {
      if (cmd.startsWith('pm path')) return 'package:/data/app/~~x/com.foo-1/base.apk';
      // 文件校验命令：文件丢了，没有 PRESENT 回显
      return '';
    };
    assert.equal(await c.isInstalled('com.foo'), false);
  });
  await atest('APK 文件真实存在 → isInstalled 返回 true', async () => {
    const c = Object.create(AdbClient.prototype);
    c.shell = async (cmd) => {
      if (cmd.startsWith('pm path')) return 'package:/data/app/~~x/com.foo-1/base.apk';
      return '__APKSTART_PRESENT__';
    };
    assert.equal(await c.isInstalled('com.foo'), true);
  });
  await atest('多分片有一个丢失 → 判定未安装（启动不了）', async () => {
    const c = Object.create(AdbClient.prototype);
    const seen = [];
    c.shell = async (cmd) => {
      if (cmd.startsWith('pm path')) {
        return 'package:/data/app/~~x/com.foo/base.apk\npackage:/data/app/~~x/com.foo/split.apk';
      }
      seen.push(cmd);
      return ''; // 两个 [ -s ] 都失败
    };
    assert.equal(await c.isInstalled('com.foo'), false);
    assert.ok(seen.some((s) => s.includes('/data/app/~~x/com.foo/split.apk')), '校验命令要覆盖每个分片');
  });

  console.log('\n[快照保存守卫]');
  await atest('adb unauthorized → 不存快照', async () => {
    const emu = Object.create(require('../src/core/emulator').EmulatorEngine.prototype);
    emu.port = 5554; // serial 是 getter：emulator-${port}
    emu._log = [];   // log() 会往里 push
    emu._adbGuestHealthy = async () => false;
    const ok = await emu._saveViaAdb('adb');
    assert.equal(ok, false, '不健康时不允许保存');
  });
  await atest('源码级：快照保存路径必须先过健康守卫', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'emulator.js'), 'utf8');
    const fn = src.slice(src.indexOf('async _saveViaAdb('), src.indexOf('async _saveViaAdb(') + 700);
    assert.ok(/_adbGuestHealthy/.test(fn), '_saveViaAdb 必须先判 guest 健康');
    const stopFn = src.slice(src.indexOf('async stop('), src.indexOf('async stop(') + 2400);
    assert.ok(/_adbGuestHealthy/.test(stopFn), 'stop() 关机前也要判断健康');
    assert.ok(/invalidateSnapshot\(\)/.test(stopFn), '不健康关机要作废快照');
  });
  await atest('源码级：开机探测要识别 unauthorized 并冷启动自愈', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'engine.js'), 'utf8');
    const boot = src.slice(src.indexOf('async bootEmulator('), src.indexOf('async bootEmulator(') + 4200);
    assert.ok(/isUnauthorizedError/.test(boot), '探测要按报错文本识别 unauthorized');
    assert.ok(/deviceState\(\)/.test(boot), '探测要按 devices state 列二次确认');
    assert.ok(/invalidateSnapshot\(\)/.test(boot), '命中授权卡住要作废旧快照');
    assert.ok(/_coldBoot = true/.test(boot), '要强制冷启动以重新注入 adb 公钥');
    assert.ok(/ADB_UNAUTHORIZED/.test(boot), '要给出准确诊断，不再误导成显卡问题');
  });
  await atest('adb server 注入 ADB_VENDOR_KEYS 以对齐 host/guest 密钥', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'adb.js'), 'utf8');
    assert.ok(/ADB_VENDOR_KEYS/.test(src), '必须显式指定 adb 公钥目录');
  });

  console.log('\n[issue #162 附带：快照保存假成功]');
  const { EmulatorEngine } = require('../src/core/emulator');
  const snapRoot = path.join(os.tmpdir(), `apkstart-snapshot-test-${Date.now()}`);
  const snapBase = path.join(snapRoot, 'apkstart.avd', 'snapshots', 'apkstart');
  const pb = path.join(snapBase, 'snapshot.pb');
  const ram = path.join(snapBase, 'ram.bin');
  const makeEmu = () => {
    const emu = Object.create(EmulatorEngine.prototype);
    emu._log = [];
    emu.provisioner = { paths: () => ({ avdHome: snapRoot }) };
    return emu;
  };
  const seedSnapshot = () => {
    fs.mkdirSync(snapBase, { recursive: true });
    fs.writeFileSync(pb, Buffer.alloc(2048, 1));
    fs.writeFileSync(ram, Buffer.alloc(2 * 1024 * 1024, 1));
    const old = new Date(Date.now() - 60 * 1000);
    fs.utimesSync(pb, old, old);
  };

  await atest('旧快照存在但 snapshot.pb 未更新 → saveSnapshotNow 返回 false', async () => {
    seedSnapshot();
    const emu = makeEmu();
    emu._saveViaAdb = async () => { emu._lastSnapshotOutput = ''; return true; };
    const ok = await emu.saveSnapshotNow('adb');
    assert.equal(ok, false, 'snapshot.pb 没更新就不能算这次保存成功');
  });

  await atest('snapshot.pb mtime 更新且完整性合格 → saveSnapshotNow 返回 true', async () => {
    seedSnapshot();
    const emu = makeEmu();
    emu._saveViaAdb = async () => {
      fs.writeFileSync(pb, Buffer.alloc(4096, 2));
      emu._lastSnapshotOutput = 'OK';
      return true;
    };
    const ok = await emu.saveSnapshotNow('adb');
    assert.equal(ok, true, '真实写盘应判成功');
  });

  await atest('emulator 回包 save request ignored → 即使退出码 0 也判失败', async () => {
    seedSnapshot();
    const emu = makeEmu();
    emu._saveViaAdb = async () => {
      emu._lastSnapshotOutput = 'Snapshots have been disabled by the user, save request is ignored.';
      return true;
    };
    const ok = await emu.saveSnapshotNow('adb');
    assert.equal(ok, false, '被 emulator 明确拒绝时必须判失败');
  });

  await atest('源码级：scheduleSnapshotSave 只在真的存成功后才置 _snapSaved', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'emulator.js'), 'utf8');
    const at = src.indexOf('scheduleSnapshotSave(');
    const blk = src.slice(at, at + 1800);
    assert.ok(/this\._snapSaved\s*=\s*await this\.saveSnapshotNow/.test(blk), '不能再无条件写 true');
    assert.ok(/_snapshotUpdated\(before\)/.test(src), '必须对比保存前后 snapshot.pb 指纹');
  });

  console.log('\n[接管来的实例：running() 之外还要有 isAlive()]');

  await atest('接管后 running() 仍为 false，但 isAlive() 承认它在跑', async () => {
    const emu = makeEmu();
    emu.proc = null;
    assert.equal(emu.running(), false, '没有本进程句柄');
    assert.equal(emu.adopted, false);
    emu.markAdopted(5554, 'emulator-5554');
    assert.equal(emu.adopted, true, '接管后要记下来');
    emu._anyEmulatorPortAlive = async () => true;
    assert.equal(await emu.isAlive(), true, '端口还活着就是活着');
  });

  await atest('接管实例已经关机时 isAlive() 返回 false，并清掉标记', async () => {
    const emu = makeEmu();
    emu.proc = null;
    emu.markAdopted(5554, 'emulator-5554');
    emu._anyEmulatorPortAlive = async () => false;
    assert.equal(await emu.isAlive(), false);
    assert.equal(emu.adopted, false, '机器没了就不该继续假装接管中');
  });

  await atest('没有接管也没有句柄时不会去探测端口', async () => {
    const emu = makeEmu();
    emu.proc = null;
    let probed = 0;
    emu._anyEmulatorPortAlive = async () => { probed += 1; return true; };
    assert.equal(await emu.isAlive(), false);
    assert.equal(probed, 0, '什么都没跑时不该多花一次 TCP 探测');
  });

  await atest('源码级：快照与方向自愈不能再只用 running() 当闸门', () => {
    const emuSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'emulator.js'), 'utf8');
    const engSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'engine.js'), 'utf8');
    const snapAt = emuSrc.indexOf('scheduleSnapshotSave(');
    assert.ok(/await this\.isAlive\(\)/.test(emuSrc.slice(snapAt, snapAt + 900)),
      'scheduleSnapshotSave 要用 isAlive');
    const healAt = engSrc.indexOf('async _healOrientation(');
    assert.ok(/await this\.emulator\.isAlive\(\)/.test(engSrc.slice(healAt, healAt + 400)),
      '_healOrientation 要用 isAlive');
    assert.ok(/markAdopted/.test(engSrc), 'adoptExisting 要标记接管');
  });

  console.log('\n[1TB 数据分区：resize2fs 超时按镜像大小给]');

  await atest('源码级：resize2fs 不再写死 180s，且超时报错可读', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'emulator.js'), 'utf8');
    const at = src.indexOf('_resize2fs(img) {');
    assert.ok(at > 0, '找不到 _resize2fs 定义');
    const blk = src.slice(at, at + 1200);
    assert.ok(!/timeout:\s*180000\s*,/.test(blk), '不能再固定 180s（1TB 会被中途 kill）');
    assert.ok(/Math\.max\(180000/.test(blk), '超时下限仍是 3 分钟');
    assert.ok(/r\.error/.test(blk), '超时要给出 error 文本，而不是把 null 抛给用户');
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('  异常：', e.stack || e.message);
  process.exit(1);
});
