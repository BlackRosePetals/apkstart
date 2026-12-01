'use strict';
/**
 * 版本号比较的回归测试。
 *
 * 这里守的是一条很隐蔽但影响面很大的路径：装了预发布版的用户
 * 必须能收到正式版更新。旧实现把 '-' 之后的部分当成数组元素直接比字符串，
 * cmpVer('0.6.6', '0.6.6-beta') 返回 1，于是 「beta 用户永远停在 beta」。
 *
 * 运行：node test/version-test.js
 */
const assert = require('assert/strict');
const { cmpVer, parseVer, splitVer } = require('../src/core/version');

let passed = 0;
let failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); }
}

console.log('\n[版本比较 · 基本]');

test('v 前缀与不等位长都能比', () => {
  assert.equal(cmpVer('v0.6.6', '0.6.5'), 1);
  assert.equal(cmpVer('0.6.5', 'v0.6.6'), -1);
  assert.equal(cmpVer('1.2', '1.2.0'), 0);
  assert.equal(cmpVer('0.6.10', '0.6.9'), 1, '10 > 9 必须是数值比较');
});

console.log('\n[版本比较 · 预发布]');

test('正式版高于同号预发布版（beta 用户能收到正式版）', () => {
  assert.equal(cmpVer('0.6.6', '0.6.6-beta'), 1, '0.6.6 > 0.6.6-beta');
  assert.equal(cmpVer('0.6.6-beta', '0.6.6'), -1);
  assert.equal(cmpVer('v0.6.6', '0.6.6-rc.1'), 1);
});

test('预发布之间按字典序', () => {
  assert.equal(cmpVer('1.0.0-beta.2', '1.0.0-beta.1'), 1);
  assert.equal(cmpVer('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.equal(cmpVer('1.0.0-rc.1', '1.0.0-beta.9'), 1);
});

test('构建元数据不参与比较', () => {
  assert.equal(cmpVer('1.0.0+build7', '1.0.0'), 0);
  assert.equal(cmpVer('1.0.0+build7', '1.0.1'), -1);
});

console.log('\n[版本比较 · 解析]');

test('splitVer 拆出主版本与预发布标记', () => {
  assert.deepEqual(splitVer('v0.3.2').nums, [0, 3, 2]);
  assert.equal(splitVer('v0.3.2').pre, '');
  assert.deepEqual(splitVer('0.3.2-preview.1').nums, [0, 3, 2]);
  assert.equal(splitVer('0.3.2-preview.1').pre, 'preview.1');
  assert.equal(splitVer('1.0.0+build').pre, '');
});

test('parseVer 仍返回旧的数字数组形态', () => {
  assert.deepEqual(parseVer('v0.6.5'), [0, 6, 5]);
  assert.deepEqual(parseVer(''), []);
  assert.deepEqual(parseVer(null), []);
});

test('空值不会抛异常', () => {
  assert.equal(cmpVer('', ''), 0);
  assert.equal(cmpVer(null, undefined), 0);
  assert.equal(cmpVer('0.0.1', ''), 1);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exit(failed ? 1 : 0);
