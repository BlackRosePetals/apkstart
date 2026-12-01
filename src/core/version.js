'use strict';
/**
 * 版本号比较。独立成模块，避免 updater ↔ sources 互相 require 形成循环依赖。
 */

/**
 * 拆成「主版本数字」和「预发布标记」。
 *
 *   v0.3.2            → nums [0,3,2], pre ''
 *   0.3.2-preview.1   → nums [0,3,2], pre 'preview.1'
 *   1.0.0+build7      → nums [1,0,0],  pre ''     （+ 后面是构建元数据，不参与比较）
 *
 * 旧实现把 '-' 之后的部分当成数组里的一个元素直接比字符串，于是
 * cmpVer('0.6.6', '0.6.6-beta') 返回 1（认为正式版更旧），
 * 结果是**装了预发布版的用户永远收不到正式版更新**。
 */
function splitVer(v) {
  const s = String(v == null ? '' : v).trim().replace(/^v/i, '');
  const noBuild = s.split('+')[0];
  const dash = noBuild.indexOf('-');
  const core = dash >= 0 ? noBuild.slice(0, dash) : noBuild;
  const pre = dash >= 0 ? noBuild.slice(dash + 1) : '';
  const nums = core
    .split(/[._]/)
    .map((x) => (/^\d+$/.test(x) ? Number(x) : NaN))
    .filter((n) => Number.isFinite(n));
  return { nums, pre };
}

/** 只为兼容旧调用方：返回主版本数字数组 */
function parseVer(v) {
  return splitVer(v).nums;
}

/** a>b 返回 1，a<b 返回 -1，相等 0 */
function cmpVer(a, b) {
  const A = splitVer(a);
  const B = splitVer(b);
  const n = Math.max(A.nums.length, B.nums.length);
  for (let i = 0; i < n; i += 1) {
    const x = A.nums[i] || 0;   // 缺失的段按 0 补齐：1.2 == 1.2.0
    const y = B.nums[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  // 主版本相同：没有预发布标记的更高（0.6.6-beta < 0.6.6）
  if (A.pre === B.pre) return 0;
  if (!A.pre) return 1;
  if (!B.pre) return -1;
  return A.pre < B.pre ? -1 : 1;
}

module.exports = { parseVer, splitVer, cmpVer };
