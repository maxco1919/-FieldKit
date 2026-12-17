/* 合体层浏览器端到端测试：用无头 Edge + CDP 验证
 *   survival-guide 全部 21 个板块仍在；
 *   embed.js 注入的侧边栏入口 / 顶栏入口 / 总览卡片存在；
 *   survival-guide 的真实导出（blob + 立刻 revoke）确实经 AndroidBridge.saveFile 落盘；
 *   两个页面互相跳转、FieldKit 的 hash 路由与「返回手册」可用；
 *   全程无 JS 异常。
 *
 * 运行前先起本地服务：python -m http.server 8321 --bind 127.0.0.1 --directory web
 * 然后：node tests/merge-web-test.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9336;
const BASE = 'http://127.0.0.1:8321';
const OUT = path.join(HERE, 'shots-merge');
fs.mkdirSync(OUT, { recursive: true });

const INIT = `
try { localStorage.clear(); } catch (e) {}
window.__saved = [];
window.__toast = [];
window.__fakeTrack = { session: 1, track: [] };
window.AndroidBridge = {
  platform(){ return 'android'; },
  version(){ return '1.0'; },
  vibrate(){},
  toast(m){ window.__toast.push(m); },
  hasFlash(){ return false; },
  torchOn(){ return 'noflash'; },
  torchOff(){},
  torchState(){ return false; },
  keepScreenOn(){},
  beginTrack(rec){ window.__fakeTrack = window.__fakeTrack || {}; window.__fakeTrack.tracking = !!rec; return 'ok'; },
  endTrack(){},
  trackState(){ return JSON.stringify({tracking:false, service:false, profileLabel:null, session:1, count:0, dist:0, maxAlt:null, lat:null, lon:null}); },
  trackSince(){ return '[]'; },
  clearTrack(){},
  setRecording(){},
  exportGpx(c, n){ window.__saved.push({name:n, mime:'application/gpx+xml', content:c}); return 'ok'; },
  openMap(){ return 'amap'; },
  saveFile(name, mime, b64){ window.__saved.push({name:name, mime:mime, b64:b64}); return '已保存到「下载」文件夹：' + name; }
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
  '--window-size=390,844',
  'about:blank'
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
async function navigate(url) {
  await send('Page.navigate', { url });
  await sleep(500);
  await waitFor(async () => await evaluate('document.readyState === "complete"'), 45000, 250);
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

  // ---- 1. survival-guide 本体 ----
  await navigate(BASE + '/survival-guide.html');
  await waitFor(async () => (await evaluate('document.querySelectorAll(".nav-item[data-section]").length')) === 21, 60000, 300);
  await sleep(600);

  check('survival-guide 21 个板块导航全部存在', await evaluate('document.querySelectorAll(".nav-item[data-section]").length') === 21);
  const missing = await evaluate(`(() => {
    const ids = ['supplies','farm','team','knowledge','medical','survival','weapons','drill','checklist','calculator','advcalc','unit','morse','compass','fitness','translator','expert','games','paint','relax'];
    return ids.filter(i => !document.getElementById(i));
  })()`);
  check('20 个功能 section DOM 都存在', missing.length === 0, missing.join(','));
  check('侧边栏 FieldKit 入口已注入', await evaluate('document.querySelectorAll("#fkNavGroup [data-fk-open]").length') === 5);
  check('顶栏「户外」入口已注入', await evaluate('!!document.getElementById("fkTopLink") && document.getElementById("fkTopLink").getAttribute("href") === "index.html#now"'));
  check('总览页入口卡片已注入', await evaluate('!!document.getElementById("fkHomeCard")'));
  check('页面标题仍是末日生存手册', await evaluate('document.title.indexOf("末日生存手册") >= 0'), await evaluate('document.title'));

  // 原有导航仍可用
  await evaluate('document.querySelector(\'.nav-item[data-section="calculator"]\').click()');
  await sleep(400);
  check('原有侧边栏导航可用（切换到生存计算器）', await evaluate('document.getElementById("calculator").classList.contains("active")'));
  await shot('01-manual-home');
  await evaluate('document.querySelector(\'.nav-item[data-section="home"]\').click()');
  await sleep(400);

  // ---- 2. 总览栏目 → 对应板块 ----
  check('总览可点击栏目已就绪（6 栏目 + 6 卡片 + 4 统计卡）',
    await evaluate('document.querySelectorAll("#home .fk-clickable").length') === 16,
    '实际 ' + await evaluate('document.querySelectorAll("#home .fk-clickable").length'));
  await shot('00-home');

  const clickFeature = (label) => evaluate(`(() => {
    const el = Array.from(document.querySelectorAll('#home .hero .feature-item'))
      .find(x => x.textContent.indexOf('${label}') >= 0);
    if (!el) return false;
    el.click();
    return true;
  })()`);
  const backHome = async () => {
    await evaluate('document.querySelector(\'.nav-item[data-section="home"]\').click()');
    await sleep(250);
  };

  await clickFeature('物资管理');
  await sleep(350);
  check('点击「物资管理」跳到物资储备', await evaluate('document.getElementById("supplies").classList.contains("active")'));
  await backHome();
  await clickFeature('基础百科');
  await sleep(350);
  check('点击「基础百科」跳到基础百科', await evaluate('document.getElementById("knowledge").classList.contains("active")'));
  await backHome();
  await clickFeature('武器大全');
  await sleep(350);
  check('点击「武器大全」跳到武器大全', await evaluate('document.getElementById("weapons").classList.contains("active")'));
  await backHome();
  await clickFeature('末日预演');
  await sleep(350);
  check('点击「末日预演」跳到末日预演', await evaluate('document.getElementById("drill").classList.contains("active")'));
  await backHome();

  // 键盘 Enter 也能触发
  await evaluate(`(() => {
    const el = Array.from(document.querySelectorAll('#home .hero .feature-item'))
      .find(x => x.textContent.indexOf('医疗常识') >= 0);
    el.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
  })()`);
  await sleep(350);
  check('键盘 Enter 触发「医疗常识」跳转', await evaluate('document.getElementById("medical").classList.contains("active")'));
  await backHome();

  const clickCard = (title) => evaluate(`(() => {
    const t = Array.from(document.querySelectorAll('#home .card-grid .card .card-title'))
      .find(x => x.textContent.trim() === '${title}');
    if (!t) return false;
    t.closest('.card').click();
    return true;
  })()`);

  await clickCard('水的获取');
  await sleep(350);
  check('点击「水的获取」→ 野外生存/取水净水',
    await evaluate('document.getElementById("survival").classList.contains("active") && document.getElementById("sub-water").classList.contains("active")'));
  await backHome();
  await clickCard('生火技术');
  await sleep(350);
  check('点击「生火技术」→ 野外生存/生火技术',
    await evaluate('document.getElementById("survival").classList.contains("active") && document.getElementById("sub-fire").classList.contains("active")'));
  await backHome();
  await clickCard('庇护所搭建');
  await sleep(350);
  check('点击「庇护所搭建」→ 野外生存/庇护所',
    await evaluate('document.getElementById("survival").classList.contains("active") && document.getElementById("sub-shelter").classList.contains("active")'));
  await backHome();
  await clickCard('食物获取');
  await sleep(350);
  check('点击「食物获取」→ 野外生存/觅食与陷阱',
    await evaluate('document.getElementById("survival").classList.contains("active") && document.getElementById("sub-food").classList.contains("active")'));
  await backHome();
  await clickCard('急救技能');
  await sleep(350);
  check('点击「急救技能」→ 医疗常识/急救技能',
    await evaluate('document.getElementById("medical").classList.contains("active") && document.getElementById("sub-firstaid").classList.contains("active")'));
  await backHome();
  await clickCard('导航定向');
  await sleep(350);
  check('点击「导航定向」→ 野外生存/导航定向',
    await evaluate('document.getElementById("survival").classList.contains("active") && document.getElementById("sub-nav").classList.contains("active")'));
  await backHome();

  // ---- 3. 去掉打赏入口与署名联系方式 ----
  check('请喝咖啡按钮与二维码弹窗已移除',
    await evaluate('!document.getElementById("coffeeBtn") && !document.getElementById("coffeeModal")'));
  const innerText = await evaluate('document.body.innerText');
  check('页面不再显示打赏文案与作者联系方式',
    innerText.indexOf('请作者喝杯咖啡') < 0 && innerText.indexOf('请喝咖啡') < 0 &&
    innerText.indexOf('Designed By') < 0 && innerText.indexOf('541574844') < 0 &&
    innerText.indexOf('hehuaqitom') < 0);
  check('原版权声明段落保留', innerText.indexOf('禁止商用') >= 0);

  // ---- 2. 真实 blob 导出：立即 revokeObjectURL + AndroidBridge.saveFile ----
  const savedCountBefore = await evaluate('window.__saved.length');
  await evaluate('exportUnified && exportUnified()');
  await waitFor(async () => await evaluate('window.__saved.some(x => x.name && x.name.indexOf("survival-backup-") === 0)'), 8000, 200);
  const backup = await evaluate(`(() => {
    const s = window.__saved.find(x => x.name && x.name.indexOf('survival-backup-') === 0);
    if (!s) return null;
    let obj = null;
    try { obj = JSON.parse(decodeURIComponent(escape(atob(s.b64)))); } catch (e) {
      try { obj = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.b64), c => c.charCodeAt(0)))); } catch (e2) { obj = null; }
    }
    return { name: s.name, mime: s.mime, keys: obj ? Object.keys(obj) : null };
  })()`);
  check('统一备份导出接到原生 saveFile', !!backup, backup ? backup.name : 'null');
  check('备份内容包含 supplies/farm/team', !!backup && backup.keys && ['supplies','farm','team'].every(k => backup.keys.includes(k)), backup ? JSON.stringify(backup.keys) : '');

  // data URL 导出（绘画走这条路径）：合成一个等价点击验证
  await evaluate(`(() => {
    const a = document.createElement('a');
    a.href = 'data:text/plain;base64,' + btoa('hello-fieldkit');
    a.download = 'paint-test.txt';
    document.body.appendChild(a);
    a.click();
    a.remove();
  })()`);
  await waitFor(async () => await evaluate('window.__saved.some(x => x.name === "paint-test.txt")'), 5000, 200);
  const paint = await evaluate(`(() => {
    const s = window.__saved.find(x => x.name === 'paint-test.txt');
    return s ? { mime: s.mime, text: atob(s.b64) } : null;
  })()`);
  check('data URL 导出（自由绘画路径）接到原生', !!paint && paint.text === 'hello-fieldkit', JSON.stringify(paint));

  // ---- 3. 跳到 FieldKit ----
  await navigate(BASE + '/index.html#tools');
  await waitFor(async () => await evaluate('document.querySelectorAll(".page").length === 5'), 30000, 200);
  await sleep(700);
  check('FieldKit 五个页面都在', await evaluate('document.querySelectorAll(".page").length') === 5);
  check('FieldKit 页面「返回手册」按钮已注入', await evaluate('!!document.getElementById("fkBackGuide") && document.getElementById("fkBackGuide").getAttribute("href") === "survival-guide.html"'));
  check('hash #tools 路由生效', await evaluate('document.getElementById("page-tools").classList.contains("active")'), await evaluate('(document.querySelector(".page.active")||{}).id'));
  await shot('02-fieldkit-tools');

  await navigate(BASE + '/index.html#compass');
  await waitFor(async () => await evaluate('document.getElementById("page-compass").classList.contains("active")'), 10000, 250);
  check('hash #compass 路由生效', await evaluate('document.getElementById("page-compass").classList.contains("active")'));

  // 按真实路径验证「返回手册」：手册 → 点顶部入口 → FieldKit → 点返回手册（history.back）
  await navigate(BASE + '/survival-guide.html');
  await waitFor(async () => await evaluate('document.querySelectorAll(".nav-item[data-section]").length === 21 && !!document.getElementById("fkTopLink") && !!window.__fkBack'), 30000, 250);
  await evaluate('document.getElementById("fkTopLink").click()');
  await waitFor(async () => await evaluate('location.pathname.endsWith("/index.html") && document.readyState === "complete" && document.querySelectorAll(".page").length === 5 && !!document.getElementById("fkBackGuide") && !!window.__fkBack'), 30000, 250);
  await evaluate('document.getElementById("fkBackGuide").click()');
  await waitFor(async () => await evaluate('location.pathname.endsWith("/survival-guide.html") && document.readyState === "complete"'), 30000, 250);
  check('通过入口进 FieldKit 再点「返回手册」能回到手册', await evaluate('location.pathname.endsWith("/survival-guide.html") && document.querySelectorAll(".nav-item[data-section]").length === 21'));

  check('全程无 JS 异常', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 项通过`);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(results, null, 2));
  process.exitCode = failed.length ? 1 : 0;
} catch (e) {
  console.error('测试中断:', e.message);
  console.error('已收集错误:', errors.slice(0, 5));
  process.exitCode = 2;
} finally {
  try { ws && ws.close(); } catch (e) {}
  proc.kill();
}
