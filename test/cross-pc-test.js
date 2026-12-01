'use strict';
/**
 * 「换一台 PC 才会炸」的回归测试。
 *
 * 这些 bug 的共同特征：在开发机（英文/ASCII 路径、大屏、本地 NTFS、单显示器）
 * 上永远不会出现，装到用户机器上才暴露，而且表现都像「软件坏了」：
 *   - 中文用户名 / 路径含 `#`、`%`、空格 → 应用图标空白、打开目录没反应；
 *   - 日文/俄文系统 → PowerShell 输出按 OEM 代码页编码，JSON 解析失败、体检空白；
 *   - 小屏 + 高缩放 → 主窗口比屏幕还高，底部按钮点不到；
 *   - 数据目录在 exFAT / 网络盘 / U 盘 → 安卓镜像写坏、起不来；
 *   - 8.3 短名被关掉 + 中文路径 → emulator 直接拒绝启动。
 *
 * 前面几类在 geometry / preflight 的测试里已经覆盖了行为，这里守住
 * 「调用方式」不再退回去：手拼 file://、渲染层直接 window.open 本地路径、
 * 主窗口写死尺寸。
 *
 * 运行：node test/cross-pc-test.js
 */
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

(() => {
  console.log('\n[跨机器 · 本地文件 URL]');

  test('pathToFileURL 会把 # % 空格和中文正确编码', () => {
    const href = pathToFileURL('D:\\我的应用#1\\图标 100%.png').href;
    assert.ok(href.startsWith('file:///D:/'), href);
    assert.ok(!href.includes('#'), '未编码的 # 会把后面全变成 fragment');
    assert.ok(!href.includes('%1\\'), '不能出现半编码的路径');
    assert.ok(/%23/.test(href), '# 应编码为 %23');
    assert.ok(/%25/.test(href), '% 应编码为 %25');
    assert.ok(/%E6%88%91/.test(href), '中文应做 UTF-8 百分号编码');
  });

  const appwin = read('src', 'core', 'appwin.js');
  test('应用窗口图标走 pathToFileURL，不再手拼 file:///', () => {
    const start = appwin.indexOf('function iconUrl(');
    const body = appwin.slice(start, start + 700);
    assert(/pathToFileURL\(/.test(body), 'iconUrl 必须用 pathToFileURL');
    assert(!/replace\(\/\\\\\/g, '\/'\)/.test(body), '不能再用「反斜杠换斜杠 + 空格换 %20」的手工拼接');
  });

  const main = read('src', 'main.js');
  test('应用列表的图标 URL 同样经过 pathToFileURL', () => {
    const start = main.indexOf("ipcMain.handle('apps:list'");
    const body = main.slice(start, start + 900);
    assert(/pathToFileURL\(/.test(body), 'apps:list 的 iconUrl 必须编码');
    assert(!/replace\(\/\\\\\/g, '\/'\)\.replace\(\/ \/g/.test(body), '不能手拼 file URL');
  });

  test('主进程提供 shell:openPath，按绝对路径校验后交给资源管理器', () => {
    assert(/ipcMain\.handle\('shell:openPath'/.test(main), '缺少 shell:openPath');
    const start = main.indexOf("ipcMain.handle('shell:openPath'");
    const body = main.slice(start, start + 600);
    assert(/path\.isAbsolute/.test(body), '必须拒绝相对路径');
    assert(/shell\.openPath/.test(body), '必须走系统 openPath');
  });

  console.log('\n[跨机器 · 渲染层打开目录]');

  const app = read('src', 'ui', 'app.js');
  test('打开数据目录走 IPC，而不是 window.open(file://)', () => {
    const start = app.indexOf("$('btnOpenData')");
    const body = app.slice(start, start + 500);
    assert(/api\.openPath\(/.test(body), '按钮应调用 api.openPath');
    assert(!/window\.open\(`file:\/\//.test(body), '不能再由渲染层拼 file://');
  });

  test('打开安卓数据目录同样走 IPC', () => {
    const start = app.indexOf("$('btnOpenAvdDir')");
    const body = app.slice(start, start + 500);
    assert(/api\.openPath\(/.test(body));
    assert(!/window\.open\(`file:\/\//.test(body));
  });

  test('preload 暴露了 openPath', () => {
    const preload = read('src', 'preload.js');
    assert(/openPath:\s*\(p\)\s*=>\s*invoke\('shell:openPath'/.test(preload));
  });

  console.log('\n[跨机器 · 命令输出编码]');

  test('所有解析 PowerShell 输出的地方都先设 UTF-8', () => {
    // preflight：一次拿全部硬件信息；doctor：显卡厂商。
    const pre = read('src', 'core', 'preflight.js');
    const doc = read('src', 'core', 'doctor.js');
    assert(/\[Console\]::OutputEncoding/.test(pre), 'preflight 必须设 OutputEncoding');
    assert(/\[Console\]::OutputEncoding/.test(doc), 'doctor 必须设 OutputEncoding');
  });

  test('显卡厂商识别是单一实现，preflight 与 doctor 不会各写一套', () => {
    const pre = read('src', 'core', 'preflight.js');
    assert(/gpuVendorOf/.test(pre), 'preflight 应复用 doctor.gpuVendorOf');
  });

  console.log('\n[跨机器 · 窗口尺寸]');

  test('主窗口/手册窗口都经过 fitWindow', () => {
    const geo = read('src', 'core', 'geometry.js');
    assert(/function fitWindow/.test(geo), 'geometry 应提供 fitWindow');
    assert(/module\.exports\s*=\s*\{\s*physicalRect,\s*fitWindow\s*\}/.test(geo), '要导出');
    const start = main.indexOf('function createWindow(');
    assert(/fitWindow\(/.test(main.slice(start, start + 1200)));
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exit(failed ? 1 : 0);
})();
