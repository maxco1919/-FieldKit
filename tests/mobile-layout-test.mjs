/* 手机布局专项测试（390×844）：验证各板块在手机宽度下不横向溢出，
 * 以及本次新增的移动端布局（卡片表格、单列翻译/预演、宽表格滚动提示、子导航触控高度）。
 * 前置：python -m http.server 8321 --bind 127.0.0.1 --directory web
 * 运行：node tests/mobile-layout-test.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9338;
const BASE = 'http://127.0.0.1:8321';
const OUT = path.join(HERE, 'shots-mobile');
fs.mkdirSync(OUT, { recursive: true });

const INIT = `
try { localStorage.clear(); } catch (e) {}
window.AndroidBridge = {
  platform(){ return 'android'; }, version(){ return '1.0'; }, vibrate(){}, toast(){},
  hasFlash(){ return false; }, torchOn(){ return 'noflash'; }, torchOff(){}, torchState(){ return false; },
  keepScreenOn(){}, beginTrack(){ return 'ok'; }, endTrack(){},
  trackState(){ return '{"tracking":false,"service":false,"session":1,"count":0,"dist":0,"maxAlt":null,"lat":null,"lon":null}'; },
  trackSince(){ return '[]'; }, clearTrack(){}, setRecording(){},
  exportGpx(){ return 'ok'; }, openMap(){ return 'amap'; }, saveFile(){ return 'ok'; }
};
`;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 30000, gap = 200) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { }
    await sleep(gap);
  }
  throw new Error('等待超时');
}

const prof = path.join(OUT, '.prof-mobile-' + Date.now());
const proc = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + prof,
  '--no-first-run', '--no-default-browser-check',
  '--window-size=390,844', 'about:blank'
], { stdio: 'ignore' });

let ws, msgId = 0;
const pending = new Map();
const errors = [];
const results = [];
function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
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
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await send('Page.navigate', { url: BASE + '/survival-guide.html' });
  await waitFor(async () => await evaluate('document.readyState === "complete" && document.querySelectorAll(".nav-item[data-section]").length === 21'), 60000, 300);
  await sleep(800);

  // ---- 1. 每个板块 + 子栏目：文档宽度不超出视口 ----
  const overflowStates = await evaluate(`(async () => {
    const bad = [];
    const secs = Array.from(document.querySelectorAll('.section')).map(s => s.id);
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    for (const id of secs) {
      window.showSection(id);
      await wait(90);
      if (document.documentElement.scrollWidth > window.innerWidth + 1) bad.push(id + ':doc=' + document.documentElement.scrollWidth);
      const sec = document.getElementById(id);
      const subs = Array.from(sec.querySelectorAll('.sub-nav[data-sub], .sub-nav .sub-nav-btn[data-sub]')).map(b => b.dataset ? b.dataset.sub : null).filter(Boolean);
      const seen = new Set();
      for (const b of Array.from(sec.querySelectorAll('.sub-nav-btn[data-sub]'))) {
        const sub = b.dataset.sub;
        if (seen.has(sub)) continue; seen.add(sub);
        b.click();
        await wait(90);
        if (document.documentElement.scrollWidth > window.innerWidth + 1) bad.push(id + '/' + sub + ':doc=' + document.documentElement.scrollWidth);
      }
    }
    return bad;
  })()`);
  check('21 个板块 + 全部子栏目均无整页横向溢出', overflowStates.length === 0, overflowStates.slice(0, 4).join(', '));

  // ---- 2. 物资储备：管理表格在手机上显示为卡片，并自动带字段标签 ----
  await evaluate(`
    supplies.push(
      {id:'m1', name:'瓶装水', category:'water', quantity:24, unit:'瓶', expiry:'2027-01-01', location:'储物间', notes:'550ml×24'},
      {id:'m2', name:'午餐肉罐头', category:'food', quantity:6, unit:'罐', expiry:'2026-06-01', location:'厨房', notes:'注意日期'}
    );
    saveAppData(); renderSupplies(); window.showSection('supplies');
  `);
  await sleep(400);
  const supplyInfo = await evaluate(`(() => {
    const box = document.querySelector('#supplies .table-container.fk-card-table');
    const table = box && box.querySelector('table');
    const rows = box ? box.querySelectorAll('tbody tr') : [];
    const labels = box ? Array.from(rows[0].cells).map(td => td.getAttribute('data-fk-label')) : [];
    return {
      box: !!box, rows: rows.length, display: table ? getComputedStyle(table).display : '',
      labels, docW: document.documentElement.scrollWidth, innerW: window.innerWidth,
      btnCount: box ? rows[0].querySelectorAll('.btn').length : 0
    };
  })()`);
  check('物资表格在手机宽度下转为卡片布局', supplyInfo.box && supplyInfo.rows === 2 && supplyInfo.display === 'block', JSON.stringify({ rows: supplyInfo.rows, display: supplyInfo.display }));
  check('物资卡片每格都有字段标签（7 列）', supplyInfo.labels.length === 7 && supplyInfo.labels.join('|') === '物资名称|分类|数量|单位|保质期|状态|操作', supplyInfo.labels.join('|'));
  check('物资卡片无横向溢出且保留编辑/删除按钮', supplyInfo.docW <= supplyInfo.innerW + 1 && supplyInfo.btnCount === 2, `docW=${supplyInfo.docW}`);
  await shot('populated-supplies');

  // ---- 3. 农事饲养：作物 / 牲畜行同样带标签 ----
  await evaluate(`
    farmData.crops = [{id:'f1', name:'土豆', type:'根茎', plantDate:'2026-12-01', cycle:90, plot:'A区', status:'生长中'}];
    farmData.livestock = [{id:'f2', name:'山羊', species:'肉用', birthDate:'2025-03-01', lastVaccine:'2026-11-01', nextVaccine:'2027-01-15', status:'健康'}];
    saveAppData(); renderFarm(); window.showSection('farm');
  `);
  await sleep(400);
  const farmInfo = await evaluate(`(() => {
    const crop = Array.from(document.querySelectorAll('#cropTable tr td')).map(td => td.getAttribute('data-fk-label')).filter(Boolean);
    window.switchFarmTab('livestock');
    const ls = Array.from(document.querySelectorAll('#livestockTable tr td')).map(td => td.getAttribute('data-fk-label')).filter(Boolean);
    const box = document.querySelector('#farm .table-container.fk-card-table');
    return { cropCount: crop.length, lsCount: ls.length, box: !!box, lsLabels: ls, docW: document.documentElement.scrollWidth, innerW: window.innerWidth };
  })()`);
  check('农事作物卡片标签 8 列', farmInfo.cropCount === 8, String(farmInfo.cropCount));
  check('农事牲畜卡片标签 8 列', farmInfo.lsCount === 8, farmInfo.lsLabels.join('|'));
  check('农事页面无横向溢出', farmInfo.docW <= farmInfo.innerW + 1, `docW=${farmInfo.docW}`);
  await shot('populated-farm');

  // ---- 4. 离线翻译：两栏改单栏 ----
  await evaluate('window.showSection("translator")');
  await sleep(400);
  const translator = await evaluate(`(() => {
    const cards = document.querySelectorAll('#translator .card-grid > .card');
    if (cards.length < 2) return null;
    const a = cards[0].getBoundingClientRect(), b = cards[1].getBoundingClientRect();
    return { stacked: b.top >= a.bottom - 1, gap: Math.round(b.top - a.bottom), docW: document.documentElement.scrollWidth, innerW: window.innerWidth };
  })()`);
  check('离线翻译在手机上改为上下单栏', !!translator && translator.stacked, translator ? `gap=${translator.gap}` : '');
  check('离线翻译页面无横向溢出', !!translator && translator.docW <= translator.innerW + 1, translator ? `docW=${translator.docW}` : '');
  await shot('translator-mobile');

  // ---- 5. 末日预演：三列改单列 ----
  await evaluate('window.showSection("drill")');
  await sleep(400);
  const drill = await evaluate(`(() => {
    const cards = document.querySelectorAll('#drillGrid > .card');
    if (cards.length < 2) return null;
    const a = cards[0].getBoundingClientRect(), b = cards[1].getBoundingClientRect();
    return { stacked: b.top >= a.bottom - 1, cols: getComputedStyle(document.getElementById('drillGrid')).gridTemplateColumns };
  })()`);
  check('末日预演卡片在手机上改为单列', !!drill && drill.stacked, drill ? drill.cols : '');
  await shot('drill-mobile');

  // ---- 6. 宽表格：有滑动提示 + 首列吸附；子导航触控高度 ----
  await evaluate(`(() => {
    window.showSection('medical');
    const b = document.querySelector('#medical .sub-nav-btn[data-sub="diseases"]');
    if (b) b.click();
  })()`);
  await sleep(450);
  const wideTable = await evaluate(`(() => {
    const hint = document.querySelector('#sub-diseases .fk-table-scroll-hint');
    const box = document.querySelector('#sub-diseases .fk-table-overflow');
    const td = box && box.querySelector('tbody td');
    const sub = document.querySelector('#medical .sub-nav-btn');
    return {
      hint: hint ? hint.textContent : '', box: !!box,
      sticky: td ? getComputedStyle(td).position : '',
      subH: sub ? Math.round(sub.getBoundingClientRect().height) : 0
    };
  })()`);
  check('宽表格显示「左右滑动」提示', wideTable.hint.indexOf('左右滑动') >= 0, wideTable.hint);
  check('宽表格首列在横滑时保持固定', wideTable.sticky === 'sticky', wideTable.sticky);
  check('子导航按钮触控高度 ≥ 40px', wideTable.subH >= 40, wideTable.subH + 'px');
  await shot('medical-hint');

  // ---- 7. 生存计算器倒计时器：2×2 排列 ----
  await evaluate('window.showSection("calculator")');
  await sleep(400);
  const timerGrid = await evaluate(`(() => {
    const g = document.querySelector('.form-grid[style*="120px"]');
    if (!g) return null;
    const cols = getComputedStyle(g).gridTemplateColumns.split(' ').filter(Boolean);
    return { cols: cols.length, docW: document.documentElement.scrollWidth, innerW: window.innerWidth };
  })()`);
  check('倒计时器的四个输入在手机上排成 2×2', !!timerGrid && timerGrid.cols === 2, timerGrid ? String(timerGrid.cols) : '');

  check('全程无 JS 异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 项通过`);
  fs.writeFileSync(path.join(OUT, 'mobile-report.json'), JSON.stringify(results, null, 2));
  process.exitCode = failed.length ? 1 : 0;
} catch (e) {
  console.error('测试中断:', e.message);
  console.error('已收集错误:', errors.slice(0, 5));
  process.exitCode = 2;
} finally {
  try { ws && ws.close(); } catch (e) {}
  proc.kill();
}
