/* 手机布局巡检：对 survival-guide 的每个板块/子栏目截图，并收集横向溢出元素。
 * 前置：python -m http.server 8321 --bind 127.0.0.1 --directory web
 * 运行：node tests/mobile-layout-audit.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9337;
const BASE = 'http://127.0.0.1:8321';
const OUT = path.join(HERE, 'shots-mobile');
fs.mkdirSync(OUT, { recursive: true });
const MOBILE_W = +(process.env.MOBILE_W || 390);
const MOBILE_H = +(process.env.MOBILE_H || 844);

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

const SECTIONS = ['home', 'supplies', 'farm', 'team', 'knowledge', 'medical', 'survival', 'weapons', 'drill',
  'checklist', 'calculator', 'advcalc', 'unit', 'morse', 'compass', 'fitness', 'translator', 'expert',
  'games', 'paint', 'relax'];
const SHOT_SECTIONS = new Set(['home', 'supplies', 'farm', 'team', 'knowledge', 'medical', 'survival', 'weapons',
  'drill', 'checklist', 'calculator', 'advcalc', 'unit', 'morse', 'compass', 'fitness', 'translator', 'expert',
  'games', 'paint', 'relax']);

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 30000, gap = 200) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { }
    await sleep(gap);
  }
  throw new Error('等待超时');
}

const prof = path.join(OUT, '.prof-' + Date.now());
const proc = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + prof,
  '--no-first-run', '--no-default-browser-check',
  '--window-size=' + MOBILE_W + ',' + MOBILE_H,
  'about:blank'
], { stdio: 'ignore' });

let ws, msgId = 0;
const pending = new Map();
const consoleErrors = [];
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
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, name + '.png'), Buffer.from(r.data, 'base64'));
}

const MEASURE = `(() => {
  const active = document.querySelector('.section.active');
  const root = active || document.body;
  const vw = window.innerWidth;
  const bad = [];
  root.querySelectorAll('*').forEach(el => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const r = el.getBoundingClientRect();
    if (r.width < 1 && r.height < 1) return;
    if (r.right > vw + 1.5 || r.left < -1.5) {
      bad.push({
        tag: el.tagName.toLowerCase(), cls: String(el.className || '').slice(0, 70),
        id: el.id || '', left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width),
        sw: el.scrollWidth, cw: el.clientWidth, ox: cs.overflowX,
        text: (el.textContent || '').trim().slice(0, 40)
      });
    }
  });
  return {
    section: active ? active.id : '?',
    docScrollW: document.documentElement.scrollWidth,
    bodyScrollW: document.body.scrollWidth,
    innerWidth: vw,
    bad: bad.slice(0, 14),
    badCount: bad.length
  };
})()`;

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
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map(a => a.description || a.value).join(' '));
    }
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: MOBILE_W, height: MOBILE_H, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await send('Page.navigate', { url: BASE + '/survival-guide.html' });
  await waitFor(async () => await evaluate('document.readyState === "complete" && document.querySelectorAll(".nav-item[data-section]").length === 21'), 60000, 300);
  await sleep(800);
  // 移除我们注入的总览卡片，避免影响截图
  await evaluate('window.__audit = true; const c = document.getElementById("fkHomeCard"); /* keep card visible for realism */');

  const report = {};
  for (const id of SECTIONS) {
    await evaluate(`window.showSection && window.showSection(${JSON.stringify(id)})`);
    await sleep(450);
    const info = await evaluate(MEASURE);
    // 子栏目巡检
    const subs = await evaluate(`(() => {
      const sec = document.getElementById(${JSON.stringify(id)});
      if (!sec) return [];
      return Array.from(sec.querySelectorAll('.sub-nav-btn[data-sub]')).map(b => b.dataset.sub);
    })()`);
    const subReports = [];
    for (const sub of subs) {
      const clicked = await evaluate(`(() => {
        const sec = document.getElementById(${JSON.stringify(id)});
        const b = sec && sec.querySelector('.sub-nav-btn[data-sub="${sub}"]');
        if (!b) return false;
        b.click(); return true;
      })()`);
      if (!clicked) continue;
      await sleep(220);
      const m = await evaluate(MEASURE);
      subReports.push({ sub, badCount: m.badCount, bad: m.bad.slice(0, 5) });
    }
    // 回到默认第一个子栏目
    if (subs.length) {
      await evaluate(`(() => {
        const sec = document.getElementById(${JSON.stringify(id)});
        const b = sec && sec.querySelector('.sub-nav-btn[data-sub="' + ${JSON.stringify(subs[0])} + '"]');
        if (b) b.click();
      })()`);
      await sleep(150);
    }
    report[id] = { badCount: info.badCount, docScrollW: info.docScrollW, innerWidth: info.innerWidth, bad: info.bad, subs: subReports };
    console.log(`[${id}] bad=${info.badCount} docScrollW=${info.docScrollW}/${info.innerWidth} subs=${subs.length}${subReports.filter(s=>s.badCount).map(s=>' '+s.sub+':'+s.badCount).join('')}`);
    if (SHOT_SECTIONS.has(id)) await shot(id);
  }
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ report, consoleErrors }, null, 2));
  console.log('consoleErrors:', consoleErrors.length, consoleErrors.slice(0, 3));
} catch (e) {
  console.error('巡检中断:', e.message);
  process.exitCode = 2;
} finally {
  try { ws && ws.close(); } catch (e) {}
  proc.kill();
}
