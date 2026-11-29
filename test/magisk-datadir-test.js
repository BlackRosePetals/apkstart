'use strict';
/** 0.6.5 新功能单测：Magisk root + 数据目录迁移 + 1TB 容量上限 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.error(`  ✗ ${name}\n    ${e.stack || e.message}`);
  }
}

(async () => {
  console.log('[Magisk（面具）]');

  await test('ramdisk 魔数识别 gzip / lz4 / cpio / 空文件', () => {
    const magisk = require('../src/core/magisk');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mgsk-'));
    try {
      const gz = path.join(tmp, 'a.img');
      fs.writeFileSync(gz, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 1, 2, 3]));
      assert.strictEqual(magisk.sniffRamdisk(gz), 'gzip');
      const lz = path.join(tmp, 'b.img');
      fs.writeFileSync(lz, Buffer.from([0x04, 0x22, 0x4d, 0x18]));
      assert.strictEqual(magisk.sniffRamdisk(lz), 'lz4');
      const cp = path.join(tmp, 'c.img');
      fs.writeFileSync(cp, '07070100000000');
      assert.strictEqual(magisk.sniffRamdisk(cp), 'cpio-newc');
      const empty = path.join(tmp, 'd.img');
      fs.writeFileSync(empty, '');
      assert.strictEqual(magisk.sniffRamdisk(empty), 'unknown');
      assert.strictEqual(magisk.sniffRamdisk(path.join(tmp, 'missing')), 'unknown');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('parseStatus：识别 su / magisk 版本 / debuggable，且不依赖文案', () => {
    const magisk = require('../src/core/magisk');
    const rooted = magisk.parseStatus({ su: '/system/bin/su', magiskVersion: '27.0', ro: '0' });
    assert(rooted.rooted && rooted.magisk && rooted.version === '27.0');
    const suOnly = magisk.parseStatus({ su: '1', magiskVersion: '', suVersion: '27.0' });
    assert(suOnly.rooted && !suOnly.magisk);
    const clean = magisk.parseStatus({ su: '', magiskVersion: 'not found', ro: '0' });
    assert(!clean.rooted, 'not found 不应被当成 magisk 版本');
    const deb = magisk.parseStatus({ ro: '1' });
    assert(deb.debuggable);
  });

  await test('launchArgs：未开启/无效 ramdisk 一律不注入，有效才带 -ramdisk', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mgsk-args-'));
    const oldAppData = process.env.APPDATA;
    const storePath = require.resolve('../src/core/store');
    const magiskPath = require.resolve('../src/core/magisk');
    const fresh = () => {
      delete require.cache[storePath];
      delete require.cache[magiskPath];
      process.env.APPDATA = path.join(tmp, 'appdata');
      return { store: require('../src/core/store'), magisk: require('../src/core/magisk') };
    };
    try {
      const img = path.join(tmp, 'r.img');
      fs.writeFileSync(img, Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
      fresh().store.ensureDirs();

      // 关闭：即使有路径也不注入
      fresh().store.saveSettings({ engine: { magisk: { enabled: false, ramdiskPath: img } } });
      assert.deepStrictEqual(fresh().magisk.launchArgs(), []);

      // 开启 + 有效：注入 -ramdisk
      fresh().store.saveSettings({ engine: { magisk: { enabled: true, ramdiskPath: img } } });
      assert.deepStrictEqual(fresh().magisk.launchArgs(), ['-ramdisk', img]);

      // 开启 + 路径失效：静默不注入（保证仍能开机）
      fresh().store.saveSettings({ engine: { magisk: { enabled: true, ramdiskPath: path.join(tmp, 'missing') } } });
      assert.deepStrictEqual(fresh().magisk.launchArgs(), []);
    } finally {
      delete require.cache[storePath];
      delete require.cache[magiskPath];
      if (oldAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldAppData;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  console.log('\n[数据目录整体迁移]');

  await test('migrateDataDir：复制到新目录 + 写指针，旧目录保留', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ddir-'));
    const oldAppData = process.env.APPDATA;
    const storePath = require.resolve('../src/core/store');
    try {
      process.env.APPDATA = path.join(tmp, 'appdata');
      delete require.cache[storePath];
      const store = require('../src/core/store');
      store.ensureDirs();
      store.saveSettings({ uiLanguage: 'ja' });
      store.saveApps([{ package: 'com.test', label: '测试' }]);
      const original = store.DATA_DIR;
      const target = path.join(tmp, 'newdisk', 'ApkStartData');
      const r = store.migrateDataDir(target);
      assert(r.ok === true, `迁移应成功: ${r.note}`);
      assert(fs.existsSync(path.join(target, 'settings.json')), '目标应有 settings.json');
      assert(fs.existsSync(path.join(target, 'apps.json')), '目标应有 apps.json');
      assert(fs.existsSync(path.join(original, 'settings.json')), '旧目录应保留作为备份');
      const pointer = fs.readFileSync(path.join(original, 'data-dir.txt'), 'utf8').trim();
      assert.strictEqual(pointer, target, '指针文件应指向新目录');
    } finally {
      delete require.cache[storePath];
      if (oldAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldAppData;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('migrateDataDir：拒绝危险/无效目标', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ddir-bad-'));
    const oldAppData = process.env.APPDATA;
    const storePath = require.resolve('../src/core/store');
    try {
      process.env.APPDATA = path.join(tmp, 'appdata');
      delete require.cache[storePath];
      const store = require('../src/core/store');
      store.ensureDirs();
      assert(store.migrateDataDir('relative/path').ok === false, '相对路径应拒绝');
      assert(store.migrateDataDir(store.DATA_DIR).ok === false, '相同目录应拒绝');
      assert(store.migrateDataDir(path.join(store.DATA_DIR, 'child')).ok === false, '子目录应拒绝');
      assert(store.migrateDataDir(path.parse(store.DATA_DIR).root).ok === false, '盘符根目录应拒绝');
    } finally {
      delete require.cache[storePath];
      if (oldAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldAppData;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('指针文件生效：新进程读到迁移后的数据目录', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ddir-read-'));
    const oldAppData = process.env.APPDATA;
    const storePath = require.resolve('../src/core/store');
    try {
      process.env.APPDATA = path.join(tmp, 'appdata');
      delete require.cache[storePath];
      let store = require('../src/core/store');
      store.ensureDirs();
      const target = path.join(tmp, 'moved');
      assert(store.migrateDataDir(target).ok === true);
      delete require.cache[storePath];
      store = require('../src/core/store');
      assert.strictEqual(store.DATA_DIR, target, '重启后应读到迁移后的目录');
      assert(store.dataDirInfo().custom === true, '应标记为自定义目录');
    } finally {
      delete require.cache[storePath];
      if (oldAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldAppData;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  console.log('\n[1TB 容量上限]');

  await test('容量上限放宽到 1024GB，校验与 doctor 计算一致', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
    assert(/Math\.min\(1024, Number\(eng\.dataPartitionGB\)/.test(main), 'main.js 上限应为 1024');
    const doctor = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'doctor.js'), 'utf8');
    assert(/DATA_CAP_MB = 1048576/.test(doctor), 'doctor 上限应为 1TB');
    const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'index.html'), 'utf8');
    assert(/<option value="1024"/.test(html), '设置页应有 1024GB 选项');
    // ext4 用 32 位 block count，4K block 最大 16TB，1TB 在寻址范围内
    const MAX_EXT4_TB = (2 ** 32 * 4096) / (1024 ** 4);
    assert(MAX_EXT4_TB >= 1, 'ext4 4K block 应能寻址 1TB');
  });

  console.log('\n[存储 / 内存优化]');

  await test('prewarm：用户未选过时按内存决定默认，选过则尊重用户', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prewarm-'));
    const oldAppData = process.env.APPDATA;
    const storePath = require.resolve('../src/core/store');
    try {
      process.env.APPDATA = path.join(tmp, 'appdata');
      delete require.cache[storePath];
      const store = require('../src/core/store');
      store.ensureDirs();
      const fresh = store.getSettings();
      assert(fresh.engine.prewarmChosen === false, '全新安装应标记未选过');
      assert(typeof fresh.engine.prewarm === 'boolean', 'prewarm 应被自动推导');
      // 用户显式选过：即使低内存也保持
      store.saveSettings({ engine: { prewarm: true, prewarmChosen: true } });
      delete require.cache[storePath];
      const chosen = require('../src/core/store').getSettings();
      assert(chosen.engine.prewarm === true && chosen.engine.prewarmChosen === true, '用户选择应被尊重');
    } finally {
      delete require.cache[storePath];
      if (oldAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldAppData;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('存储分层清理：运行时占用盘点与可回收候选结构完整', () => {
    const layers = require('../src/core/layers');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'layers-'));
    try {
      fs.mkdirSync(path.join(tmp, 'avd', 'apkstart.avd'), { recursive: true });
      fs.mkdirSync(path.join(tmp, 'avd', 'old.avd'), { recursive: true });
      fs.writeFileSync(path.join(tmp, 'avd', 'old.avd', 'userdata.img'), Buffer.alloc(1024));
      const rep = layers.analyze(tmp, { keepAvd: 'apkstart.avd' });
      assert(Array.isArray(rep.groups) && rep.groups.length >= 4, '应有分组统计');
      assert(Array.isArray(rep.candidates), '应有可回收候选');
      assert(rep.candidates.some((c) => /old\.avd/.test(c.path)), '非活动 AVD 应被列为可回收');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  if (failed) process.exit(1);
})();
