'use strict';
/**
 * 纯几何换算（零依赖，可在无 Electron 的 CI/Node 环境直接 require 测试）。
 *
 * Electron 的 screen / BrowserWindow 坐标一律是 DIP（设备无关像素）；而窗口代理
 * agent.ps1 顶层声明了 per-monitor v2 DPI 感知，它调用的 Win32 SetWindowPos 收到
 * 的是物理像素。二者混用，在 125% / 150% 缩放下就是「窗口只显示一半 / 偏到角落 /
 * 点击错位」（issue #99）。嵌入模式的 _rect() 早已乘过 scaleFactor，这里把同一
 * 个换算抽出来，供独立窗口模式复用并单独测试。
 */

/**
 * 把一块 DIP 矩形换算成物理像素。
 * @param {{x:number,y:number,w:number,h:number}} rect DIP 逻辑像素矩形
 * @param {number} [scaleFactor] 缩放比；1 / 缺省时原样返回（同一对象，零开销）
 * @returns {{x:number,y:number,w:number,h:number}} 物理像素矩形
 */
function physicalRect(rect, scaleFactor) {
  const k = Number(scaleFactor) || 1;
  if (!rect || k === 1) return rect;
  return {
    x: Math.round(rect.x * k),
    y: Math.round(rect.y * k),
    w: Math.round(rect.w * k),
    h: Math.round(rect.h * k),
  };
}

/**
 * 把窗口尺寸夹进屏幕可用区，并算出居中坐标。
 *
 * 为什么要单独做一层：主窗口原来是写死的 1140×740 / min 900×560。这在开发机
 * （1920×1080@100%，逻辑 1920×1080）上正好，但换到别的 PC 就会出事：
 *   - 1366×768 @150% → workArea 只有 911×512 逻辑像素，740 高的窗口有 228px
 *     在屏幕外，而 minHeight=560 又比整个可用高度还大，用户**没法把窗口缩小**
 *     → 底部的「开始 / 设置」按钮永远点不到，表现就是“软件打不开/界面不全”。
 *   - 1920×1080 @200% → 960×540，同样装不下 740。
 *   - 1280×720 @100% → 可用 1280×680，高度差 60px。
 *
 * 所以窗口尺寸必须以 workArea 为准，且 minWidth/minHeight 也必须被压到可用区
 * 以内 —— 只压初始尺寸不压最小尺寸，用户一拖动窗口又会跳回去。
 *
 * 纯函数，不依赖 Electron，便于在 CI 里直接测。
 *
 * @param {{width?:number,height?:number}} size 期望的客户区尺寸（DIP）
 * @param {{x?:number,y?:number,width?:number,height?:number}} area 显示器 workArea（DIP）
 * @param {{margin?:number,minWidth?:number,minHeight?:number}} [opts]
 * @returns {{width:number,height:number,minWidth:number,minHeight:number,x:number,y:number}}
 */
function fitWindow(size, area, opts = {}) {
  const margin = Number.isFinite(opts.margin) ? Math.max(0, opts.margin) : 24;
  const aw = Math.max(1, Number(area && (area.width || area.w)) || 1920);
  const ah = Math.max(1, Number(area && (area.height || area.h)) || 1080);
  const ax = Number(area && area.x) || 0;
  const ay = Number(area && area.y) || 0;

  // 可用区：四周留白，但给一个下限，避免极小屏算出 0
  const availW = Math.max(320, aw - margin * 2);
  const availH = Math.max(240, ah - margin * 2);

  const wantW = Number(size && size.width) || 1140;
  const wantH = Number(size && size.height) || 740;
  const width = Math.round(Math.min(wantW, availW));
  const height = Math.round(Math.min(wantH, availH));

  // 最小尺寸不能超过可用区，也不能超过窗口本身（否则 Windows 会把窗口撑大）
  const minWidth = Math.round(Math.min(
    Number(opts.minWidth) || 640, availW, width,
  ));
  const minHeight = Math.round(Math.min(
    Number(opts.minHeight) || 480, availH, height,
  ));

  return {
    width,
    height,
    minWidth: Math.max(320, minWidth),
    minHeight: Math.max(240, minHeight),
    x: Math.round(ax + (aw - width) / 2),
    y: Math.round(ay + (ah - height) / 2),
  };
}

module.exports = { physicalRect, fitWindow };
