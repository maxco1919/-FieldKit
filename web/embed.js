/* 荒野生存手册 — 双模块接线脚本（survival-guide ↔ FieldKit）
 *
 * 这个文件只做「接线」，不改动两个模块的业务逻辑：
 *   1. survival-guide 的导出按钮走 <a download> + blob/data URL，在 WebView 里会静默失败，
 *      这里统一转交给原生 AndroidBridge.saveFile() 写入系统「下载」目录。
 *   2. 在 survival-guide 左侧导航和总览页加入 FieldKit 户外导航入口。
 *   3. 在 FieldKit 页面加入「返回手册」按钮，并支持 #now/#compass/#back/#guide/#tools 路由。
 *
 * 浏览器里直接打开时没有 AndroidBridge，脚本安全跳过原生部分。
 */
(function () {
  'use strict';
  if (window.__fkEmbedLoaded) return;
  window.__fkEmbedLoaded = true;

  var B = window.AndroidBridge || null;
  var fkMobile = { markAllTables: function () {} };

  /* ---------- 1. 把 a[download] 接到原生保存 ---------- */
  if (B && typeof B.saveFile === 'function') {
    // survival-guide 在 a.click() 之后立刻 revokeObjectURL；点击事件里又要 fetch 这个 blob，
    // 直接 revoke 会让读取失败。把 revoke 推后一分钟，既不泄漏内存也不打断导出。
    try {
      var origRevoke = URL.revokeObjectURL;
      URL.revokeObjectURL = function (u) {
        if (typeof u === 'string' && u.indexOf('blob:') === 0) {
          setTimeout(function () { try { origRevoke.call(URL, u); } catch (e) {} }, 60000);
          return;
        }
        return origRevoke.apply(URL, arguments);
      };
    } catch (e) { /* 忽略 */ }

    function bytesToB64(bytes) {
      var chunk = 0x8000, out = '';
      for (var i = 0; i < bytes.length; i += chunk) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
      }
      return btoa(out);
    }

    function mimeFromName(name) {
      var n = String(name || '').toLowerCase();
      if (/\.png$/.test(n)) return 'image/png';
      if (/\.jpe?g$/.test(n)) return 'image/jpeg';
      if (/\.json$/.test(n)) return 'application/json';
      if (/\.gpx$/.test(n)) return 'application/gpx+xml';
      if (/\.html?$/.test(n)) return 'text/html';
      if (/\.txt$/.test(n)) return 'text/plain';
      return 'application/octet-stream';
    }

    function deliver(name, mime, b64) {
      try {
        var msg = B.saveFile(name, mime || mimeFromName(name), b64);
        if (msg && typeof B.toast === 'function') B.toast(msg);
      } catch (err) {
        if (typeof B.toast === 'function') B.toast('保存失败：' + (err && err.message ? err.message : err));
      }
    }

    function handleExport(href, filename) {
      if (href.indexOf('data:') === 0) {
        var m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(href);
        if (!m) { if (B.toast) B.toast('保存失败：无法解析导出内容'); return; }
        if (m[2]) { deliver(filename, m[1], m[3]); return; }
        var txt = '';
        try { txt = decodeURIComponent(m[3]); } catch (e) { txt = m[3]; }
        deliver(filename, m[1], bytesToB64(new TextEncoder().encode(txt)));
        return;
      }

      fetch(href).then(function (r) { return r.blob(); }).then(function (blob) {
        var fr = new FileReader();
        fr.onload = function () {
          var res = String(fr.result || '');
          var i = res.indexOf(',');
          if (i < 0) { if (B.toast) B.toast('保存失败：导出内容为空'); return; }
          deliver(filename, blob.type || mimeFromName(filename), res.slice(i + 1));
        };
        fr.onerror = function () { if (B.toast) B.toast('保存失败：读取导出内容出错'); };
        fr.readAsDataURL(blob);
      }).catch(function () {
        if (B.toast) B.toast('保存失败：无法读取导出内容');
      });
    }

    // survival-guide 的导出链接不挂到 DOM 上，直接 a.click()。这种点击不会冒泡到
    // document，所以必须在原型层面拦截 click()，才能接住 blob:/data: 导出。
    var origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      try {
        var href = this.href || '';
        var dl = this.getAttribute('download');
        if (dl && (href.indexOf('blob:') === 0 || href.indexOf('data:') === 0)) {
          handleExport(href, dl || 'download.bin');
          return;
        }
      } catch (e) { /* 回退到原行为 */ }
      return origAnchorClick.apply(this, arguments);
    };

    // 页面上真实存在的链接走原生捕获阶段，双保险
    document.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;
      if (!a) return;
      var href = a.href || '';
      if (href.indexOf('blob:') !== 0 && href.indexOf('data:') !== 0) return;

      ev.preventDefault();
      ev.stopImmediatePropagation();
      var filename = a.getAttribute('download') || 'download.bin';
      handleExport(href, filename);
    }, true);
  }

  /* ---------- 2. survival-guide：加入口 ---------- */
  var manualSidebar = document.querySelector('.nav-menu');
  if (manualSidebar) {
    var menu = manualSidebar;

    /* ---------- 页面内导航栈（给系统返回键用） ---------- */
    var origShowSection = window.showSection;
    var suppressNavPush = false;
    var navStack = [];

    function snapshotNav() {
      var sec = document.querySelector('.section.active');
      if (!sec) return { section: 'home' };
      var st = { section: sec.id };
      var activeSub = sec.querySelector('.sub-section.active');
      if (activeSub) st.sub = activeSub.id;
      var activeFarm = sec.querySelector('.farm-tab.active');
      if (activeFarm) st.sub = activeFarm.id;
      return st;
    }

    function navSame(a, b) {
      return JSON.stringify(a) === JSON.stringify(b);
    }

    function saveNavState() {
      try {
        history.replaceState({ fkStack: navStack.slice() }, '');
      } catch (e) {}
    }

    function pushNavState() {
      var st = snapshotNav();
      if (navStack.length && navSame(navStack[navStack.length - 1], st)) return;
      navStack.push(st);
      saveNavState();
    }

    function applyNav(st) {
      if (!st || !st.section) return;
      var old = suppressNavPush;
      suppressNavPush = true;
      try {
        if (typeof origShowSection === 'function') origShowSection(st.section);
        var secEl = document.getElementById(st.section);
        if (st.sub && secEl) {
          var target = document.getElementById(st.sub);
          if (target) {
            var ctrl = null;
            if (target.classList.contains('farm-tab')) {
              ctrl = secEl.querySelector('[data-farm-tab="' + target.id.replace(/^farm-tab-/, '') + '"]');
            } else if (target.id.indexOf('unit-') === 0) {
              var tab = target.id.slice(5);
              ctrl = Array.prototype.slice.call(secEl.querySelectorAll('.unit-sub-btn')).filter(function (b) {
                return (b.getAttribute('onclick') || '').indexOf("switchUnitTab('" + tab + "'") >= 0;
              })[0];
            } else if (target.id.indexOf('sub-') === 0) {
              ctrl = secEl.querySelector('.sub-nav-btn[data-sub="' + target.id.slice(4) + '"]');
            }
            if (ctrl) ctrl.click();
          }
        }
      } finally {
        suppressNavPush = old;
      }
      fkMobile.markAllTables();
    }

    if (typeof origShowSection === 'function') {
      window.showSection = function (sectionId) {
        if (!sectionId) return origShowSection.apply(this, arguments);
        var r = origShowSection.apply(this, arguments);
        if (!suppressNavPush) pushNavState();
        return r;
      };
    }

    // 从历史条目恢复（例如从 FieldKit 返回手册）
    (function restoreNav() {
      var saved = null;
      try { saved = history.state; } catch (e) {}
      if (saved && Array.isArray(saved.fkStack) && saved.fkStack.length) {
        navStack = saved.fkStack.slice();
        applyNav(navStack[navStack.length - 1]);
      } else {
        navStack = [snapshotNav()];
        saveNavState();
      }
    })();
    if (menu && !document.getElementById('fkNavGroup')) {
      var group = document.createElement('div');
      group.className = 'nav-group';
      group.id = 'fkNavGroup';
      group.innerHTML =
        '<div class="nav-group-title">户外导航 · FieldKit</div>' +
        '<button class="nav-item" data-fk-open="now"><span class="nav-icon">&#128205;</span><span>现在 · 定位与日照</span></button>' +
        '<button class="nav-item" data-fk-open="compass"><span class="nav-icon">&#129517;</span><span>罗盘 · 辨方向</span></button>' +
        '<button class="nav-item" data-fk-open="back"><span class="nav-icon">&#128694;</span><span>返程导航 · 轨迹地图</span></button>' +
        '<button class="nav-item" data-fk-open="tools"><span class="nav-icon">&#128243;</span><span>SOS 与照明工具</span></button>' +
        '<button class="nav-item" data-fk-open="guide"><span class="nav-icon">&#128214;</span><span>野外速查 44 条</span></button>';
      menu.appendChild(group);
      group.querySelectorAll('[data-fk-open]').forEach(function (b) {
        b.addEventListener('click', function (e) {
          e.preventDefault();
          location.href = 'index.html#' + b.getAttribute('data-fk-open');
        });
      });
    }

    var topRight = document.querySelector('.top-bar-right');
    if (topRight && !document.getElementById('fkTopLink')) {
      var link = document.createElement('a');
      link.id = 'fkTopLink';
      link.className = 'fk-top-link';
      link.href = 'index.html#now';
      link.innerHTML = '<span>🧭</span><span class="fk-top-link-text">户外</span>';
      link.title = '定位、罗盘、返程导航、SOS';
      topRight.insertBefore(link, topRight.firstChild);
    }

    // 总览首页的显眼入口卡片
    var home = document.getElementById('home');
    if (home && !document.getElementById('fkHomeCard')) {
      var card = document.createElement('div');
      card.id = 'fkHomeCard';
      card.className = 'fk-home-card';
      card.innerHTML =
        '<div class="fk-home-card-text">' +
          '<div class="fk-home-card-title">🧭 户外导航 · FieldKit</div>' +
          '<div class="fk-home-card-desc">定位、日出日落、气压天气、罗盘、返程导航、离线轨迹地图、SOS 频闪与真实闪光灯、GPX 导出。</div>' +
        '</div>' +
        '<a class="fk-home-card-btn" href="index.html#now">打开户外导航 →</a>';
      home.insertBefore(card, home.firstChild);
    }

    // 「总览」导航项后面的离线识物图标入口
    var homeNav = document.querySelector('.nav-item[data-section="home"]');
    if (homeNav && !document.getElementById('fkAiNav')) {
      var aiNav = document.createElement('button');
      aiNav.id = 'fkAiNav';
      aiNav.type = 'button';
      aiNav.className = 'nav-item fk-ai-nav';
      aiNav.title = '拍照识别植物（离线试用）';
      aiNav.innerHTML = '<span class="nav-icon"><img src="ai-icon.svg" alt=""></span>' +
        '<span>离线识物</span><span class="fk-ai-new">NEW</span>';
      homeNav.insertAdjacentElement('afterend', aiNav);
      aiNav.addEventListener('click', function () { location.href = 'ai.html'; });
    }

    // 总览页统计卡后面的离线识物大图标入口
    if (home && !document.getElementById('fkHomeAiTile')) {
      var statsGrid = home.querySelector('.stats-grid');
      if (statsGrid) {
        var aiTile = document.createElement('a');
        aiTile.id = 'fkHomeAiTile';
        aiTile.href = 'ai.html';
        aiTile.className = 'fk-home-ai-tile';
        aiTile.innerHTML = '<img src="ai-icon.svg" alt="" class="fk-ai-tile-icon">' +
          '<span class="fk-ai-tile-text"><strong>离线识物（试用）</strong>' +
          '<small>拍花识植物 · 本机 4066 类模型 · 图片不上传</small></span>' +
          '<span class="fk-ai-tile-arrow">→</span>';
        statsGrid.insertAdjacentElement('afterend', aiTile);
      }
    }

    /* ---------- 总览页栏目 → 对应板块 ---------- */
    function jumpTo(section, sub) {
      var old = suppressNavPush;
      suppressNavPush = true;
      try {
        if (typeof window.showSection === 'function') {
          window.showSection(section);
        } else {
          var navBtn = document.querySelector('.nav-item[data-section="' + section + '"]');
          if (navBtn) navBtn.click();
        }
        if (typeof window.closeSidebar === 'function') window.closeSidebar();
        if (sub) {
          var secEl = document.getElementById(section);
          var subBtn = secEl && secEl.querySelector('.sub-nav-btn[data-sub="' + sub + '"]');
          if (subBtn) {
            subBtn.click();
            try { subBtn.scrollIntoView({ inline: 'center', block: 'nearest' }); } catch (e) {}
          }
        }
      } finally {
        suppressNavPush = old;
      }
      if (!suppressNavPush) pushNavState();
      setTimeout(function () { fkMobile.markAllTables(); }, 60);
    }

    function makeJump(el, section, sub, label) {
      if (!el) return;
      el.classList.add('fk-clickable');
      el.setAttribute('role', 'button');
      el.setAttribute('tabindex', '0');
      el.setAttribute('title', '点击前往：' + label);
      el.setAttribute('aria-label', '跳转到' + label);
      el.addEventListener('click', function (e) {
        if (e) e.preventDefault();
        jumpTo(section, sub);
      });
      el.addEventListener('keydown', function (e) {
        var k = e.key || '';
        if (k === 'Enter' || k === ' ' || e.keyCode === 13 || e.keyCode === 32) {
          e.preventDefault();
          jumpTo(section, sub);
        }
      });
    }

    // 顶部 6 个栏目 → 主板块
    var featureMap = [
      ['物资管理', 'supplies', null],
      ['基础百科', 'knowledge', null],
      ['医疗常识', 'medical', null],
      ['野外生存', 'survival', null],
      ['武器大全', 'weapons', null],
      ['末日预演', 'drill', null]
    ];
    document.querySelectorAll('#home .hero .feature-item').forEach(function (el) {
      var text = (el.textContent || '').trim();
      for (var i = 0; i < featureMap.length; i++) {
        if (text.indexOf(featureMap[i][0]) >= 0) {
          makeJump(el, featureMap[i][1], null, featureMap[i][0]);
          break;
        }
      }
    });

    // 知识卡片 → 对应板块的具体子栏目
    var cardMap = [
      ['水的获取', 'survival', 'water'],
      ['生火技术', 'survival', 'fire'],
      ['庇护所搭建', 'survival', 'shelter'],
      ['食物获取', 'survival', 'food'],
      ['急救技能', 'medical', 'firstaid'],
      ['导航定向', 'survival', 'nav']
    ];
    document.querySelectorAll('#home .card-grid .card').forEach(function (el) {
      var t = el.querySelector('.card-title');
      var title = t ? (t.textContent || '').trim() : '';
      for (var i = 0; i < cardMap.length; i++) {
        if (title === cardMap[i][0]) {
          makeJump(el, cardMap[i][1], cardMap[i][2], cardMap[i][0]);
          break;
        }
      }
    });

    // 统计卡片 → 对应板块
    var statMap = [
      ['物资总类', 'supplies'],
      ['物资即将过期', 'supplies'],
      ['知识条目', 'knowledge'],
      ['医疗记录', 'medical']
    ];
    document.querySelectorAll('#home .stats-grid .stat-card').forEach(function (el) {
      var l = el.querySelector('.stat-label');
      var label = l ? (l.textContent || '').trim() : '';
      for (var i = 0; i < statMap.length; i++) {
        if (label === statMap[i][0]) {
          makeJump(el, statMap[i][1], null, label);
          break;
        }
      }
    });

    /* ---------- 手机布局：管理表格变卡片，宽表格加滑动提示 ---------- */
    (function mobileTables() {
      function annotateTbody(tbody) {
        var table = tbody.closest('table');
        var head = table && table.tHead && table.tHead.rows[0];
        if (!head) return;
        var labels = Array.prototype.map.call(head.cells, function (th) {
          return (th.textContent || '').trim();
        });
        Array.prototype.forEach.call(tbody.rows, function (tr) {
          if (tr.cells.length !== labels.length) return;
        Array.prototype.forEach.call(tr.cells, function (td, i) {
          if (labels[i]) td.setAttribute('data-fk-label', labels[i]);
          if (td.colSpan > 1) return;
          // 包一层值容器：cell 里可能同时有状态圆点和文本、或两个按钮，
          // 不包的话 flex 布局会把它们拆成多个分散的 item。
          var wrapped = false;
          for (var c = 0; c < td.children.length; c++) {
            if (td.children[c].classList && td.children[c].classList.contains('fk-cell-val')) {
              wrapped = true;
              break;
            }
          }
          if (!wrapped) {
            var wrap = document.createElement('span');
            wrap.className = 'fk-cell-val';
            while (td.firstChild) wrap.appendChild(td.firstChild);
            td.appendChild(wrap);
          }
        });
        });
      }

      // 物资 / 农事表格：手机上改成一张张卡片（原 JS 会重绘 tbody，这里持续补标签）
      ['supplyTable', 'cropTable', 'livestockTable'].forEach(function (id) {
        var tbody = document.getElementById(id);
        if (!tbody) return;
        var box = tbody.closest('.table-container');
        if (box) box.classList.add('fk-card-table');
        annotateTbody(tbody);
        if (window.MutationObserver) {
          try {
            new MutationObserver(function () { annotateTbody(tbody); }).observe(tbody, { childList: true });
          } catch (e) {}
        }
      });

      function markTable(container) {
        if (!container || container.classList.contains('fk-card-table')) return;
        var table = container.querySelector('table');
        if (!table) return;
        if (!container.offsetParent) return; // 隐藏中的子栏目，等显示后再量
        var over = table.scrollWidth > container.clientWidth + 4;
        container.classList.toggle('fk-table-overflow', over);
        var prev = container.previousElementSibling;
        var hint = prev && prev.classList && prev.classList.contains('fk-table-scroll-hint') ? prev : null;
        if (over) {
          if (!hint) {
            hint = document.createElement('div');
            hint.className = 'fk-table-scroll-hint';
            hint.textContent = '⇆ 左右滑动查看完整表格';
            container.parentNode.insertBefore(hint, container);
          }
        } else if (hint && hint.parentNode) {
          hint.parentNode.removeChild(hint);
        }
      }

      function markAllTables() {
        document.querySelectorAll('.section').forEach(function (sec) {
          sec.querySelectorAll('.table-container').forEach(markTable);
        });
      }
      fkMobile.markAllTables = markAllTables;

      document.querySelectorAll('.table-container').forEach(function (c) {
        if (c.classList.contains('fk-card-table')) return;
        markTable(c);
        if (window.ResizeObserver) {
          try {
            var ro = new ResizeObserver(function () { markTable(c); });
            ro.observe(c);
            if (!window.__fkTableRO) window.__fkTableRO = [];
            window.__fkTableRO.push(ro);
          } catch (e) {}
        }
      });

      var timer = null;
      window.addEventListener('resize', function () {
        clearTimeout(timer);
        timer = setTimeout(markAllTables, 120);
      });
      document.querySelectorAll('.nav-item[data-section]').forEach(function (n) {
        n.addEventListener('click', function () { setTimeout(markAllTables, 60); });
      });
      document.querySelectorAll('.sub-nav-btn').forEach(function (n) {
        n.addEventListener('click', function () { setTimeout(markAllTables, 60); });
      });
      setTimeout(markAllTables, 120);
    })();

    /* ---------- 移除打赏入口与作者联系方式 ---------- */
    ['coffeeBtn', 'coffeeModal'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    });
    // 只去掉署名/联系方式的段落，保留下面的版权声明段落
    document.querySelectorAll('#home .info-panel p').forEach(function (p) {
      var txt = p.textContent || '';
      if (txt.indexOf('Designed By') >= 0 || txt.indexOf('541574844') >= 0 || txt.indexOf('hehuaqitom') >= 0) {
        if (p.parentNode) p.parentNode.removeChild(p);
      }
    });

    // 子栏目切换也记一级（等原点击处理把 DOM 切完再记）
    document.addEventListener('click', function (ev) {
      if (suppressNavPush) return;
      var t = ev.target && ev.target.closest
        ? ev.target.closest('.sub-nav-btn[data-sub], .sub-nav-btn[data-farm-tab], .unit-sub-btn')
        : null;
      if (!t) return;
      setTimeout(function () { pushNavState(); }, 0);
    });

    /* ---------- 系统返回键：一层一层往上退 ---------- */
    window.__fkBack = function () {
      // 1) 最上层：任意打开的模态弹窗
      var modals = document.querySelectorAll('.modal-overlay.active');
      if (modals.length) {
        var m = modals[modals.length - 1];
        var closeBtn = m.querySelector('.modal-close');
        if (closeBtn) closeBtn.click();
        if (m.classList.contains('active')) m.classList.remove('active');
        return 'handled';
      }

      // 2) 解压空间：3D 小屋
      var warm = document.getElementById('warmRoom');
      if (warm && warm.classList.contains('warm-open')) {
        var wb = document.getElementById('warmBack');
        if (wb) wb.click();
        else {
          try { if (typeof window.relax_closeWarm === 'function') window.relax_closeWarm(); } catch (e) {}
          warm.classList.remove('warm-open');
        }
        return 'handled';
      }

      // 3) 解压空间：音乐房（钢琴页先回播放器页，再关闭音乐房）
      var music = document.getElementById('musicRoom');
      if (music && music.classList.contains('music-open')) {
        var pianoTab = music.querySelector('.music-tab[data-music-tab="piano"].music-active');
        if (pianoTab) {
          var playerTab = music.querySelector('.music-tab[data-music-tab="player"]');
          if (playerTab) playerTab.click();
          else { try { if (typeof window.music_switchTab === 'function') window.music_switchTab('player'); } catch (e) {} }
          return 'handled';
        }
        var mb = music.querySelector('.music-back');
        if (mb) mb.click();
        else { try { if (typeof window.music_close === 'function') window.music_close(); } catch (e) {} music.classList.remove('music-open'); }
        return 'handled';
      }

      // 4) 小游戏内页 → 回到小游戏列表
      var game = document.querySelector('.game-section.active');
      if (game) {
        var gb = game.querySelector('button[onclick*="_back()"]');
        if (gb) gb.click();
        else {
          game.classList.remove('active');
          var gl = document.getElementById('games');
          if (gl) gl.classList.add('active');
        }
        return 'handled';
      }

      // 5) 页面内导航栈：上一级板块 / 上一级子栏目
      if (navStack.length > 1) {
        navStack.pop();
        applyNav(navStack[navStack.length - 1]);
        saveNavState();
        return 'handled';
      }
      return 'page';
    };
  }

  /* ---------- 3. FieldKit：返回手册 + hash 路由 ---------- */
  if (document.getElementById('tabbar') && document.querySelector('.topbar')) {
    var top = document.querySelector('.topbar');
    if (!document.getElementById('fkBackGuide')) {
      var back = document.createElement('a');
      back.id = 'fkBackGuide';
      back.href = 'survival-guide.html';
      back.className = 'fk-back-guide';
      back.innerHTML = '<span>←</span><span class="fk-back-text">手册</span>';
      back.title = '返回生存手册';
      var themeBtn = document.getElementById('btnTheme');
      if (themeBtn && themeBtn.parentNode === top) top.insertBefore(back, themeBtn);
      else top.appendChild(back);
      // 用 history.back() 而不是新开一条 history：这样回到手册后，
      // 再按一次返回键就该退出，而不是又跳回 FieldKit。
      back.addEventListener('click', function (ev) {
        if (window.history && history.length > 1) {
          ev.preventDefault();
          history.back();
        }
      });
    }

    // 工具页顶部的「离线识物」入口
    var toolsPage = document.getElementById('page-tools');
    if (toolsPage && !document.getElementById('fkAiEntry')) {
      var aiCard = document.createElement('div');
      aiCard.id = 'fkAiEntry';
      aiCard.className = 'card';
      aiCard.innerHTML =
        '<div class="card-head fk-ai-card-head"><img src="ai-icon.svg" alt="" class="fk-ai-icon"><span>离线识物（试用）</span><span class="chip">植物 4066 类</span></div>' +
        '<p class="hint">拍照或从相册选图，在本机用 ONNX 模型识别植物；模型和图片都不出手机。</p>' +
        '<a class="btn" href="ai.html" style="margin-top:12px;display:flex;text-decoration:none">打开离线识物</a>';
      toolsPage.insertBefore(aiCard, toolsPage.firstChild);
    }

    var fkTabStack = [];
    var currentFkTab = '';
    var suppressFkTabPush = false;
    try {
      if (history.state && Array.isArray(history.state.fkTabStack)) {
        fkTabStack = history.state.fkTabStack.slice();
      }
    } catch (e) {}

    // 让 FieldKit 的标签切换写入 hash + 当前标签栈，刷新/返回后仍停在同一页
    document.querySelectorAll('.tab[data-target]').forEach(function (t) {
      t.addEventListener('click', function () {
        var target = t.getAttribute('data-target');
        if (!suppressFkTabPush) {
          var cur = document.querySelector('.tab.on');
          var prev = currentFkTab || (cur ? cur.getAttribute('data-target') : '');
          if (prev && prev !== target) fkTabStack.push(prev);
        }
        currentFkTab = target;
        try { history.replaceState({ fkTabStack: fkTabStack.slice() }, '', '#' + target); } catch (e) {}
      });
    });

    function routeHash() {
      var h = (location.hash || '').replace(/^#/, '');
      var btn = h ? document.querySelector('.tab[data-target="' + h + '"]') : null;
      suppressFkTabPush = true;
      try {
        if (btn) btn.click();
        else {
          var on = document.querySelector('.tab.on');
          if (on) on.click();
        }
      } finally {
        suppressFkTabPush = false;
      }
      var cur = document.querySelector('.tab.on');
      currentFkTab = cur ? cur.getAttribute('data-target') : '';
    }
    routeHash();
    window.addEventListener('hashchange', routeHash);

    window.__fkBack = function () {
      // 求救/照明全屏层打开时，先关掉它
      var fl = document.getElementById('flashLayer');
      if (fl && fl.classList.contains('on')) {
        var exit = document.getElementById('flashExit');
        if (exit) exit.click();
        return 'handled';
      }
      // 其余标签页按访问顺序往回退；栈空后交给原生返回上一页（手册）
      if (fkTabStack.length) {
        var prev = fkTabStack.pop();
        suppressFkTabPush = true;
        try {
          var btn = document.querySelector('.tab[data-target="' + prev + '"]');
          if (btn) btn.click();
        } finally {
          suppressFkTabPush = false;
        }
        return 'handled';
      }
      return 'page';
    };
  }
})();
