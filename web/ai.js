/* FieldKit 离线识物 · 植物识别前端（已移除矿石模块） */
(function () {
  'use strict';
  var B = window.AndroidBridge || null;
  var pendingId = null;
  var seq = 0;
  var isBusy = false;
  var facts = null;
  var lookalikes = null;
  var currentRes = null;

  var $ = function (id) { return document.getElementById(id); };
  var btnCamera = $('btnCamera'), btnPick = $('btnPick'), statusEl = $('aiStatus');
  var results = $('results'), warnLine = $('warnLine');

  function loadFacts() {
    Promise.all([
      fetch('plant-facts.json').then(function (r) { return r.json(); }).then(function (d) { return (d && d.facts) || {}; }).catch(function () { return {}; }),
      fetch('plant-lookalikes.json').then(function (r) { return r.json(); }).then(function (d) { return (d && d.genus) || {}; }).catch(function () { return {}; })
    ]).then(function (arr) {
      facts = arr[0] || {};
      lookalikes = arr[1] || {};
      window.__fkAIFactsReady = true;
    });
  }
  loadFacts();

  function setBusy(busy, text) {
    isBusy = busy;
    btnCamera.disabled = busy;
    btnPick.disabled = busy;
    if (busy) {
      statusEl.innerHTML = '<span class="spinner"></span> ' + (text || '正在本地识别，请稍候…');
    }
  }

  function resetUi() {
    pendingId = null;
    currentRes = null;
    setBusy(false, '');
    results.style.display = 'none';
    warnLine.hidden = true;
    var img = $('previewImg');
    img.style.display = 'none';
    img.src = '';
    $('previewHint').style.display = '';
    $('previewHint').textContent = '还没有图片';
    showStatus();
  }

  function showStatus() {
    if (!B) {
      statusEl.textContent = '需要在安卓 App 内使用（浏览器预览不支持本地模型）';
      btnCamera.disabled = true;
      btnPick.disabled = true;
      return;
    }
    try {
      var st = JSON.parse(B.aiStatus ? (B.aiStatus() || '{}') : '{}');
      var plant = st.plant || {};
      statusEl.textContent = plant.ready
        ? '模型：' + (plant.model || 'plant-4066') + ' · ' + (plant.classes || 4066) + ' 类 · 完全离线，图片不上传'
        : '植物模型未就绪';
      btnCamera.disabled = !plant.ready;
      btnPick.disabled = !plant.ready;
    } catch (e) {
      statusEl.textContent = '无法读取模型状态';
    }
  }

  function request(kind) {
    if (!B || isBusy) return;
    pendingId = 'ai-' + Date.now() + '-' + (++seq);
    setBusy(true, kind === 'camera' ? '正在等待拍照…' : '正在等待选图…');
    try {
      if (kind === 'camera' && typeof B.aiCapture === 'function') B.aiCapture('plant', pendingId);
      else if (typeof B.aiPick === 'function') B.aiPick('plant', pendingId);
      else throw new Error('native bridge missing');
    } catch (e) {
      resetUi();
      fail(pendingId, '无法调用原生识物接口');
    }
  }

  function fail(requestId, msg) {
    if (requestId && pendingId && requestId !== pendingId) return;
    pendingId = null;
    setBusy(false, '');
    showStatus();
    results.style.display = 'none';
    warnLine.hidden = false;
    warnLine.className = 'error';
    warnLine.textContent = msg || '识别失败';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function render(res) {
    if (!res || !res.ok) return fail(res && res.requestId, (res && res.error) || '识别失败');
    pendingId = null;
    setBusy(false, '');
    showStatus();

    if (res.preview) {
      var img = $('previewImg');
      img.src = res.preview;
      img.style.display = 'block';
      $('previewHint').style.display = 'none';
    }
    var top = res.top || [];
    if (!top.length) return fail(res.requestId, '模型没有返回结果');
    var first = top[0];
    $('topZh').textContent = first.species || first.zh || '未知';
    $('topLatin').textContent = first.latin || '';
    var pct0 = Math.round((first.score || 0) * 100);
    $('topScore').textContent = pct0 + '%';
    var fam = [first.family, first.genus].filter(Boolean).join(' · ');
    $('topSub').textContent = fam;

    // 可信度条：置信度 + 与第二名的差距 + 原生 uncertain 标记
    var second = top[1] ? (top[1].score || 0) : 0;
    var margin = (first.score || 0) - second;
    var trust = res.belowThreshold ? 'low' : (margin < 0.15 || (first.score || 0) < 0.6 ? 'mid' : 'high');
    var trustFill = $('trustFill'), trustLabel = $('trustLabel');
    trustFill.style.width = Math.max(6, Math.min(100, pct0)) + '%';
    trustFill.style.background = trust === 'high' ? 'var(--accent)' : (trust === 'mid' ? 'var(--warn)' : 'var(--danger)');
    trustLabel.className = 'trust-label ' + trust;
    trustLabel.textContent = trust === 'high' ? '很可能' : (trust === 'mid' ? '可能，建议多角度确认' : '不确定，请重拍');

    var html = '';
    for (var i = 1; i < top.length; i++) {
      var it = top[i];
      var pct = Math.max(0, Math.min(100, Math.round((it.score || 0) * 100)));
      html += '<div class="row"><div class="name"><span>' + escapeHtml(it.species || it.zh) +
        '</span><span class="lat">' + escapeHtml(it.latin || '') + '</span><span class="pct">' + pct + '%</span></div>' +
        '<div class="bar"><i style="width:' + pct + '%"></i></div></div>';
    }
    $('otherRows').innerHTML = html;
    $('resultMeta').textContent = '模型 ' + (res.model || '') + ' · 推理 ' + (res.latencyMs == null ? '—' : res.latencyMs + ' ms') +
      ' · 共 ' + (res.classes || 4066) + ' 类；结果仅供科普参考。';

    warnLine.hidden = !res.belowThreshold;
    if (res.belowThreshold) {
      warnLine.className = 'warn';
      warnLine.textContent = '置信度较低：建议换角度、靠近花/叶、在光线充足处重拍一次。';
    }
    results.style.display = 'block';
    currentRes = res;
    renderFacts(res);
    renderLookalikes(res);
    results.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderLookalikes(res) {
    var box = $('lookalikes'), list = $('lookalikesList');
    if (!box || !list) return;
    var html = '';
    var top = res.top || [];
    var seen = {};
    for (var i = 0; i < top.length && i < 3; i++) {
      var it = top[i] || {};
      var g = it.genus || '';
      if (!g && it.species) {
        // 兜底：从中文全名“科_属_种”拆属
        var parts = String(it.species).split('_');
        if (parts.length >= 3) g = parts[1];
      }
      if (!g || seen[g]) continue;
      var hint = lookalikes && lookalikes[g];
      if (!hint) continue;
      seen[g] = 1;
      var low = i === 0 && res.belowThreshold;
      html += '<li><b>' + escapeHtml(g) + '</b>' + (low ? '（首选结果置信度低）' : '') + '：' + escapeHtml(hint) + '</li>';
    }
    if (html) {
      list.innerHTML = html;
      box.classList.remove('hidden');
    } else {
      list.innerHTML = '';
      box.classList.add('hidden');
    }
  }

  function renderFacts(res) {
    if (!res || !res.top || !res.top.length) return;
    var badge = $('toxBadge');
    var edibleEl = $('factsEdible');
    var usesEl = $('factsUses');
    var warnEl = $('factsWarning');
    var noteEl = $('factsNote');
    if (facts === null) {
      badge.className = 'tox-badge unknown';
      badge.textContent = '资料加载中…';
      edibleEl.textContent = '';
      usesEl.innerHTML = '';
      warnEl.textContent = '';
      noteEl.textContent = '';
      return;
    }
    var first = res.top[0];
    var f = facts[String(first.id)] || null;
    var low = !!res.belowThreshold;
    if (!f) {
      badge.className = 'tox-badge unknown';
      badge.textContent = '暂无资料';
      edibleEl.innerHTML = '<b>可食性：</b>未知，请勿采食。';
      usesEl.innerHTML = '';
      warnEl.textContent = (low ? '识别置信度较低；' : '') + '该物种暂无可靠的用途/可食性资料，请勿根据 App 识别结果采食或用药。';
      noteEl.textContent = '资料库仅覆盖部分常见/有毒物种；未收录不代表可食。';
      return;
    }
    var cls = f.toxicity === 'toxic' ? 'toxic' : (f.toxicity === 'caution' ? 'caution' : (f.toxicity === 'food' ? 'food' : 'unknown'));
    badge.className = 'tox-badge ' + cls;
    badge.textContent = f.toxicityLabel || '未知';
    edibleEl.innerHTML = '<b>能不能吃：</b>' + escapeHtml(f.edibility || '不确定，请勿食用');
    var html = '';
    (f.uses || []).forEach(function (u) { html += '<li>' + escapeHtml(u) + '</li>'; });
    usesEl.innerHTML = html;
    warnEl.textContent = (low ? '当前识别置信度较低，以下物种资料可能不对应拍摄植物；' : '') + (f.warning || '请勿仅凭 App 识别结果采食或用药。');
    noteEl.textContent = '资料为初步科普整理，仅供户外参考；不能替代专业鉴定。';
  }

  window.__fkAI = {
    onResult: function (res) {
      if (pendingId && res && res.requestId && res.requestId !== pendingId) return;
      try { render(res); } catch (e) { fail(res && res.requestId, '渲染结果失败'); }
    }
  };

  var factsWait = setInterval(function () {
    if (window.__fkAIFactsReady) {
      clearInterval(factsWait);
      if (currentRes) renderFacts(currentRes);
    }
  }, 100);

  window.__fkBack = function () {
    if (results.style.display === 'block' || warnLine.hidden === false) {
      resetUi();
      return 'handled';
    }
    return 'page';
  };

  $('aiBack').addEventListener('click', function () {
    if (window.history.length > 1) history.back();
    else location.href = 'index.html#tools';
  });
  btnCamera.addEventListener('click', function () { request('camera'); });
  btnPick.addEventListener('click', function () { request('pick'); });

  showStatus();
})();
