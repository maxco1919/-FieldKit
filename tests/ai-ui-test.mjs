/* 离线识物（植物试用）前端测试：ai.html + native bridge 模拟 + 入口注入。
 * 前置：python -m http.server 8321 --bind 127.0.0.1 --directory web
 * 运行：node tests/ai-ui-test.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9340;
const BASE = 'http://127.0.0.1:8321';
const OUT = path.join(HERE, 'shots-ai');
fs.mkdirSync(OUT, { recursive: true });

const INIT = `
try { localStorage.clear(); } catch (e) {}
window.__lastAi = null;
window.AndroidBridge = {
  platform(){ return 'android'; }, version(){ return '1.0'; }, vibrate(){}, toast(){},
  hasFlash(){ return false; }, torchOn(){ return 'noflash'; }, torchOff(){}, torchState(){ return false; },
  keepScreenOn(){}, beginTrack(){ return 'ok'; }, endTrack(){},
  trackState(){ return '{"tracking":false,"service":false,"session":1,"count":0,"dist":0,"maxAlt":null,"lat":null,"lon":null}'; },
  trackSince(){ return '[]'; }, clearTrack(){}, setRecording(){}, exportGpx(){ return 'ok'; },
  openMap(){ return 'amap'; }, saveFile(){ return 'ok'; },
  aiStatus(){ return JSON.stringify({plant:{ready:true,loaded:false,classes:4066,model:'plant-4066-qdq-int8-cal-v2'}}); },
  aiCapture(mode, requestId){ window.__lastAi = {kind:'camera', mode:mode, requestId:requestId}; },
  aiPick(mode, requestId){ window.__lastAi = {kind:'pick', mode:mode, requestId:requestId}; }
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
  '--remote-debugging-port=' + PORT, '--user-data-dir=' + prof,
  '--no-first-run', '--no-default-browser-check', '--window-size=390,844', 'about:blank'
], { stdio: 'ignore' });

let ws, msgId = 0;
const pending = new Map();
const errors = [];
const results = [];
function send(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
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
async function nav(url) {
  await send('Page.navigate', { url });
  await sleep(400);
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

  await nav(BASE + '/ai.html');
  await waitFor(async () => await evaluate('document.readyState === "complete" && !!window.__fkAI && window.__fkAIFactsReady === true && !document.getElementById("btnCamera").disabled'), 15000, 200);
  check('识物页加载并显示模型状态', (await evaluate('document.getElementById("aiStatus").textContent')).indexOf('4066') >= 0, await evaluate('document.getElementById("aiStatus").textContent'));
  check('矿石模式已移除（只保留植物）', await evaluate('!document.getElementById("modeMineral")'));
  check('无横向溢出', await evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'));
  await shot('ai-input');

  // 拍照 -> bridge 调用 -> 模拟原生返回
  await evaluate('document.getElementById("btnCamera").click()');
  await sleep(150);
  const req = await evaluate('window.__lastAi && window.__lastAi.kind === "camera" && window.__lastAi.mode === "plant" ? window.__lastAi.requestId : null');
  check('点「拍照识别」调用 aiCapture(plant, requestId)', !!req, String(req));
  check('等待相机时按钮被禁用', await evaluate('document.getElementById("btnCamera").disabled === true'));
  await evaluate(`window.__fkAI.onResult({
    requestId: ${JSON.stringify(req)}, mode: 'plant', ok: true,
    model: 'plant-4066-qdq-int8-cal-v2', classes: 4066, latencyMs: 321, belowThreshold: false,
    preview: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
    top: [
      { id: 838, score: 0.8123, zh: '大戟科_蓖麻属_蓖麻', species: '蓖麻', genus: '蓖麻属', family: '大戟科', latin: 'Ricinus communis' },
      { id: 2, score: 0.0912, zh: '唇形科_大青属_红萼龙吐珠', species: '红萼龙吐珠', genus: '大青属', family: '唇形科', latin: 'Clerodendrum speciosum' },
      { id: 3, score: 0.0201, zh: '唇形科_大青属_龙吐珠', species: '龙吐珠', genus: '大青属', family: '唇形科', latin: 'Clerodendrum thomsoniae' }
    ]
  })`);
  await sleep(400);
  check('结果卡片显示首位中文名/拉丁名/概率',
    await evaluate('document.getElementById("topZh").textContent === "蓖麻" && document.getElementById("topLatin").textContent === "Ricinus communis" && document.getElementById("topScore").textContent === "81%"'),
    await evaluate('document.getElementById("topZh").textContent + " | " + document.getElementById("topScore").textContent'));
  check('结果卡片显示科属与其余候选', await evaluate('document.getElementById("topSub").textContent.indexOf("大戟科") >= 0 && document.getElementById("otherRows").textContent.indexOf("红萼龙吐珠") >= 0'));
  check('识别结果附带用途与可食性分析（有毒植物）',
    await evaluate('document.getElementById("toxBadge").textContent.indexOf("有毒") >= 0 && document.getElementById("factsEdible").textContent.indexOf("不可食用") >= 0 && document.getElementById("factsUses").textContent.indexOf("蓖麻油") >= 0 && document.getElementById("factsWarning").textContent.indexOf("蓖麻毒素") >= 0'),
    await evaluate('document.getElementById("toxBadge").textContent + " | " + document.getElementById("factsEdible").textContent'));
  check('结果显示预览图与推理耗时', await evaluate('document.getElementById("previewImg").style.display === "block" && document.getElementById("resultMeta").textContent.indexOf("321") >= 0'));
  check('结果出来后按钮恢复可用', await evaluate('document.getElementById("btnCamera").disabled === false && document.getElementById("btnPick").disabled === false'));
  await shot('ai-result');

  // 低置信度提示
  await evaluate(`window.__lastAi = null; document.getElementById("btnPick").click()`);
  await sleep(150);
  const req2 = await evaluate('window.__lastAi && window.__lastAi.kind === "pick" ? window.__lastAi.requestId : null');
  await evaluate(`window.__fkAI.onResult({requestId:${JSON.stringify(req2)}, mode:'plant', ok:true, model:'m', classes:4066, latencyMs:10, belowThreshold:true, top:[{score:0.21,species:'未知',latin:'',family:'',genus:''}]})`);
  await sleep(300);
  check('低置信度时给出重拍提示', await evaluate('document.getElementById("warnLine").hidden === false && document.getElementById("warnLine").textContent.indexOf("置信度较低") >= 0'));
  check('返回键先重置识物结果状态', await evaluate('window.__fkBack()') === 'handled' && await evaluate('document.getElementById("results").style.display') === 'none');
  check('再按返回交给原生回上一页', await evaluate('window.__fkBack()') === 'page');

  // 错误回调
  await evaluate('document.getElementById("btnCamera").click()');
  await sleep(150);
  const req3 = await evaluate('window.__lastAi && window.__lastAi.requestId');
  await evaluate(`window.__fkAI.onResult({requestId:${JSON.stringify(req3)}, ok:false, error:'识别失败：测试错误'})`);
  await sleep(200);
  check('原生错误回调显示错误信息', await evaluate('document.getElementById("warnLine").textContent.indexOf("测试错误") >= 0'));

  // FieldKit 工具页入口
  await nav(BASE + '/index.html#tools');
  await waitFor(async () => await evaluate('document.querySelectorAll(".page").length === 5 && !!document.getElementById("fkAiEntry")'), 15000, 200);
  check('FieldKit 工具页出现离线识物入口', await evaluate('document.querySelector("#fkAiEntry a").getAttribute("href") === "ai.html" && !!document.querySelector("#fkAiEntry .fk-ai-icon")'));

  // 手册侧边栏入口 -> 点击进入 ai.html
  await nav(BASE + '/survival-guide.html');
  await waitFor(async () => await evaluate('document.getElementById("fkAiNav") && document.getElementById("fkHomeAiTile") && window.__fkBack'), 30000, 250);
  check('离线识物图标位于侧边栏「总览」后面', await evaluate('document.querySelector(\'.nav-item[data-section="home"]\').nextElementSibling.id === "fkAiNav" && document.querySelector("#fkAiNav .nav-icon img").getAttribute("src") === "ai-icon.svg"'));
  check('总览页统计卡后面有离线识物大图标入口', await evaluate('document.querySelector(".stats-grid").nextElementSibling.id === "fkHomeAiTile" && document.getElementById("fkHomeAiTile").getAttribute("href") === "ai.html"'));
  await evaluate('document.getElementById("fkAiNav").click()');
  await waitFor(async () => await evaluate('location.pathname.endsWith("/ai.html") && !!window.__fkAI'), 15000, 200);
  check('从手册侧边栏可进入离线识物页', await evaluate('location.pathname.endsWith("/ai.html")'));

  check('全程无 JS 异常', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 项通过`);
  fs.writeFileSync(path.join(OUT, 'ai-report.json'), JSON.stringify(results, null, 2));
  process.exitCode = failed.length ? 1 : 0;
} catch (e) {
  console.error('测试中断:', e.message);
  console.error('已收集错误:', errors.slice(0, 5));
  process.exitCode = 2;
} finally {
  try { ws && ws.close(); } catch (e) {}
  proc.kill();
}
