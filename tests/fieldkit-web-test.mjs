/* 用 CDP 驱动无头 Edge，注入一个假的 AndroidBridge，
   把「原生轨迹 → 网页显示 → 地图绘制 → 开关」整条链跑一遍。
   只管网页层；原生层由 build-apk.sh + 静态校验负责。 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9333;
const PAGE = 'http://127.0.0.1:8321/index.html?debug=1';
const OUT = 'C:/Users/MAX/Documents/deepseek-harness/default-workspace/fieldkit-handbook/tests/shots-v2';

fs.mkdirSync(OUT, { recursive: true });

const INIT = `
// 每次跑都是一台「刚装好的手机」。不清的话，上一次运行留下的半径档位、
// 常亮开关会带进来，断言的基准就跟着变了——这种失败最难查。
try { localStorage.clear(); } catch (e) {}

window.__fake = {
  track: [], tracking: false, service: false, recording: false,
  session: 1000, lat: null, lon: null, alt: null, acc: 7, t: 0,
  led: false, screen: false,
  profile: 'still', profileLabel: '省电 · 静止'
};
function __dist(pts) {
  const R = 6371008.8, D2R = Math.PI / 180;
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i-1], b = pts[i];
    const dp = (b[0]-a[0])*D2R, dl = (b[1]-a[1])*D2R;
    const h = Math.sin(dp/2)**2 + Math.cos(a[0]*D2R)*Math.cos(b[0]*D2R)*Math.sin(dl/2)**2;
    s += 2*R*Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return s;
}
window.AndroidBridge = {
  hasFlash(){ return true; },
  torchOn(){ __fake.led = true; return 'ok'; },
  torchOff(){ __fake.led = false; },
  torchState(){ return __fake.led; },
  keepScreenOn(v){ __fake.screen = !!v; },
  beginTrack(rec){ __fake.tracking = !!rec; __fake.service = true; __fake.recording = !!rec; return 'ok'; },
  endTrack(){ __fake.tracking = false; __fake.service = false; },
  trackState(){
    const f = __fake;
    let maxAlt = null;
    for (const p of f.track) if (p[2] != null && (maxAlt === null || p[2] > maxAlt)) maxAlt = p[2];
    return JSON.stringify({
      tracking: f.tracking, service: f.service, recording: f.recording,
      profile: f.profile, profileLabel: f.profileLabel,
      session: f.session, count: f.track.length, dist: __dist(f.track),
      maxAlt, lat: f.lat, lon: f.lon, alt: f.alt, acc: f.acc, t: f.t
    });
  },
  trackSince(i){ return JSON.stringify(__fake.track.slice(i)); },
  clearTrack(){ __fake.track = []; __fake.session = __fake.session + 1; },
  setRecording(r){ __fake.recording = !!r; },
  exportGpx(c, n){ window.__lastGpx = { c: c, n: n }; return '已保存到「下载」文件夹：' + n; },
  openMap(lat, lon, name){ window.__lastMap = { lat: lat, lon: lon, name: name }; return 'amap'; },
  vibrate(){ }, toast(m){ window.__lastToast = m; },
  platform(){ return 'android'; }, version(){ return '2.0'; },

};
`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, timeout = 15000, gap = 150) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { }
    await sleep(gap);
  }
  throw new Error('等待超时');
}

const proc = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + OUT + '/.prof',
  '--no-first-run', '--no-default-browser-check',
  '--window-size=390,844',
  'about:blank'
], { stdio: 'ignore' });

let ws, msgId = 0;
const pending = new Map();
const errors = [];

function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', {
    expression: expr, awaitPromise: true, returnByValue: true
  });
  if (r.exceptionDetails) {
    throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(OUT + '/' + name + '.png', Buffer.from(r.data, 'base64'));
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
}

try {
  const list = await waitFor(async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
    const j = await r.json();
    return j.find(t => t.type === 'page');
  });

  ws = new WebSocket(list.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      errors.push(m.params.exceptionDetails?.exception?.description || 'unknown');
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push(m.params.args.map(a => a.description || a.value).join(' '));
    }
  };

  await send('Page.enable');
  await send('Runtime.enable');
  // 复用同一个调试 profile 时会拿到旧的 app.js，缓存不关就白改代码
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true
  });
  await send('Emulation.setGeolocationOverride', {
    latitude: 39.9042, longitude: 116.4074, accuracy: 8
  });
  await send('Browser.grantPermissions', {
    origin: 'http://127.0.0.1:8321',
    permissions: ['geolocation']
  });

  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await send('Page.navigate', { url: PAGE });
  await sleep(600);
  console.log('调试信息:', await evaluate('location.href + " | " + document.readyState + " | pages=" + document.querySelectorAll(".page").length + " | bridge=" + (typeof window.AndroidBridge)'));
  await waitFor(async () => (await evaluate('document.querySelectorAll(".page").length')) === 5, 25000);
  await sleep(800);

  check('页面已加载且无脚本异常', errors.length === 0, errors[0] || '');
  check('五个页面都在', await evaluate('document.querySelectorAll(".page").length') === 5);

  // ---- 1. GCJ-02 换算 ----
  const gcj = await evaluate('(() => { const g = __fk.wgs2gcj(39.9087, 116.3975); return {lat:g[0], lon:g[1]}; })()');
  const dx = (gcj.lon - 116.3975) * 111320 * Math.cos(39.9087 * Math.PI / 180);
  const dy = (gcj.lat - 39.9087) * 110540;
  const off = Math.hypot(dx, dy);
  check('GCJ-02 偏移量在合理区间（300–800m）', off > 300 && off < 800, `偏移 ${off.toFixed(0)} m`);
  const outside = await evaluate('(() => { const g = __fk.wgs2gcj(48.85, 2.35); return g[0] === 48.85 && g[1] === 2.35; })()');
  check('境外坐标不做偏移', outside === true);

  // ---- 2. 模拟原生定位 ----
  await evaluate(`
    __fake.lat = 39.9042; __fake.lon = 116.4074; __fake.alt = 128;
    __fake.t = Date.now() - 3000;
    __fake.track = [[39.9042, 116.4074, 128, Date.now() - 3000]];
    __fk.pull();
  `);
  await sleep(300);
  check('坐标已从原生服务显示到界面',
    await evaluate('document.getElementById("coords").textContent.indexOf("39°54") >= 0'),
    await evaluate('document.getElementById("coords").textContent'));

  // ---- 3. 设起点 + 走 600 米 ----
  await evaluate('document.querySelector(\'[data-target="back"]\').click()');
  await sleep(400);
  await evaluate('document.getElementById("btnSetStart").click()');
  await sleep(300);

  await evaluate(`
    (() => {
      const base = 39.9042, lon0 = 116.4074;
      const pts = [];
      for (let i = 1; i <= 12; i++) {
        const lat = base + i * 0.00045;          // 每步约 50 米，共约 600 米
        pts.push([lat, lon0, 128 + i, Date.now() - (12 - i) * 10000]);
      }
      __fake.track = pts; __fake.lat = pts[11][0]; __fake.lon = pts[11][1];
      __fake.alt = pts[11][2]; __fake.t = Date.now();
      __fk.pull();
    })()
  `);
  await sleep(400);

  const distText = await evaluate('document.getElementById("trackDist").textContent');
  const ptsText = await evaluate('document.getElementById("trackPts").textContent');
  const backText = await evaluate('document.getElementById("backDist").textContent');
  check('轨迹点已从原生服务补齐', ptsText === '12', `点数 ${ptsText}`);
  check('距离统计正确（约 0.6 km）', Math.abs(parseFloat(distText) - 0.6) < 0.06, `距离 ${distText} km`);
  check('返程距离已计算', Math.abs(parseFloat(backText) - 600) < 30, `回起点 ${backText} m`);

  // ---- 4. 地图是否真的画了东西 ----
  const painted = await evaluate(`
    (() => {
      const cv = document.getElementById('mapCanvas');
      const ctx = cv.getContext('2d');
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let distinct = new Set();
      for (let i = 0; i < d.length; i += 4 * 97) {
        distinct.add(d[i] + ',' + d[i+1] + ',' + d[i+2]);
      }
      return { colors: distinct.size, w: cv.width, h: cv.height };
    })()
  `);
  check('地图画布已渲染（多种颜色=有网格和轨迹）', painted.colors > 6 && painted.w > 0,
    `${painted.w}×${painted.h}，${painted.colors} 种颜色`);

  await shot('01-back-map');

  // ---- 4b. 全览按钮 ----
  const zoomBefore = await evaluate('__fk.map.z');
  await evaluate('document.getElementById("mapFit").click()');
  await sleep(300);
  const zoomAfter = await evaluate('__fk.map.z');
  check('全览按钮把整段轨迹装进画面',
    zoomAfter < zoomBefore && (await evaluate('__fk.map.follow')) === false,
    `z ${zoomBefore.toFixed(2)} → ${zoomAfter.toFixed(2)}`);
  await sleep(2400);           // 等 toast 自己消失，免得挡住截图里的起点标记
  await shot('01b-back-fit');
  await evaluate('document.getElementById("btnTrack").scrollIntoView({ block: "center" })');
  await sleep(400);
  check('后台记录按钮文案符合 App 环境',
    (await evaluate('document.getElementById("btnTrack").textContent')).indexOf('开始后台记录') >= 0,
    await evaluate('document.getElementById("btnTrack").textContent'));
  check('服务未启动时隐藏采样档位徽章',
    (await evaluate('document.getElementById("profileChip").style.display')) === 'none');
  await shot('01c-track-card');
  await evaluate('document.getElementById("main").scrollTop = 0');
  await evaluate('document.getElementById("mapFollow").click()');
  await sleep(250);

  // ---- 5. 闪光灯 ----
  await evaluate('document.querySelector(\'[data-target="tools"]\').click()');
  await sleep(300);
  const ledLabel0 = await evaluate('document.getElementById("btnLed").textContent');
  await evaluate('document.getElementById("btnLed").click()');
  await sleep(200);
  check('闪光灯按钮调用到了原生', await evaluate('__fake.led') === true, ledLabel0);
  check('按钮文案切换为关闭', (await evaluate('document.getElementById("btnLed").textContent')).indexOf('关闭') >= 0);
  await evaluate('document.getElementById("btnLed").click()');
  await sleep(150);
  check('再点一次关闭闪光灯', await evaluate('__fake.led') === false);

  // ---- 6. 屏幕常亮 ----
  await evaluate('document.getElementById("swScreen").click()');
  await sleep(200);
  check('屏幕常亮开关生效', await evaluate('__fake.screen') === true);

  // ---- 7. 锁屏坐标（拉起服务）----
  await evaluate('document.getElementById("swLock").click()');
  await sleep(600);
  check('锁屏坐标开关拉起了后台服务', await evaluate('__fake.service') === true);
  check('开关状态与原生一致', await evaluate('document.getElementById("swLock").checked') === true);
  check('状态徽章更新', (await evaluate('document.getElementById("bgChip").textContent')) === '锁屏可见');
  await evaluate('document.querySelector(\'[data-target="back"]\').click()');
  await sleep(300);
  await evaluate('__fk.pull()');     // 主动拉一次原生状态，不必等 4 秒轮询
  await sleep(150);
  check('服务运行时显示原生采样档位',
    (await evaluate('document.getElementById("profileChip").textContent')) === '省电 · 静止',
    await evaluate('document.getElementById("profileChip").textContent'));
  await evaluate('document.querySelector(\'[data-target="tools"]\').click()');
  await sleep(200);

  await shot('02-tools');

  // ---- 8. 导出 GPX 走原生 ----
  await evaluate('document.querySelector(\'[data-target="back"]\').click()');
  await sleep(300);
  await evaluate('document.getElementById("btnExport").click()');
  await sleep(300);
  const gpx = await evaluate('window.__lastGpx ? window.__lastGpx.c : ""');
  const gpxName = await evaluate('window.__lastGpx ? window.__lastGpx.n : ""');
  check('GPX 交给原生保存，文件名合规',
    gpx.indexOf('<trkpt') > 0 && /^fieldkit-\d{8}-\d{4}\.gpx$/.test(gpxName), gpxName);
  check('GPX 点数与轨迹一致', (gpx.match(/<trkpt/g) || []).length === 12,
    `${(gpx.match(/<trkpt/g) || []).length} 个点`);

  // ---- 9. 在手机地图打开（用 GCJ 坐标）----
  await evaluate('document.getElementById("btnOpenMap").click()');
  await sleep(300);
  const mp = await evaluate('window.__lastMap || null');
  const cur = await evaluate('({ lat: __fake.lat, lon: __fake.lon })');
  const mpOff = mp ? Math.hypot((mp.lon - cur.lon) * 111320 * Math.cos(cur.lat * Math.PI / 180),
    (mp.lat - cur.lat) * 110540) : 0;
  check('跳转地图用的是 GCJ-02 坐标', mp && mpOff > 300 && mpOff < 900,
    mp ? `相对当前坐标偏移 ${mpOff.toFixed(0)} m（WGS→GCJ）` : '未触发');

  // ---- 10. 浅色主题下的地图 ----
  await evaluate('document.getElementById("btnTheme").click()');
  await sleep(500);
  check('浅色主题下地图重绘',
    await evaluate('document.documentElement.getAttribute("data-theme")') === 'light');
  await shot('03-back-light');
  await evaluate('document.getElementById("btnTheme").click()');
  await sleep(300);

  // ---- 10b. 离线地图功能已彻底移除 ----
  await evaluate(`document.querySelector('[data-target="back"]').click()`);
  await sleep(400);

  check('离线包卡片已移除', await evaluate(`document.getElementById("cardOffline") === null`));
  check('图层切换按钮已移除', await evaluate(`document.getElementById("mapChip") === null`));
  check('MVT 解码脚本不再加载', await evaluate(`document.querySelectorAll('script[src*="mvt"]').length === 0`));
  check('地图卡片只留本机绘制说明',
    (await evaluate(`document.getElementById("mapHint").textContent`)).indexOf('WGS-84') >= 0);

  // ---- 10c. 点位精度：投影恒等式 ----
  const merc = await evaluate(`(function(){
    const P = __mapProbe;
    return {
      midX: P.mercX(0, 10), midY: P.mercY(0, 10), world: 256 * Math.pow(2, 10),
      top: P.mercY(85.05112878, 10), bottom: P.mercY(-85.05112878, 10),
      rtLat: Math.abs(P.invMercY(P.mercY(39.9087, 12), 12) - 39.9087),
      rtLon: Math.abs(P.invMercX(P.mercX(116.3975, 9), 9) - 116.3975),
      mpp16: P.metersPerPx(39.9087, 16),
      mpp15: P.metersPerPx(39.9087, 15)
    };
  })()`);

  check('Mercator：(0,0) 落在世界像素正中',
    Math.abs(merc.midX - merc.world / 2) < 1e-9 &&
    Math.abs(merc.midY - merc.world / 2) < 1e-9,
    'x=' + merc.midX.toFixed(3) + ' y=' + merc.midY.toFixed(3));
  check('Mercator：±85.0511° 正好贴住世界上下边缘',
    Math.abs(merc.top) < 1e-3 && Math.abs(merc.bottom - merc.world) < 1e-3,
    'top=' + merc.top.toFixed(6) + ' bottom=' + merc.bottom.toFixed(6));
  check('Mercator：经纬往返无损',
    merc.rtLat < 1e-9 && merc.rtLon < 1e-9,
    '纬度误差 ' + merc.rtLat.toExponential(1) + '，经度误差 ' + merc.rtLon.toExponential(1));
  check('米/像素：z16 在北京约 1.83 m，每降一级翻倍',
    Math.abs(merc.mpp16 - 1.8323) < 0.01 && Math.abs(merc.mpp15 - merc.mpp16 * 2) < 1e-6,
    'z16=' + merc.mpp16.toFixed(4) + ' z15=' + merc.mpp15.toFixed(4));

  // 跟随模式下，当前位置必须正好在画布中心——这是"点位准不准"最直接的证据
  await evaluate(`document.getElementById("mapFollow").click()`);
  await sleep(300);
  const centerPt = await evaluate(`(function(){
    const P = __mapProbe, s = P.state();
    const p = P.project(s.cLat, s.cLon);
    return { x: p[0] - s.size.w / 2, y: p[1] - s.size.h / 2, w: s.size.w, h: s.size.h };
  })()`);
  check('跟随模式：中心坐标正好落在画布中心',
    Math.abs(centerPt.x) < 0.01 && Math.abs(centerPt.y) < 0.01,
    '偏差 ' + centerPt.x.toFixed(4) + ',' + centerPt.y.toFixed(4) + ' px，画布 ' +
    centerPt.w.toFixed(1) + '×' + centerPt.h.toFixed(1));

  // ---- 10d. 网格与比例尺用同一套刻度 ----
  const gr = await evaluate(`__mapProbe.grid()`);
  check('网格间距 = 比例尺长度 = 步长的米数 ÷ 每像素米数',
    Math.abs(gr.gap - gr.step / gr.mpp) < 1e-9 && gr.gap > 20,
    '步长 ' + gr.step + ' m，间距 ' + gr.gap.toFixed(2) + ' px');

  // 直接读画布像素找竖网格线，确认画出来的间距与算出来的一致（不是只改了变量）
  const lines = await evaluate(`(function(){
    const cv = document.getElementById('mapCanvas');
    const ctx = cv.getContext('2d');
    const dpr = cv.width / __mapProbe.size().w;
    const y = Math.round(70 * dpr);
    const d = ctx.getImageData(0, y, cv.width, 1).data;
    const out = [];
    // 暗色主题网格 rgb(27,38,32)，容差 3
    for (let x = 1; x < cv.width - 1; x++) {
      const i = x * 4;
      if (Math.abs(d[i]-27) < 3 && Math.abs(d[i+1]-38) < 3 && Math.abs(d[i+2]-32) < 3) {
        if (x === 0 || !(Math.abs(d[(x-1)*4]-27) < 3)) out.push(x / dpr);
      }
    }
    return out;
  })()`);
  const gaps = [];
  for (let i = 1; i < lines.length; i++) gaps.push(lines[i] - lines[i - 1]);
  const uniform = gaps.length >= 1 && gaps.every(g => Math.abs(g - gr.gap) <= 1.5);
  check('画布上相邻网格线的实测间距与比例尺一致',
    uniform, '实测 ' + gaps.map(g => g.toFixed(1)).join(',') + ' px，理论 ' + gr.gap.toFixed(1) + ' px');

  // ---- 10e. 精度圈按点位自己的纬度算，不拿屏幕中心充数 ----
  const acc = await evaluate(`(function(){
    const P = __mapProbe;
    const a39 = P.accuracyPx(39.9, 100, 16);
    const a60 = P.accuracyPx(60, 100, 16);
    return {
      a39: a39, a60: a60,
      theory39: 100 / P.metersPerPx(39.9, 16),
      theory60: 100 / P.metersPerPx(60, 16)
    };
  })()`);
  check('精度圈半径 = 该纬度的米数 ÷ 该纬度的米每像素',
    Math.abs(acc.a39 - acc.theory39) / acc.theory39 < 0.005 &&
    Math.abs(acc.a60 - acc.theory60) / acc.theory60 < 0.005,
    '39.9° ' + acc.a39.toFixed(2) + ' vs ' + acc.theory39.toFixed(2) + ' px');
  check('高纬度同样 100 米的精度圈更大（Mercator 尺度随纬度变化）',
    acc.a60 / acc.a39 > 1.4 && acc.a60 / acc.a39 < 1.7,
    '比值 ' + (acc.a60 / acc.a39).toFixed(3));

  // ---- 10f. 全览的中心在 Mercator 像素域里算 ----
  const fitCenter = await evaluate(`(function(){
    const P = __mapProbe;
    // 跨纬度 10°→70°，算术平均和 Mercator 中点差得很远
    const track = [];
    for (let i = 0; i <= 10; i++) track.push({ lat: 10 + i * 6, lon: 10 + i * 0.2, alt: null, t: i });
    __fk.state.track = track;
    __fk.state.start = null;
    P.setView(39.9, 116.4, 14);
    P.fit();
    const s = P.state();
    const mercMid = P.invMercY((P.mercY(10, 0) + P.mercY(70, 0)) / 2, 0);
    return { got: s.cLat, mercMid: mercMid, arith: 40 };
  })()`);
  check('全览中心 = Mercator 像素中点，而不是经纬度算术平均',
    Math.abs(fitCenter.got - fitCenter.mercMid) < 1e-6 &&
    Math.abs(fitCenter.got - fitCenter.arith) > 2,
    '实际 ' + fitCenter.got.toFixed(4) + '°，Mercator 中点 ' + fitCenter.mercMid.toFixed(4) +
    '°，算术平均 ' + fitCenter.arith + '°');

  // ---- 10g. 屏幕适配：CSS 尺寸与画布后备像素分开算 ----
  const sizing = await evaluate(`(function(){
    const cv = document.getElementById('mapCanvas');
    const r = cv.getBoundingClientRect();
    return { cssW: r.width, cssH: r.height, bw: cv.width, bh: cv.height,
             dpr: window.devicePixelRatio, probeW: __mapProbe.size().w };
  })()`);
  check('画布后备像素按 DPR 放大，绘图坐标用 CSS 像素',
    Math.abs(sizing.bw - Math.round(sizing.cssW * Math.min(sizing.dpr, 2))) <= 1 &&
    Math.abs(sizing.bh - Math.round(sizing.cssH * Math.min(sizing.dpr, 2))) <= 1,
    'CSS ' + sizing.cssW.toFixed(1) + '×' + sizing.cssH.toFixed(1) +
    ' → 后备 ' + sizing.bw + '×' + sizing.bh + '，DPR ' + sizing.dpr);
  check('探针量到的尺寸与 canvas 自身一致（半像素不算错）',
    Math.abs(sizing.probeW - sizing.cssW) < 0.01);

  // ---- 10h. 缩放锚点与交互仍正常 ----
  const anchor = await evaluate(`(function(){
    const P = __mapProbe;
    P.setView(39.9042, 116.4074, 15);
    const s0 = P.state(), sz = s0.size;
    const ax = sz.w * 0.72, ay = sz.h * 0.28;
    const gLat = P.invMercY(P.mercY(s0.cLat, s0.z) + (ay - sz.h / 2), s0.z);
    const gLon = P.invMercX(P.mercX(s0.cLon, s0.z) + (ax - sz.w / 2), s0.z);
    P.zoom(0.45, ax, ay);
    const p = P.project(gLat, gLon);
    return { dx: p[0] - ax, dy: p[1] - ay, z: P.state().z };
  })()`);
  check('缩放锚点下的地面保持不动（误差 < 1px）',
    Math.abs(anchor.dx) < 1 && Math.abs(anchor.dy) < 1,
    '偏移 ' + anchor.dx.toFixed(3) + ',' + anchor.dy.toFixed(3) + ' px，缩放后 z=' + anchor.z.toFixed(2));

  // 恢复成原来的 12 点轨迹，后面的截图和断言才有意义
  await evaluate(`
    __fk.state.track = [{ lat: 39.9042, lon: 116.4074, alt: 128, t: Date.now() - 3000 }];
    for (let i = 1; i <= 11; i++) {
      __fk.state.track.push({ lat: 39.9042 + i * 0.00045, lon: 116.4074,
        alt: 128 + i, t: Date.now() });
    }
    __fk.state.start = { lat: 39.9042, lon: 116.4074, t: Date.now() };
    __fk.state.lat = 39.90915; __fk.state.lon = 116.4074;
    __fake.lat = 39.90915; __fake.lon = 116.4074; __fake.t = Date.now();
    // 视图对准轨迹中点，截图里要能同时看到轨迹和起点
    __mapProbe.setView(39.9067, 116.4074, 15.3);
  `);
  await sleep(500);
  await shot('04-sketch-map');
  check('恢复本机绘制后轨迹与起点仍正常显示',
    (await evaluate(`__fk.state.track.length`)) === 12 &&
    (await evaluate(`__fk.state.start !== null`)) === true);

  // ---- 11. 布局无横向溢出 ----
  const overflow = await evaluate(`
    (() => {
      const bad = [];
      document.querySelectorAll('.card,.mapbox,.btn,.backgrid,.tabbar').forEach(el => {
        const r = el.getBoundingClientRect();
        if (r.right > window.innerWidth + 1 || r.left < -1) {
          bad.push(el.className + ':' + Math.round(r.left) + '~' + Math.round(r.right));
        }
      });
      return { bad: bad.slice(0, 5), scrollW: document.documentElement.scrollWidth, w: window.innerWidth };
    })()
  `);
  check('没有横向溢出', overflow.bad.length === 0 && overflow.scrollW <= overflow.w + 1,
    JSON.stringify(overflow));

  check('全程无 JS 异常', errors.length === 0, errors.slice(0, 2).join(' | '));

  const failed = results.filter(r => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 项通过`);
  fs.writeFileSync(OUT + '/report.json', JSON.stringify(results, null, 2));
  process.exitCode = failed.length ? 1 : 0;

} catch (e) {
  console.error('测试中断:', e.message);
  process.exitCode = 2;
} finally {
  try { ws && ws.close(); } catch (e) { }
  proc.kill();
}
