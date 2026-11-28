/* 用 CDP 驱动无头 Edge，注入一个假的 AndroidBridge，
   把「原生轨迹 → 网页显示 → 地图绘制 → 开关」整条链跑一遍。
   只管网页层；原生层由 build-apk.sh + 静态校验负责。 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9333;
const PAGE = 'http://127.0.0.1:8321/index.html?debug=1';
const OUT = 'D:/Workbuddy/2026-11-29-02-03-26/fieldkit/shots-v2';

fs.mkdirSync(OUT, { recursive: true });

/* 矢量瓦片用真数据：Python 那边按同一份规范编码出来的 MVT，
   这不是"假装有图"，解码、样式匹配、几何投影全都真的跑一遍 */
const MVT_B64 = fs.readFileSync('D:/Workbuddy/2026-11-29-02-03-26/fieldkit/tools/mvt-sample.b64', 'utf8').trim();
const MVT_ALIEN = fs.readFileSync('D:/Workbuddy/2026-11-29-02-03-26/fieldkit/tools/mvt-alien.b64', 'utf8').trim();

const INIT = `
// 每次跑都是一台「刚装好的手机」。不清的话，上一次运行留下的半径档位、
// 常亮开关会带进来，断言的基准就跟着变了——这种失败最难查。
try { localStorage.clear(); } catch (e) {}

window.__fake = {
  track: [], tracking: false, service: false, recording: false,
  session: 1000, lat: null, lon: null, alt: null, acc: 7, t: 0,
  led: false, screen: false,
  profile: 'still', profileLabel: '省电 · 静止',
  tile: null
};
window.__packs = [];
window.__tilePlan = null;
window.__SAMPLE = '${MVT_B64}';
window.__ALIEN = '${MVT_ALIEN}';
window.__vecAlien = false;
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

  /* ---- 离线瓦片包：返回可控的假数据，专门验证网页层的解析与渲染 ---- */
  tilePlan(lat, lon, km, zMin, zMax, format){
    window.__tilePlan = { lat: lat, lon: lon, km: km, zMin: zMin, zMax: zMax, format: format };
    // 矢量瓦片单张更大，预估体积应当跟着变
    if (window.__tileOver) {
      return JSON.stringify({ ok: true, tiles: 24000, bytes: 1080000000, seconds: 900,
        limit: 12000, over: true, format: format, levels: [{ z: 14, n: 24000 }] });
    }
    if (window.__tileOver) {
      return JSON.stringify({ ok: true, tiles: 24000, bytes: 432000000, seconds: 900,
        limit: 12000, over: true, levels: [{ z: 14, n: 24000 }] });
    }
    return JSON.stringify({
      ok: true, south: 39.86, west: 116.33, north: 39.95, east: 116.48,
      tiles: 412, bytes: 7416000, seconds: 17, limit: 12000, over: false,
      levels: [{ z: 13, n: 28 }, { z: 14, n: 110 }, { z: 15, n: 274 }]
    });
  },
  tileStart(lat, lon, km, zMin, zMax, title, url, format){
    window.__tileStart = { lat: lat, lon: lon, km: km, zMin: zMin, zMax: zMax,
      title: title, url: url, format: format };
    __fake.tile = { state: 'running', total: 412, done: 0, failed: 0, missing: 0,
      bytes: 0, elapsed: 0, pack: 'flk-test', msg: '', verify: false };
    return 'ok';
  },
  tileState(){
    const t = __fake.tile;
    if (!t) return JSON.stringify({ state: 'idle', total: 0, done: 0, failed: 0,
      missing: 0, bytes: 0, elapsed: 0, pack: '', msg: '', verify: false });
    return JSON.stringify(t);
  },
  tileCancel(){ if (__fake.tile) __fake.tile.state = 'cancelled'; },
  tilePacks(){ return JSON.stringify(window.__packs); },
  tileDelete(n){ window.__packs = window.__packs.filter(p => p.name !== n); return 'ok'; },
  tileProbe(){ return true; },
  tileUrl(pack, z, x, y){
    window.__tileAsk = (window.__tileAsk || 0) + 1;
    window.__lastTileUrl = { pack: pack, z: z, x: x, y: y };
    if (pack.indexOf('flk-vec') === 0) {
      // MVT 原始字节的 data URL：fetch → arrayBuffer → MVT.decode 全程都是真的
      return 'data:application/x-protobuf;base64,' +
        (window.__vecAlien ? window.__ALIEN : window.__SAMPLE);
    }
    // 8×8 纯橙 PNG。真能解码，所以 drawImage 会真的把像素写进画布
    // 256×256 的模拟街道图（浅底 + 白色主干道 + 灰色小巷），
    // 用它的目的是让截图能看出轨迹描边在真实底图上够不够清楚
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAEtElEQVR42u3dPWoDMRAGUN//PDnAVm4CJm3AuEuRGwSSIgMmkMaFxf5I+h4MKgKeLPI8PEKsdHp7XcLjvLzU+PP99VTcPyVGj5MpAACA5fPjulH0n79KucYGACHzM3d+AAAA4O8f3N4vq8c9/7o5H01QW7Yq5RobAHTy/KPP/7HPDwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIACAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIDjATge3fHo7gcAAIDs+wG0QFogawAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFBAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMDRALaI/vNXKdfYACBkfubODwAAAAAAAAAAAJALwPHojkd3PwAAAGTfD6AF0gJZAwAAQCoAG2E2wuwEAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGBvAI5Hdzy6+wEAACD7fgAtkBbIGgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABQQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/QGoL1KI2PAL4Bcg+xfg2S9+vqhS3u1TorcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAEBAIAAAAAxKgDvBAlvhHkjzBthXooHAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAUEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAvQFIjirlGhsAmLoJAgAAANACaYGsAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKBHAJfrOSoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACA/39aN/rPX6VcYwOATp4/DcC69QMAAAAAAAAAAACQC8Dx6OMej54GwP0AAACwzf0AWiAtkDUAAACkArARZiPMTjAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADA3gAcj+54dPcDAABA9v0AWiAtkDUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMC+zz/6/B/7/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACzAtgi+s9fpVxjA4CQ+Zk7PwAAAAAAAAAAAEBg/l9UMNka1Ee5qgAAAABJRU5ErkJggg==';
  },
  tileInfo(){ return JSON.stringify({ dir: '/sdcard/Android/data/com.fieldkit.app/files/tiles',
    used: 0, usedText: '0 B' }); }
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

  // ---- 10b. 离线瓦片包（MBTiles 预下载）----
  await evaluate(`document.querySelector('[data-target="back"]').click()`);
  await sleep(400);

  check('App 里离线包卡片可用（不是「仅 App」提示）',
    (await evaluate(`document.getElementById("offMain").hidden`)) === false &&
    (await evaluate(`document.getElementById("offNa").hidden`)) === true);

  const estText = await evaluate(`document.getElementById("offEstimate").textContent`);
  check('预估显示张数与体积',
    estText.indexOf('412') >= 0 && estText.indexOf('7.1 MB') >= 0, estText.replace(/\s+/g, ' ').slice(0, 90));

  const planArgs = await evaluate(`window.__tilePlan`);
  const curPos = await evaluate(`({ lat: __fake.lat, lon: __fake.lon })`);
  check('预估用当前定位 + 默认档位（5km / z13-16）',
    planArgs && planArgs.km === 5 && planArgs.zMin === 13 && planArgs.zMax === 16 &&
    Math.abs(planArgs.lat - curPos.lat) < 1e-6,
    planArgs ? `km=${planArgs.km} z=${planArgs.zMin}-${planArgs.zMax}` : '未调用');

  await evaluate(`document.querySelector('#offRadius [data-km="10"]').click()`);
  await sleep(300);
  check('改半径会重新估范围',
    (await evaluate(`window.__tilePlan.km`)) === 10);

  // 格式切换：预估要重算、地址模板要换、地址不完整要拦住
  await evaluate(`document.querySelector('#offFormat [data-fmt="pbf"]').click()`);
  await sleep(400);
  check('切到矢量后重新预估范围，并把格式传给原生',
    (await evaluate(`window.__tilePlan.format`)) === 'pbf',
    String(await evaluate(`window.__tilePlan.format`)));
  check('切到矢量后地址模板自动换成 .pbf（两种格式的源不是一回事）',
    (await evaluate(`document.getElementById("offUrl").value`)).indexOf('.pbf') > 0,
    await evaluate(`document.getElementById("offUrl").value`));
  check('矢量模式给出体积与来源提示',
    (await evaluate(`document.getElementById("offFmtNote").hidden`)) === false);

  await evaluate(`
    const el = document.getElementById("offUrl");
    el.value = "https://example.com/{z}/{x}.pbf";
    el.dispatchEvent(new Event("change"));
  `);
  await sleep(400);
  check('地址缺 {y} 时禁用下载按钮',
    (await evaluate(`document.getElementById("btnOffline").disabled`)) === true);
  check('并说明缺什么',
    (await evaluate(`document.getElementById("offEstimate").textContent`)).indexOf('{z} {x} {y}') >= 0,
    '（提示里应含占位符说明）');

  await evaluate(`document.querySelector('#offFormat [data-fmt="png"]').click()`);
  await sleep(400);
  check('切回栅格后地址恢复成 OSM 的 .png',
    (await evaluate(`document.getElementById("offUrl").value`)).indexOf('tile.openstreetmap.org') > 0 &&
    (await evaluate(`document.getElementById("offUrl").value`)).indexOf('.png') > 0,
    await evaluate(`document.getElementById("offUrl").value`));
  check('切回栅格后预估也换回 png',
    (await evaluate(`window.__tilePlan.format`)) === 'png');

  await evaluate(`window.__tileOver = true; document.getElementById("btnOffRefresh").click()`);
  await sleep(300);
  check('超出单包上限时禁用下载按钮',
    (await evaluate(`document.getElementById("btnOffline").disabled`)) === true);
  check('超限给出明确提示',
    (await evaluate(`document.getElementById("offEstimate").textContent`)).indexOf('超过单包上限') >= 0);
  await evaluate(`window.__tileOver = false; document.getElementById("btnOffRefresh").click()`);
  await sleep(300);

  await evaluate(`document.getElementById("cardOffline").scrollIntoView({ block: "start" })`);
  await sleep(350);
  await shot('04-offline-card');

  await evaluate(`document.getElementById("btnOffline").click()`);
  await sleep(400);
  const ts = await evaluate(`window.__tileStart || null`);
  check('下载参数原样传给原生（半径/级别/标题/格式）',
    !!ts && ts.km === 10 && ts.zMin === 13 && ts.zMax === 16 &&
    ts.title.indexOf('10km') >= 0 && ts.format === 'png',
    ts ? `${ts.km}km z${ts.zMin}-${ts.zMax} ${ts.format} 「${ts.title}」` : '未触发');

  check('下载中：开始按钮收起、停止按钮出现',
    (await evaluate(`document.getElementById("btnOffline").hidden`)) === true &&
    (await evaluate(`document.getElementById("btnOffCancel").hidden`)) === false);

  await evaluate(`__fake.tile.done = 206; __fake.tile.bytes = 3708000; __fake.tile.elapsed = 8;`);
  await sleep(1200);                       // 等一轮 900ms 轮询
  const progText = await evaluate(`document.getElementById("offProgText").textContent`);
  const barW = await evaluate(`document.getElementById("offBar").style.width`);
  check('进度条与文案跟随原生状态',
    progText.indexOf('206 / 412') >= 0 && barW === '50%', progText.replace(/\s+/g, ' ') + ' | ' + barW);
  await shot('04b-offline-progress');

  await evaluate(`
    window.__packs = [{ name: 'flk-20261129-0345', title: '当前位置 10km z13-16', tiles: 412,
      minz: 13, maxz: 16, bounds: '116.33,39.86,116.48,39.95', tileBytes: 7416000,
      diskBytes: 7536640, mtime: Date.now(), ok: true, error: '' }];
    __fake.tile = { state: 'done', total: 412, done: 412, failed: 0, missing: 0,
      bytes: 7416000, elapsed: 20, pack: 'flk-20261129-0345',
      msg: '完成 412 张，7.1 MB', verify: true };
  `);
  await sleep(1200);
  check('完成后开始按钮恢复、停止按钮收起',
    (await evaluate(`document.getElementById("btnOffline").hidden`)) === false &&
    (await evaluate(`document.getElementById("btnOffCancel").hidden`)) === true);

  const listText = await evaluate(`document.getElementById("offPacks").textContent`);
  check('包列表显示标题、张数、级别',
    listText.indexOf('当前位置 10km z13-16') >= 0 && listText.indexOf('412') >= 0 &&
    listText.indexOf('z13–16') >= 0, listText.replace(/\s+/g, ' ').slice(0, 90));
  check('卡片徽章汇总已下载包',
    (await evaluate(`document.getElementById("offChip").textContent`)).indexOf('1 个包') >= 0,
    await evaluate(`document.getElementById("offChip").textContent`));

  await evaluate(`document.getElementById("offPacks").scrollIntoView({ block: "center" })`);
  await sleep(2600);          // 等 toast 自己消失，别挡住截图里的按钮
  await shot('05-offline-packs');

  // ---- 10c. 瓦片渲染器（MapLibre 那套数学里最小的一份，够贴图就行）----
  const merc = await evaluate(`(function(){
    const P = __mapProbe;
    return {
      eqX: P.mercX(0, 0), eqY: P.mercY(0, 0),
      topY: P.mercY(85.05112878, 0), botY: P.mercY(-85.05112878, 0),
      rt: Math.abs(P.invMercY(P.mercY(39.9087, 12), 12) - 39.9087),
      rtX: Math.abs(P.invMercX(P.mercX(116.3975, 9), 9) - 116.3975),
      mpp16: P.metersPerPx(39.9087, 16),
      mpp15: P.metersPerPx(39.9087, 15),
      bb: P.tileBBox(15, 26980, 12409)
    };
  })()`);

  check('Mercator：(0,0) 落在世界像素正中', 
    Math.abs(merc.eqX - 128) < 1e-9 && Math.abs(merc.eqY - 128) < 1e-9,
    'x=' + merc.eqX + ' y=' + merc.eqY);
  check('Mercator：±85.0511° 正好贴住世界上下边缘',
    Math.abs(merc.topY) < 1e-6 && Math.abs(merc.botY - 256) < 1e-6,
    'top=' + merc.topY.toFixed(9) + ' bot=' + merc.botY.toFixed(9));
  check('Mercator：经纬往返无损', merc.rt < 1e-9 && merc.rtX < 1e-9,
    '纬度误差 ' + merc.rt.toExponential(1) + '，经度误差 ' + merc.rtX.toExponential(1));
  check('米/像素：z16 在北京约 1.83 m，每降一级翻倍',
    Math.abs(merc.mpp16 - 1.8323) < 0.01 && Math.abs(merc.mpp15 - merc.mpp16 * 2) < 1e-6,
    'z16=' + merc.mpp16.toFixed(4) + ' z15=' + merc.mpp15.toFixed(4));
  check('瓦片经纬度范围与独立算法一致',
    Math.abs(merc.bb.w - 116.411133) < 1e-5 && Math.abs(merc.bb.e - 116.422119) < 1e-5 &&
    Math.abs(merc.bb.n - 39.968701) < 1e-5 && Math.abs(merc.bb.s - 39.960280) < 1e-5,
    merc.bb.w.toFixed(6) + ',' + merc.bb.s.toFixed(6) + ',' + merc.bb.e.toFixed(6) + ',' + merc.bb.n.toFixed(6));

  check('有离线包后图层按钮可以点',
    (await evaluate(`document.getElementById("mapChip").disabled`)) === false);

  await evaluate(`__mapProbe.setView(39.9069, 116.4074, 15)`);
  await sleep(300);
  await evaluate(`document.getElementById("mapChip").click()`);
  await sleep(1800);

  const st1 = await evaluate(`__mapProbe.state()`);
  check('切到离线地图后真的贴上了瓦片',
    st1.layer === 'raster' && !!st1.cov && st1.cov.ok > 0,
    st1.cov ? 'z' + st1.cov.z + ' 画了 ' + st1.cov.ok + '/' + st1.cov.want : '无统计');
  check('瓦片级别取整，不出现 z15.4 这种不存在的级别',
    !!st1.cov && st1.cov.z === 15 && Number.isInteger(st1.cov.z), st1.cov ? 'z' + st1.cov.z : '-');
  check('这一屏全在包范围内，没有缺瓦片',
    !!st1.cov && st1.cov.missing === 0 && st1.cov.ok === st1.cov.want,
    st1.cov ? st1.cov.ok + '/' + st1.cov.want + '，缺 ' + st1.cov.missing : '-');
  check('用的是 XYZ 行号而非 TMS（天安门在北纬，y 应接近 12416）',
    st1.tiles.length > 0 && st1.tiles.some(t => t.y === 12416) &&
    st1.tiles.every(t => t.y > 12400 && t.y < 12430),
    st1.tiles.map(t => t.x + '/' + t.y).join(' '));

  const px = await evaluate(`(function(){
    const cv = document.getElementById("mapCanvas");
    const ctx = cv.getContext("2d");
    const d = ctx.getImageData(Math.round(cv.width * 0.86), Math.round(cv.height * 0.12), 1, 1).data;
    return [d[0], d[1], d[2]];
  })()`);
  // 测试瓦片是浅米色（约 233,229,220）。不再贴图的话这里是纯黑底色 #070b09
  check('瓦片像素真的写进了画布（不是只改了状态）',
    px[0] > 180 && px[1] > 180 && px[2] > 170,
    'rgb(' + px.join(',') + ')');

  await evaluate(`document.getElementById("mapCanvas").scrollIntoView({ block: "center" })`);
  await sleep(350);
  await shot('06-map-tiles');

  // 放大到超过包的最高级别（包只到 z16）：应该拿 z16 的瓦片放大显示，
  // 而不是因为「这一级没有瓦片」就整片空白
  await evaluate(`__mapProbe.setView(39.9069, 116.4074, 18.4)`);
  await sleep(1000);
  const stHi = await evaluate(`__mapProbe.state()`);
  check('放大超出包的级别时退到最高可用级放大显示（overzoom）',
    !!stHi.cov && stHi.cov.z === 16 && stHi.cov.ok > 0,
    stHi.cov ? 'z' + stHi.cov.z + ' 画了 ' + stHi.cov.ok + '/' + stHi.cov.want : '无统计');

  await shot('06c-map-overzoom');

  // 缩小到低于包的最低级别（包从 z13 起）：应该退到 z13 缩小显示
  await evaluate(`__mapProbe.setView(39.9069, 116.4074, 11.2)`);
  await sleep(1000);
  const stLo = await evaluate(`__mapProbe.state()`);
  check('缩小到包的级别之外时退到最低可用级',
    !!stLo.cov && stLo.cov.z === 13 && stLo.cov.ok > 0,
    stLo.cov ? 'z' + stLo.cov.z + ' 画了 ' + stLo.cov.ok + '/' + stLo.cov.want : '无统计');

  await shot('06d-map-zoomout');

  // 回到街道级别再看浅色主题：浮层配色要跟着翻，否则白底衬配浅灰字就看不见了
  await evaluate(`__mapProbe.setView(39.9069, 116.4074, 15)`);
  await sleep(600);
  await evaluate(`document.getElementById("btnTheme").click()`);
  await sleep(600);
  check('浅色主题下地图仍然贴着瓦片',
    (await evaluate(`__mapProbe.state().cov.ok`)) > 0,
    'theme=' + (await evaluate(`document.documentElement.getAttribute("data-theme")`)));
  await evaluate(`document.getElementById("mapCanvas").scrollIntoView({ block: "center" })`);
  await sleep(300);
  await shot('06e-map-tiles-light');
  await evaluate(`document.getElementById("btnTheme").click()`);
  await sleep(400);

  await evaluate(`document.getElementById("mapChip").click()`);
  await sleep(400);
  const st2 = await evaluate(`__mapProbe.state()`);
  check('切回示意图后不再画瓦片', st2.layer === 'sketch' && st2.cov === null, st2.layer);

  await evaluate(`document.getElementById("mapChip").click()`);
  await sleep(300);
  await evaluate(`__mapProbe.setView(30.0, 100.0, 15)`);
  await sleep(700);
  const st3 = await evaluate(`__mapProbe.state()`);
  check('移到包外时如实报「一张也没有」，不假装有图',
    !!st3.cov && st3.cov.ok === 0 && st3.cov.missing === st3.cov.want,
    st3.cov ? st3.cov.ok + '/' + st3.cov.want : '-');

  await evaluate(`document.getElementById("mapCanvas").scrollIntoView({ block: "center" })`);
  await sleep(300);
  await shot('06b-map-outside');

  // 回到轨迹所在位置，后面的删除断言还要用这个视图
  await evaluate(`__mapProbe.setView(39.9069, 116.4074, 15)`);
  await sleep(300);

  // ---- 10d. 矢量瓦片：样式匹配 / 解码 / 贴图 / 标注避让 ----
  // 先验纯函数，这部分不依赖画面，错了最容易定位
  const sty = await evaluate(`(function(){
    const P = __mapProbe;
    return {
      cls:    P.styleMatch(['==', ['get', 'class'], 'primary'], { class: 'primary' }),
      typ:    P.styleMatch(['==', ['get', 'class'], 'primary'], { type: 'primary' }),
      notIn:  P.styleMatch(['in', ['get', 'class'], 'path', 'track'], { class: 'primary' }),
      inHit:  P.styleMatch(['in', ['get', 'class'], 'path', 'track'], { class: 'track' }),
      neg:    P.styleMatch(['!', ['==', ['get', 'class'], 'path']], { class: 'primary' }),
      negHit: P.styleMatch(['!', ['==', ['get', 'class'], 'path']], { class: 'path' }),
      allOk:  P.styleMatch(['all', ['==', ['get', 'class'], 'x'], ['>', ['get', 'rank'], 2]],
                           { class: 'x', rank: 5 }),
      allBad: P.styleMatch(['all', ['==', ['get', 'class'], 'x'], ['>', ['get', 'rank'], 2]],
                           { class: 'x', rank: 1 }),
      has:    P.styleMatch(['has', 'name'], { name: 'a' }),
      noHas:  P.styleMatch(['has', 'name'], { class: 'a' }),
      z14:    P.zoomStops({ stops: [[10, 0.7], [14, 1.8], [18, 5]] }, 14),
      z16:    P.zoomStops({ stops: [[10, 0.7], [14, 1.8], [18, 5]] }, 16),
      zLow:   P.zoomStops({ stops: [[10, 0.7], [14, 1.8]] }, 3),
      wMotor: P.roadWidth({ class: 'motorway' }, 16),
      wPath:  P.roadWidth({ class: 'path' }, 16),
      wUnknown: P.roadWidth({ class: 'zzz' }, 16)
    };
  })()`);

  check('表达式：class 命中', sty.cls === true);
  check('表达式：数据源写 type 也能命中（换源不空白的关键）', sty.typ === true);
  check('表达式：in 的正反两面', sty.notIn === false && sty.inHit === true);
  check('表达式：取反', sty.neg === true && sty.negHit === false);
  check('表达式：all 的与语义', sty.allOk === true && sty.allBad === false);
  check('表达式：has 区分有无该属性', sty.has === true && sty.noHas === false);
  check('逐级插值：端点取值准确', Math.abs(sty.z14 - 1.8) < 1e-9 && Math.abs(sty.z16 - 3.4) < 1e-9,
    'z14=' + sty.z14 + ' z16=' + sty.z16);
  check('逐级插值：低于最低级时取首值（不外推）', Math.abs(sty.zLow - 0.7) < 1e-9, String(sty.zLow));
  check('道路宽度：主干比小路宽，未知等级有兜底',
    sty.wMotor > sty.wPath && sty.wUnknown > 0,
    'motorway=' + sty.wMotor.toFixed(2) + ' path=' + sty.wPath.toFixed(2));

  // 标注避让：两个重叠的标注只能放下一个，分散的两个都要放下
  const lab = await evaluate(`(function(){
    const P = __mapProbe;
    const over = P.placeLabels([
      { text: '天安门', x: 100, y: 100, size: 12, prio: 10 },
      { text: '故宫',   x: 102, y: 101, size: 12, prio: 5 }
    ], 360, 240);
    const split = P.placeLabels([
      { text: '天安门', x: 100, y: 100, size: 12, prio: 10 },
      { text: '故宫',   x: 260, y: 200, size: 12, prio: 5 }
    ], 360, 240);
    const edge = P.placeLabels([{ text: '边缘', x: 356, y: 4, size: 12, prio: 1 }], 360, 240);
    return {
      overN: over.placed.length, overSkip: over.skipped,
      splitN: split.placed.length, edgeN: edge.placed.length,
      keep: over.placed[0] && over.placed[0].text
    };
  })()`);

  check('标注避让：重叠时只放优先级高的那个',
    lab.overN === 1 && lab.overSkip === 1 && lab.keep === '天安门',
    lab.overN + ' 个 / 丢 ' + lab.overSkip);
  check('标注避让：不重叠时都放', lab.splitN === 2, String(lab.splitN));
  check('标注避让：贴边的直接丢，不画一半出去', lab.edgeN === 0, String(lab.edgeN));

  // 真数据：加一个矢量包，图层按钮应该变成三档
  await evaluate(`
    window.__packs = window.__packs.concat([{
      name: 'flk-vec-test', title: '当前位置 5km z13-16 矢量', format: 'pbf',
      tiles: 412, minz: 13, maxz: 16, bounds: '116.33,39.86,116.48,39.95',
      tileBytes: 18000000, diskBytes: 19000000, mtime: Date.now(), ok: true, error: ''
    }]);
    document.getElementById("btnOffRefresh").click();
  `);
  await sleep(500);

  const avail = await evaluate(`__mapProbe.layers()`);
  check('有矢量包后图层变成 示意 / 栅格 / 矢量 三档',
    JSON.stringify(avail) === JSON.stringify(['sketch', 'raster', 'vector']),
    JSON.stringify(avail));

  const listTxt = await evaluate(`document.getElementById("offPacks").textContent`);
  check('包列表标出格式（矢量 / 栅格）',
    listTxt.indexOf('矢量') >= 0 && listTxt.indexOf('栅格') >= 0,
    listTxt.replace(/\s+/g, ' ').slice(0, 70));

  await evaluate(`__mapProbe.setView(39.9069, 116.4074, 15)`);
  await evaluate(`__mapProbe.setLayer('vector')`);
  await sleep(2200);                     // 等 fetch + 解码

  const v1 = await evaluate(`__mapProbe.state()`);
  check('矢量图层真的解出了瓦片', v1.layer === 'vector' && !!v1.cov && v1.cov.ok > 0,
    v1.cov ? 'ok=' + v1.cov.ok + '/' + v1.cov.want : '无统计');
  check('解出的要素进入了绘制（不是解完扔掉）',
    !!v1.cov && v1.cov.feats > 0 && v1.cov.hitLayers > 0,
    v1.cov ? '要素 ' + v1.cov.feats + '，命中图层 ' + v1.cov.hitLayers : '-');
  check('带了标注出来', !!v1.cov && v1.cov.labels > 0, v1.cov ? String(v1.cov.labels) : '-');
  check('不认识的神秘图层不影响渲染，但被记下来',
    !!v1.cov && v1.cov.layers.indexOf('water') >= 0 &&
    v1.cov.layers.indexOf('mystery_layer') >= 0,
    v1.cov ? v1.cov.layers.join(',') : '-');

  // 数画布上真正变成水色的像素：只断言"状态变了"是查不出几何投错的
  const waterPx = await evaluate(`(function(){
    const cv = document.getElementById("mapCanvas");
    const ctx = cv.getContext("2d");
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      // 深色主题下水色 ≈ rgb(18,47,61)
      if (Math.abs(d[i] - 18) < 7 && Math.abs(d[i+1] - 47) < 9 && Math.abs(d[i+2] - 61) < 9) n++;
    }
    return { water: n, total: d.length / 4 };
  })()`);
  check('水面多边形真的画到了画布上',
    waterPx.water > 500,
    waterPx.water + ' 个水色像素 / 共 ' + waterPx.total);

  await evaluate(`document.getElementById("mapCanvas").scrollIntoView({ block: "center" })`);
  await sleep(300);
  await shot('07-vector-map');

  // 换一张图层名完全不认识的瓦片：应该什么都不画，但要点名是哪几个图层
  await evaluate(`window.__vecAlien = true; __mapProbe.clearTiles(); __mapProbe.setView(39.9069, 116.4074, 15)`);
  await sleep(1500);
  const v2 = await evaluate(`__mapProbe.state()`);
  check('图层名不认识时不崩、不画假东西',
    !!v2.cov && v2.cov.ok > 0 && v2.cov.hitLayers === 0 && v2.cov.feats === 0,
    v2.cov ? 'ok=' + v2.cov.ok + ' 命中层=' + v2.cov.hitLayers : '-');
  check('把读到的图层名报出来，用户才有线索',
    !!v2.cov && v2.cov.layers.length === 2 &&
    v2.cov.layers.indexOf('road_network') >= 0,
    v2.cov ? v2.cov.layers.join(',') : '-');

  await shot('07b-vector-unknown');

  await evaluate(`window.__vecAlien = false; __mapProbe.clearTiles()`);

  // 清掉矢量包，后面的删除断言要回到"只有栅格"的状态
  await evaluate(`
    window.__packs = window.__packs.filter(p => p.name !== 'flk-vec-test');
    document.getElementById("btnOffRefresh").click();
  `);
  await sleep(400);
  await evaluate(`__mapProbe.setLayer('raster')`);
  await sleep(300);

  await evaluate(`window.confirm = function () { return true; };`);
  await evaluate(`document.querySelector("#offPacks .del").click()`);
  await sleep(500);
  check('删除后列表回到空状态',
    (await evaluate(`document.getElementById("offPacks").textContent`)).indexOf('本机还没有离线包') >= 0);
  check('删掉最后一个包后图层按钮自动变灰、退回示意图',
    (await evaluate(`document.getElementById("mapChip").disabled`)) === true &&
    (await evaluate(`__mapProbe.state().layer`)) === 'sketch',
    await evaluate(`document.getElementById("mapChip").textContent`));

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
