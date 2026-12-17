/* 返回键（系统返回 / 上一级）专项测试。
 * 直接调用网页层 window.__fkBack()（原生返回键就是调它）验证：
 *   板块 → 上一级、子栏目 → 上一级、弹窗/小游戏/解压空间 → 上一级、
 *   FieldKit 标签 → 上一个标签、求救层 → 关闭、跨页面返回 → 恢复离开前的板块。
 * 前置：python -m http.server 8321 --bind 127.0.0.1 --directory web
 * 运行：node tests/back-navigation-test.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9339;
const BASE = 'http://127.0.0.1:8321';
const OUT = path.join(HERE, 'shots-back');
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

const prof = path.join(OUT, '.prof-' + Date.now());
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
const back = () => evaluate('window.__fkBack()');
const activeSec = () => evaluate('(document.querySelector(".section.active")||{}).id');
const activeSub = () => evaluate('(document.querySelector(".section.active .sub-section.active, .section.active .farm-tab.active")||{}).id');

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
  await waitFor(async () => await evaluate('document.readyState === "complete" && document.querySelectorAll(".nav-item[data-section]").length === 21 && !!window.__fkBack'), 60000, 300);
  await sleep(600);

  // ---- 1. 首页：交给原生（退出/上一页） ----
  check('首页再返回 → 交给原生退出逻辑（page）', (await back()) === 'page', await back());

  // ---- 2. 板块 → 上一级 ----
  await evaluate('document.querySelector(\'.nav-item[data-section="medical"]\').click()');
  await sleep(250);
  check('点侧边栏进入医疗常识', (await activeSec()) === 'medical');
  check('返回键：医疗常识 → 总览', (await back()) === 'handled' && (await activeSec()) === 'home', await activeSec());

  // ---- 3. 总览卡片跳转 + 子栏目逐级返回 ----
  await evaluate(`(() => {
    const t = Array.from(document.querySelectorAll('#home .card-grid .card-title')).find(x => x.textContent.trim() === '水的获取');
    t.closest('.card').click();
  })()`);
  await sleep(300);
  check('从总览卡片进入 野外生存/取水净水',
    (await activeSec()) === 'survival' && (await activeSub()) === 'sub-water');
  await evaluate('document.querySelector(\'#survival .sub-nav-btn[data-sub="fire"]\').click()');
  await sleep(250);
  check('切到 生火技术 子栏目', (await activeSub()) === 'sub-fire');
  check('返回键：生火技术 → 取水净水（上一级子栏目）',
    (await back()) === 'handled' && (await activeSub()) === 'sub-water', await activeSub());
  check('返回键：野外生存/取水净水 → 总览（上一级板块）',
    (await back()) === 'handled' && (await activeSec()) === 'home', await activeSec());
  check('回到首页后再返回 → 交给原生', (await back()) === 'page');

  // ---- 4. 小游戏：游戏内页 → 列表 → 上一级 ----
  await evaluate('window.showSection("games")');
  await sleep(250);
  await evaluate('document.querySelector(\'#games .card[onclick*="game_plane_start"]\').click()');
  await waitFor(async () => await evaluate('document.getElementById("game_plane_section").classList.contains("active")'), 5000, 150);
  check('进入飞机大战内页', (await activeSec()) === 'game_plane_section');
  check('返回键：飞机大战 → 小游戏列表',
    (await back()) === 'handled' && await evaluate('document.getElementById("games").classList.contains("active") && !document.getElementById("game_plane_section").classList.contains("active")'));
  check('返回键：小游戏列表 → 总览',
    (await back()) === 'handled' && (await activeSec()) === 'home', await activeSec());

  // ---- 5. 模态弹窗 → 关闭 ----
  await evaluate('document.getElementById("periodicModal").classList.add("active")');
  await sleep(150);
  check('模拟打开一个弹窗', await evaluate('document.getElementById("periodicModal").classList.contains("active")'));
  check('返回键：关闭弹窗而不是换页',
    (await back()) === 'handled' && !(await evaluate('document.getElementById("periodicModal").classList.contains("active")')));

  // ---- 6. 解压空间：音乐房（钢琴页先回播放器）+ 3D 小屋 ----
  await evaluate('music_open(); music_switchTab("piano")');
  await sleep(200);
  check('打开音乐房并切到钢琴页',
    await evaluate('document.getElementById("musicRoom").classList.contains("music-open") && document.getElementById("music_panePiano").classList.contains("music-active")'));
  check('返回键：钢琴页 → 播放器页（音乐房仍开着）',
    (await back()) === 'handled' && await evaluate('document.getElementById("musicRoom").classList.contains("music-open") && document.getElementById("music_panePlayer").classList.contains("music-active")'));
  check('返回键：关闭音乐房',
    (await back()) === 'handled' && !(await evaluate('document.getElementById("musicRoom").classList.contains("music-open")')));
  await evaluate('relax_openWarm()');
  await sleep(200);
  check('打开 3D 温馨小屋', await evaluate('document.getElementById("warmRoom").classList.contains("warm-open")'));
  check('返回键：关闭 3D 小屋',
    (await back()) === 'handled' && !(await evaluate('document.getElementById("warmRoom").classList.contains("warm-open")')));

  // ---- 7. 跨页面：手册 medical → FieldKit → 标签逐级 → 返回手册恢复 medical ----
  await evaluate('window.showSection("medical")');
  await sleep(250);
  check('离开前在医疗常识', (await activeSec()) === 'medical');
  await evaluate('document.getElementById("fkTopLink").click()');
  await waitFor(async () => await evaluate('location.pathname.endsWith("/index.html") && document.querySelectorAll(".page").length === 5 && !!window.__fkBack'), 30000, 250);
  await sleep(400);
  check('打开 FieldKit，默认停在「现在」', await evaluate('document.getElementById("page-now").classList.contains("active")'));

  await evaluate('document.querySelector(\'.tab[data-target="tools"]\').click()');
  await sleep(250);
  await evaluate('document.querySelector(\'.tab[data-target="compass"]\').click()');
  await sleep(250);
  check('FieldKit 当前在罗盘页', await evaluate('document.getElementById("page-compass").classList.contains("active")'));
  check('返回键：罗盘 → 工具（上一个标签）',
    (await back()) === 'handled' && await evaluate('document.getElementById("page-tools").classList.contains("active")'), await evaluate('(document.querySelector(".page.active")||{}).id'));
  check('返回键：工具 → 现在（上一个标签）',
    (await back()) === 'handled' && await evaluate('document.getElementById("page-now").classList.contains("active")'), await evaluate('(document.querySelector(".page.active")||{}).id'));
  check('FieldKit 标签栈空后再返回 → 交给原生回手册（page）', (await back()) === 'page', await back());

  // 求救全屏层：返回先关掉它
  await evaluate('document.querySelector(\'.tab[data-target="tools"]\').click()');
  await sleep(200);
  await evaluate('document.getElementById("btnSos").click()');
  await sleep(250);
  check('SOS 全屏层已打开', await evaluate('document.getElementById("flashLayer").classList.contains("on")'));
  check('返回键：先关闭 SOS 全屏层',
    (await back()) === 'handled' && !(await evaluate('document.getElementById("flashLayer").classList.contains("on")')));

  // FieldKit 的「← 手册」按钮走 history.back()：返回手册并恢复离开前的板块
  await evaluate('document.getElementById("fkBackGuide").click()');
  await waitFor(async () => await evaluate('location.pathname.endsWith("/survival-guide.html") && document.readyState === "complete" && !!window.__fkBack && document.querySelectorAll(".nav-item[data-section]").length === 21'), 30000, 250);
  await sleep(500);
  check('从 FieldKit 返回手册，恢复离开前的医疗常识',
    (await activeSec()) === 'medical', await activeSec());
  check('恢复后返回键：医疗常识 → 总览',
    (await back()) === 'handled' && (await activeSec()) === 'home', await activeSec());

  check('全程无 JS 异常', errors.length === 0, errors.slice(0, 2).join(' | '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 项通过`);
  fs.writeFileSync(path.join(OUT, 'back-report.json'), JSON.stringify(results, null, 2));
  process.exitCode = failed.length ? 1 : 0;
} catch (e) {
  console.error('测试中断:', e.message);
  console.error('已收集错误:', errors.slice(0, 5));
  process.exitCode = 2;
} finally {
  try { ws && ws.close(); } catch (e) {}
  proc.kill();
}
