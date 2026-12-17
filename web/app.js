/* 荒野手册 FieldKit — 应用逻辑
   无外部依赖，可离线运行。 */

(function () {
  'use strict';

  /* ================= 基础工具 ================= */
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const R_EARTH = 6371008.8;
  const APP = (typeof window.AndroidBridge !== 'undefined') ? window.AndroidBridge : null;
  const IN_APP = !!APP;

  /** 调原生桥。任何异常都吞掉，保证网页版照常运行 */
  function call(fn) {
    if (!APP) return null;
    try {
      const f = APP[fn];
      if (typeof f !== 'function') return null;
      return f.apply(APP, Array.prototype.slice.call(arguments, 1));
    } catch (e) {
      return null;
    }
  }

  const wrap360 = (d) => ((d % 360) + 360) % 360;
  const wrap180 = (d) => { let x = wrap360(d); return x > 180 ? x - 360 : x; };

  function haversine(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * D2R, p2 = lat2 * D2R;
    const dp = (lat2 - lat1) * D2R, dl = (lon2 - lon1) * D2R;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function bearing(lat1, lon1, lat2, lon2) {
    const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return wrap360(Math.atan2(y, x) * R2D);
  }

  const DIRS = ['北', '东北偏北', '东北', '东北偏东', '东', '东南偏东', '东南', '东南偏南',
                '南', '西南偏南', '西南', '西南偏西', '西', '西北偏西', '西北', '西北偏北'];
  const dirName = (deg) => DIRS[Math.round(wrap360(deg) / 22.5) % 16];

  /* 国内地图（高德、腾讯、百度）用的是 GCJ-02 火星坐标，手机 GPS 给的是 WGS-84。
     把 WGS-84 直接丢给高德，标记会偏 300–800 米，在山区等于指错一条沟。 */
  function outOfChina(lat, lon) {
    return !(lon > 73.66 && lon < 135.05 && lat > 3.86 && lat < 53.55);
  }
  function tLat(x, y) {
    let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
    return r;
  }
  function tLon(x, y) {
    let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
    return r;
  }
  function wgs2gcj(lat, lon) {
    if (outOfChina(lat, lon)) return [lat, lon];
    const a = 6378245.0, ee = 0.00669342162296594323;
    let dLat = tLat(lon - 105, lat - 35);
    let dLon = tLon(lon - 105, lat - 35);
    const radLat = lat / 180 * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - ee * magic * magic;
    const sq = Math.sqrt(magic);
    dLat = (dLat * 180) / ((a * (1 - ee)) / (magic * sq) * Math.PI);
    dLon = (dLon * 180) / (a / sq * Math.cos(radLat) * Math.PI);
    return [lat + dLat, lon + dLon];
  }

  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtClock = (d) => pad2(d.getHours()) + ':' + pad2(d.getMinutes());

  function fmtCoord(lat, lon) {
    const f = (v, pos, neg) => {
      const a = Math.abs(v);
      const deg = Math.floor(a);
      const min = (a - deg) * 60;
      return deg + '°' + min.toFixed(2).padStart(5, '0') + '′' + (v >= 0 ? pos : neg);
    };
    return f(lat, 'N', 'S') + '  ' + f(lon, 'E', 'W');
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), 2200);
  }

  /* ================= 本地存储 ================= */
  const KEY = 'fieldkit.v1';
  const store = {
    d: {},
    load() {
      try { this.d = JSON.parse(localStorage.getItem(KEY)) || {}; }
      catch (e) { this.d = {}; }
    },
    save() {
      try { localStorage.setItem(KEY, JSON.stringify(this.d)); } catch (e) {}
    },
    get(k, def) { return this.d[k] === undefined ? def : this.d[k]; },
    set(k, v) { this.d[k] = v; this.save(); }
  };
  store.load();

  /* ================= 应用状态 ================= */
  const S = {
    lat: null, lon: null, alt: null, acc: null, spd: null,
    lastFix: 0, geoState: 'idle',          // idle | watching | ok | error
    heading: null, headingCont: null, headingState: 'idle',
    start: store.get('start', null),
    track: store.get('track', []),
    trackDist: store.get('trackDist', 0),
    maxAlt: store.get('maxAlt', null),
    // 原生能力状态
    tracking: false,        // 后台服务正在记轨迹
    serviceOn: false,       // 后台服务在跑（含只显示坐标模式）
    profileLabel: null,     // 原生采样档位，如「省电 · 静止」
    session: 0,             // 原生轨迹的会话号，变了就说明被清空过
    ledOn: false,           // 相机闪光灯
    screenOn: store.get('screenOn', false),
    lock: store.get('lock', null),
    pressure: { first: null, last: null },
    sun: null,
    leadMode: null,                         // null | 'torch' | 'strobe' | 'sos'
    audio: null,
    sosTimer: null,
    strobeTimer: null
  };

  /* ================= 主题 ================= */
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    $('meta[name="theme-color"]').setAttribute('content', t === 'light' ? '#f4f3ec' : '#0a0e0c');
    store.set('theme', t);
  }
  applyTheme(store.get('theme', 'dark'));
  $('#btnTheme').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    applyTheme(next);
    drawMap();
  });

  /* ================= 标签切换 ================= */
  function goto(name) {
    $$('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + name));
    $$('.tab').forEach(t => t.classList.toggle('on', t.dataset.target === name));
    $('#main').scrollTop = 0;
    if (name === 'compass') requestCompassPermission();
    if (name === 'back') { updateBackUI(); drawMap(); }
  }
  $$('.tab').forEach(t => t.addEventListener('click', () => goto(t.dataset.target)));

  /* ================= 时钟 ================= */
  function tickClock() {
    const now = new Date();
    $('#clock').textContent = fmtClock(now);
    const wd = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
    $('#dateLine').textContent = `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日 · ${wd}`;
    updateSunProgress(now);
    setTimeout(tickClock, 1000 - (Date.now() % 1000));
  }

  /* ================= 日出日落（Sunrise equation） ================= */
  function toJulian(date) { return date.valueOf() / 86400000 + 2440587.5; }
  function fromJulian(j) { return new Date((j - 2440587.5) * 86400000); }

  function sunTimes(date, lat, lon) {
    const n = Math.round(toJulian(date) - 2451545.0 + 0.0008);
    const Jstar = n - lon / 360;
    const M = wrap360(357.5291 + 0.98560028 * Jstar);
    const C = 1.9148 * Math.sin(M * D2R) + 0.02 * Math.sin(2 * M * D2R) + 0.0003 * Math.sin(3 * M * D2R);
    const lambda = wrap360(M + C + 180 + 102.9372);
    const Jtransit = 2451545.0 + Jstar + 0.0053 * Math.sin(M * D2R) - 0.0069 * Math.sin(2 * lambda * D2R);
    const sinDec = Math.sin(lambda * D2R) * Math.sin(23.4397 * D2R);
    const cosDec = Math.cos(Math.asin(sinDec));
    const denom = Math.cos(lat * D2R) * cosDec;
    if (Math.abs(denom) < 1e-9) return null;
    const cosH = (Math.sin(-0.833 * D2R) - Math.sin(lat * D2R) * sinDec) / denom;
    if (cosH > 1) return { polar: 'night' };
    if (cosH < -1) return { polar: 'day' };
    const H = Math.acos(cosH) * R2D;
    return {
      rise: fromJulian(Jtransit - H / 360),
      set: fromJulian(Jtransit + H / 360),
      noon: fromJulian(Jtransit)
    };
  }

  function refreshSun() {
    if (S.lat === null || S.lon === null) return;
    S.sun = sunTimes(new Date(), S.lat, S.lon);
    const chip = $('#sunChip');
    if (!S.sun) { chip.textContent = '不可用'; return; }
    if (S.sun.polar === 'night') {
      $('#sunriseVal').textContent = '极夜';
      $('#sunsetVal').textContent = '极夜';
      chip.textContent = '极夜'; chip.className = 'chip bad';
      $('#dayLeft').textContent = '当前位于极夜区域，全天无日照。';
      $('#dayFill').style.width = '0%';
      return;
    }
    if (S.sun.polar === 'day') {
      $('#sunriseVal').textContent = '极昼';
      $('#sunsetVal').textContent = '极昼';
      chip.textContent = '极昼'; chip.className = 'chip ok';
      $('#dayLeft').textContent = '当前位于极昼区域，全天有日照。';
      $('#dayFill').style.width = '100%';
      return;
    }
    $('#sunriseVal').textContent = fmtClock(S.sun.rise);
    $('#sunsetVal').textContent = fmtClock(S.sun.set);
    chip.textContent = S.geoState === 'ok' ? '已按当前位置' : '按上次位置';
    chip.className = 'chip ok';
    updateSunProgress(new Date());
  }

  function updateSunProgress(now) {
    if (!S.sun || S.sun.polar) return;
    const rise = S.sun.rise.getTime(), set = S.sun.set.getTime(), t = now.getTime();
    const total = set - rise;
    let pct = 0;
    if (t <= rise) pct = 0;
    else if (t >= set) pct = 100;
    else pct = ((t - rise) / total) * 100;
    $('#dayFill').style.width = pct.toFixed(1) + '%';

    const leftMs = set - t;
    const phaseEl = $('#dayPhase');
    const leftEl = $('#dayLeft');
    if (leftMs > 0) {
      $('#dayFill').style.opacity = '1';
      const h = Math.floor(leftMs / 3600000);
      const m = Math.round((leftMs % 3600000) / 60000);
      leftEl.innerHTML = `距日落还有 <b>${h} 小时 ${m} 分</b>`;
      if (leftMs < 3600000) {
        phaseEl.textContent = '天快黑了 · 该找营地了';
        phaseEl.style.color = 'var(--warn)';
      } else {
        phaseEl.textContent = '白昼 · 还有充足日照';
        phaseEl.style.color = '';
      }
    } else {
      $('#dayFill').style.opacity = '.3';
      const nextRise = S.sun.rise.getTime() + 86400000;
      const toRise = nextRise - t;
      const h = Math.floor(toRise / 3600000), m = Math.round((toRise % 3600000) / 60000);
      leftEl.textContent = `已日落 · 距明天日出约 ${h} 小时 ${m} 分`;
      phaseEl.textContent = '夜间 · 注意保暖与照明';
      phaseEl.style.color = 'var(--muted)';
    }
  }

  /* ================= 定位 ================= */
  const geoErrText = {
    1: '定位权限被拒绝。请在浏览器设置里允许本页面访问位置。',
    2: '暂时拿不到位置信号。到开阔处、避开高楼与峡谷再试。',
    3: '定位超时。可能是室内或信号弱，到户外再试。'
  };

  function setGeoDot(state) {
    const d = $('#gpsDot');
    d.className = 'dot ' + (state === 'ok' ? 'on' : state === 'error' ? 'off' : '');
  }

  /** 把当前位置画到界面上（网页定位和原生服务共用这一处） */
  function renderPosition() {
    if (S.lat === null) return;
    $('#coords').textContent = fmtCoord(S.lat, S.lon);
    $('#altVal').textContent = (S.alt === null || S.alt === undefined) ? '—' : Math.round(S.alt);
    $('#accVal').textContent = S.acc ? Math.round(S.acc) : '—';
    $('#spdVal').textContent = (S.spd === null || S.spd === undefined) ? '—' : (S.spd * 3.6).toFixed(1);

    const chip = $('#locChip');
    if (S.geoState === 'error') {
      chip.textContent = '定位失败'; chip.className = 'chip bad';
    } else {
      chip.textContent = S.acc && S.acc > 50 ? '信号较弱' : '已定位';
      chip.className = 'chip ' + (S.acc && S.acc > 50 ? 'bad' : 'ok');
    }
    setGeoDot(S.geoState === 'error' ? 'error' : 'ok');

    store.set('lastPos', { lat: S.lat, lon: S.lon, t: Date.now() });
    if (S.alt !== null && S.alt !== undefined) {
      if (S.maxAlt === null || S.alt > S.maxAlt) S.maxAlt = S.alt;
    }
    updateBackUI();
    updateCompassTarget();
    scheduleMap();
  }

  function onPosition(pos) {
    const c = pos.coords;
    S.lat = c.latitude; S.lon = c.longitude;
    S.alt = c.altitude; S.acc = c.accuracy; S.spd = c.speed;
    S.lastFix = Date.now();
    if (S.geoState !== 'ok') {
      S.geoState = 'ok';
      refreshSun();
    }

    const locBtn = $('#btnLocate');
    if (locBtn.textContent !== '实时更新中') {
      locBtn.textContent = '实时更新中';
      locBtn.disabled = true;
      locBtn.style.opacity = '.55';
    }

    renderPosition();
    // 装了 App 时轨迹由原生服务负责，网页这边只负责显示
    if (!IN_APP) addTrackPoint();
  }

  function onGeoError(err) {
    S.geoState = 'error';
    setGeoDot('error');
    const chip = $('#locChip');
    chip.textContent = '定位失败';
    chip.className = 'chip bad';

    const locBtn = $('#btnLocate');
    locBtn.textContent = '重试定位';
    locBtn.disabled = false;
    locBtn.style.opacity = '1';

    let msg = geoErrText[err.code] || '定位失败，请检查权限设置。';
    if (location.protocol === 'file:') {
      msg = '直接双击打开的网页不能用定位。请用附带的「启动本地服务」脚本，或访问部署后的网址。';
    }
    toast(msg);
  }

  function startGeo() {
    if (!navigator.geolocation) {
      toast('此浏览器不支持定位。');
      return;
    }
    if (location.protocol === 'file:') {
      toast('双击打开时不能用定位，请用启动脚本或在线地址。');
    }
    if (S.geoState === 'watching' || S.geoState === 'ok') return;
    S.geoState = 'watching';
    setGeoDot('');
    $('#locChip').textContent = '定位中…';
    $('#locChip').className = 'chip';
    $('#btnLocate').textContent = '正在搜索卫星…';
    $('#btnLocate').disabled = true;
    $('#btnLocate').style.opacity = '.7';
    navigator.geolocation.watchPosition(onPosition, onGeoError, {
      enableHighAccuracy: true, maximumAge: 2000, timeout: 20000
    });
  }
  $('#btnLocate').addEventListener('click', startGeo);

  /* ================= 轨迹 ================= */
  /* 装了 App 时，轨迹的唯一真相在原生服务里（见 TrackService.java）：
     屏幕一锁 WebView 就停，只有前台服务还在拿 GPS。网页这边按时把新点拉回来显示。 */

  function addTrackPoint() {
    if (S.lat === null) return;
    const last = S.track[S.track.length - 1];
    const now = Date.now();
    if (last) {
      const d = haversine(last.lat, last.lon, S.lat, S.lon);
      if (d < 15 && now - last.t < 45000) return;
      S.trackDist += d;
    }
    S.track.push({ lat: S.lat, lon: S.lon, alt: S.alt, t: now });
    if (S.track.length > 2000) S.track.shift();
    store.set('track', S.track);
    store.set('trackDist', S.trackDist);
    store.set('maxAlt', S.maxAlt);
    updateTrackStats();
  }

  /** 从原生服务同步状态与新增轨迹点 */
  function pullNative() {
    if (!IN_APP) return;
    let st = null;
    try { st = JSON.parse(call('trackState') || 'null'); } catch (e) { st = null; }
    if (!st) return;

    S.tracking = !!st.tracking;
    S.serviceOn = !!st.service;
    S.profileLabel = st.profileLabel || null;

    // 会话号变了说明原生那边清空或重开过，本地要跟着重置
    if (st.session && st.session !== S.session) {
      S.session = st.session;
      S.track = [];
      S.trackDist = 0;
      S.maxAlt = null;
    }

    if (typeof st.count === 'number' && st.count > S.track.length) {
      let arr = [];
      try { arr = JSON.parse(call('trackSince', S.track.length) || '[]') || []; } catch (e) { arr = []; }
      for (let i = 0; i < arr.length; i++) {
        const p = arr[i];
        if (!p || typeof p[0] !== 'number') continue;
        S.track.push({ lat: p[0], lon: p[1], alt: (p[2] === null ? null : p[2]), t: p[3] });
      }
      if (S.track.length > 4000) S.track = S.track.slice(-4000);
    }

    if (typeof st.dist === 'number') S.trackDist = st.dist;
    if (st.maxAlt !== null && st.maxAlt !== undefined) {
      if (S.maxAlt === null || st.maxAlt > S.maxAlt) S.maxAlt = st.maxAlt;
    }

    // 原生服务拿到的最新定位比网页的更新，就用它（锁屏期间的坐标来源）
    if (st.lat !== null && st.lon !== null && (st.t || 0) > (S.lastFix || 0)) {
      S.lat = st.lat; S.lon = st.lon;
      if (st.alt !== null) S.alt = st.alt;
      if (st.acc !== null) S.acc = st.acc;
      S.lastFix = st.t || Date.now();
      if (S.geoState !== 'error') S.geoState = 'ok';
      if (!S.sun) refreshSun();
      renderPosition();
    }

    updateTrackStats();
  }

  function updateTrackStats() {
    $('#trackDist').textContent = (S.trackDist / 1000).toFixed(2);
    $('#trackAlt').textContent = S.maxAlt === null ? '—' : Math.round(S.maxAlt);
    $('#trackPts').textContent = S.track.length;

    const chip = $('#trackChip');
    if (S.tracking) {
      chip.textContent = '后台记录中'; chip.className = 'chip ok';
    } else if (S.track.length > 1) {
      chip.textContent = '已停止'; chip.className = 'chip';
    } else {
      chip.textContent = '未记录'; chip.className = 'chip';
    }

    // 原生采样档位：让用户看得见当前是不是在省电
    const pc = $('#profileChip');
    if (pc) {
      if (IN_APP && S.serviceOn && S.profileLabel) {
        pc.textContent = S.profileLabel;
        pc.style.display = '';
        pc.className = 'chip' + (S.profileLabel.indexOf('省电') === 0 ? ' ok' : '');
      } else {
        pc.style.display = 'none';
      }
    }

    const btn = $('#btnTrack');
    if (btn) {
      if (!IN_APP) {
        btn.textContent = '后台记录（需装成 App）';
        btn.className = 'btn ghost';
      } else {
        btn.textContent = S.tracking ? '停止后台记录' : '开始后台记录（锁屏也记）';
        btn.className = 'btn' + (S.tracking ? ' ghost' : '');
      }
      btn.disabled = !IN_APP;
      btn.style.opacity = IN_APP ? '1' : '.55';
    }
    const note = $('#trackNote');
    if (note) {
      note.innerHTML = IN_APP
        ? (S.tracking ? '锁屏也在记 · 下拉通知栏或点亮屏幕都能看到坐标' : '不点开始，锁屏后网页会停，轨迹就是断的')
        : '网页版做不到锁屏记录：装成 App 后由前台服务接管，关屏也继续。';
    }
    drawMap();
  }

  function setStart() {
    if (S.lat === null) { toast('还没定位，先点「开始定位」。'); return; }
    S.start = { lat: S.lat, lon: S.lon, alt: S.alt, t: Date.now() };
    store.set('start', S.start);
    S.track = [{ lat: S.lat, lon: S.lon, alt: S.alt, t: Date.now() }];
    S.trackDist = 0;
    store.set('track', S.track); store.set('trackDist', 0);
    if (IN_APP) { call('clearTrack'); S.session = 0; }
    updateTrackStats();
    updateBackUI();
    toast('已把此处设为起点，轨迹从这一刻重新计');
  }

  function clearTrack() {
    S.track = []; S.trackDist = 0;
    store.set('track', []); store.set('trackDist', 0);
    if (IN_APP) { call('clearTrack'); S.session = 0; }
    updateTrackStats();
    updateBackUI();
    toast('轨迹已清空（起点保留）');
  }

  $('#btnSetStart').addEventListener('click', setStart);
  $('#btnQuickStart').addEventListener('click', () => { goto('back'); setStart(); });
  $('#btnClearTrack').addEventListener('click', clearTrack);

  function toggleTracking() {
    if (!IN_APP) { toast('后台记录要装成 App 才有，网页版做不到。'); return; }
    if (S.tracking) {
      // 关掉轨迹后，如果用户还要「锁屏看坐标」，就切到只显示坐标的模式
      if (store.get('lockCoords', false)) {
        call('beginTrack', false);
        S.tracking = false;
      } else {
        call('endTrack');
        S.tracking = false;
        S.serviceOn = false;
      }
      toast('已停止后台记录');
    } else {
      const r = call('beginTrack', true);
      if (r === 'ok') {
        S.tracking = true;
        S.serviceOn = true;
        toast('开始记录，锁屏也不会断');
      } else {
        toast('启动后台服务失败：' + r);
      }
    }
    syncSwitchUI();
    setTimeout(pullNative, 400);
  }
  $('#btnTrack').addEventListener('click', toggleTracking);

  function updateBackUI() {
    const chip = $('#backChip');
    if (!S.start) {
      $('#backDist').textContent = '—';
      $('#backHint').textContent = '在出发地按下「设此处为起点」，迷路时这里会告诉你往回走的方向。';
      chip.textContent = '未设起点'; chip.className = 'chip';
      return;
    }
    const t = new Date(S.start.t);
    chip.textContent = `起点 ${pad2(t.getMonth() + 1)}/${pad2(t.getDate())} ${fmtClock(t)}`;
    chip.className = 'chip ok';

    if (S.lat === null) {
      $('#backHint').textContent = '已有起点，但当前没有定位。点「开始定位」后即可计算返程方向。';
      return;
    }
    const d = haversine(S.lat, S.lon, S.start.lat, S.start.lon);
    const b = bearing(S.lat, S.lon, S.start.lat, S.start.lon);
    $('#backDist').textContent = d < 1000 ? Math.round(d) : (d / 1000).toFixed(2);
    $('.big-dist small').textContent = d < 1000 ? '米回到起点' : '公里回到起点';

    let hint = `起点位于你的 <b>${dirName(b)}</b> 方向（方位 ${Math.round(b)}°）`;
    if (d < 12) hint = '<b>你就在起点附近</b>（12 米以内）';
    $('#backHint').innerHTML = hint;
    updateCompassTarget();
  }

  function exportGPX() {
    if (!S.track.length) { toast('还没有轨迹可以导出'); return; }
    const pts = S.track.map(p => {
      const time = new Date(p.t).toISOString();
      const ele = (p.alt === null || p.alt === undefined) ? '' : `<ele>${p.alt.toFixed(1)}</ele>`;
      return `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${ele}<time>${time}</time></trkpt>`;
    }).join('\n');
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="FieldKit" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>FieldKit 轨迹</name><trkseg>
${pts}
</trkseg></trk></gpx>`;

    const d = new Date();
    const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
    const name = `fieldkit-${stamp}.gpx`;

    // WebView 里 a[download] + blob 不会真的下载（没有 DownloadListener 就静默失败），
    // 所以装成 App 后交给原生写进公共「下载」目录
    if (IN_APP) {
      const msg = call('exportGpx', gpx, name);
      toast(msg || '导出失败');
      return;
    }

    const blob = new Blob([gpx], { type: 'application/gpx+xml' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    toast('已导出 ' + S.track.length + ' 个轨迹点');
  }
  $('#btnExport').addEventListener('click', exportGPX);

  /* ================= 地图画布（本机绘制，不联网、不读任何地图文件）
     画布上的一切——网格、轨迹、起点、当前位置、精度圈、比例尺——都由 GPS 的
     WGS-84 经纬度直接投影得来。

     精度这条线出过三个真实的坑，这版一次性收掉：

       1. 网格用「每度固定米数」（等距圆柱）算，点位用 Mercator 算。两套数学
          在中心纬度差 0.7%，越往南北差得越多——画面上表现就是网格和点位
          对不上，看着像"位置偏了"。现在网格也在 Mercator 像素域里排。

       2. fitMap 用 (minLat+maxLat)/2 求中心。Mercator 的纵坐标不是纬度的
          线性函数，算术平均得到的中心是错的，轨迹会偏出画面中心。现在在
          世界像素域里取中点再反算经纬度。

       3. 精度圈拿屏幕中心的「米/像素」当半径。点位在视野边缘时，那里的
          实际尺度不同，圈会偏大或偏小。现在用点位自己所在纬度做 Mercator
          差分来算半径。

     另外画布尺寸改用 canvas 自身的 getBoundingClientRect（可能是小数），
     不再用父元素的整数 clientWidth——混用会让指针命中和画出来的点差半像素。 */

  const Z_MIN = 3, Z_MAX = 19;
  const TILE_PX = 256;                          // Mercator 世界的一"格"，不是瓦片文件
  const EQ_CIRC = 40075016.686;                 // 赤道周长，米
  const LAT_MAX = 85.05112878;                  // Mercator 的极点
  /** 当地每度纬度是多少米。地球是椭球，这个值从 110574 到 111694 都在变，
      拿一个常数去量精度圈，在 40° 附近就能差出 0.3%。 */
  function metersPerDegLat(lat) {
    const r = lat * D2R;
    return 111132.92 - 559.82 * Math.cos(2 * r) + 1.175 * Math.cos(4 * r)
      - 0.0023 * Math.cos(6 * r);
  }

  const MAP = {
    z: 16, follow: true, cLat: null, cLon: null,
    drag: null, ptrs: new Map(), pinch: 0
  };

  const clampLat = (v) => Math.max(-LAT_MAX, Math.min(LAT_MAX, v));

  /* ---------------- 唯一的投影实现 ---------------- */

  const worldPx = (z) => TILE_PX * Math.pow(2, z);

  function mercX(lon, z) { return (lon + 180) / 360 * worldPx(z); }

  function mercY(lat, z) {
    const s = Math.sin(clampLat(lat) * D2R);
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * worldPx(z);
  }

  function invMercX(px, z) { return px / worldPx(z) * 360 - 180; }

  function invMercY(py, z) {
    const n = Math.PI - 2 * Math.PI * py / worldPx(z);
    // Math.sinh 在部分旧 WebView 上没有，手写一个
    const e = Math.exp(n);
    return Math.atan((e - 1 / e) / 2) / D2R;
  }

  /** 画面中心纬度处，一个屏幕像素代表多少米 */
  const metersPerPx = (lat, z) => EQ_CIRC * Math.cos(clampLat(lat) * D2R) / worldPx(z);

  /**
   * 精度圈半径（屏幕像素）。
   *
   * 用点位自己的纬度做一次 Mercator 差分，而不是拿屏幕中心的 mpp 去乘。
   * 地图上下边缘和中心的尺度能差好几个百分点，精度圈本来就是在表达
   * "这一带的定位误差范围"，用错纬度等于把误差画错了。
   */
  function accuracyPx(lat, meters, z) {
    if (!(meters > 0)) return 0;
    // 中心差分：前后各取一半，抵消掉 Mercator 二阶项的误差
    const d = meters / (2 * metersPerDegLat(lat));
    const hi = clampLat(lat + d), lo = clampLat(lat - d);
    // d 已经是「半程」，hi 到 lo 正好是完整的 meters 米，不用再除 2
    return Math.abs(mercY(hi, z) - mercY(lo, z));
  }

  /** 取一个"整数米"的刻度，让比例尺不会出现 137 m 这种读不动的数 */
  function niceStep(v) {
    if (!isFinite(v) || v <= 0) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }

  /* ---------------- 画布尺寸 ---------------- */

  let mapCv = null, mapCtx = null, mapTimer = null;

  /**
   * 用 canvas 自己的矩形，不用父元素的 clientWidth。
   *
   * clientWidth 是取整后的整数，而 CSS 布局在缩放比例非 100%、或者屏幕是
   * 高 DPI 时经常给出 342.5px 这样的宽度。绘制用整数、指针事件用小数，
   * 拖动和点选就会差半像素；缩放比例越高，这个偏差越明显。
   */
  function mapSize() {
    if (!mapCv) return { w: 0, h: 0, left: 0, top: 0 };
    const r = mapCv.getBoundingClientRect();
    return { w: r.width, h: r.height, left: r.left, top: r.top };
  }

  function scheduleMap() {
    if (mapTimer) return;
    mapTimer = setTimeout(() => { mapTimer = null; drawMap(); }, 120);
  }

  function mapColors() {
    const light = document.documentElement.getAttribute('data-theme') === 'light';
    return light
      ? { bg: '#eceade', grid: '#d9d5c6', track: '#0d6e5f', start: '#0d6e5f',
          now: '#bd3219', text: '#42524a', sub: '#7d8b83',
          ring: 'rgba(189,50,25,.13)', plate: 'rgba(255,255,255,.88)' }
      : { bg: '#070b09', grid: '#1b2620', track: '#4fd1a5', start: '#4fd1a5',
          now: '#ff6b57', text: '#93a69b', sub: '#5f7169',
          ring: 'rgba(255,107,87,.13)', plate: 'rgba(6,12,9,.66)' };
  }

  /* ---------------- 网格 ---------------- */

  /**
   * 网格线排在 Mercator 世界像素的整数倍上。
   *
   * 这样有两个好处： pan 的时候线跟着地面走（而不是永远钉在屏幕中心），
   * 并且相邻线的屏幕间距恰好等于比例尺的长度 step/mpp——两者用同一个 step
   * 和同一套投影算出来，不可能再出现"网格说 100 米、比例尺说 99 米"的偏差。
   */
  function drawGrid(ctx, w, h, T) {
    const mpp = metersPerPx(MAP.cLat, MAP.z);
    const step = niceStep(mpp * 72);
    const gap = step / mpp;
    if (!isFinite(gap) || gap < 6) return { step, gap };

    const cx = mercX(MAP.cLon, MAP.z);
    const cy = mercY(MAP.cLat, MAP.z);
    const fx = ((cx % gap) + gap) % gap;
    const fy = ((cy % gap) + gap) % gap;

    ctx.strokeStyle = T.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    // 注意 let 的作用域：两个 for 要共用变量，必须在循环外声明
    let x = w / 2 - fx;
    while (x > 0) x -= gap;              // 退到画面左边再开始画
    for (; x <= w; x += gap) {
      const px = Math.round(x) + .5;
      ctx.moveTo(px, 0); ctx.lineTo(px, h);
    }
    let y = h / 2 - fy;
    while (y > 0) y -= gap;
    for (; y <= h; y += gap) {
      const py = Math.round(y) + .5;
      ctx.moveTo(0, py); ctx.lineTo(w, py);
    }
    ctx.stroke();
    return { step, gap };
  }

  /* ---------------- 绘制 ---------------- */

  function drawMap() {
    if (!mapCv) {
      mapCv = $('#mapCanvas');
      if (!mapCv) return;
      mapCtx = mapCv.getContext('2d');
      bindMapEvents();
    }
    const sz = mapSize();
    const w = sz.w, h = sz.h;
    if (w < 1 || h < 1) return;

    // 画布后备像素按 DPR 放大，但绘图坐标始终是 CSS 像素——这样指北、
    // 比例尺的线宽在不同屏幕上看起来一样粗，指针坐标也不用换算。
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
    if (mapCv.width !== bw || mapCv.height !== bh) {
      mapCv.width = bw;
      mapCv.height = bh;
    }
    const ctx = mapCtx;
    ctx.setTransform(bw / w, 0, 0, bh / h, 0, 0);
    const T = mapColors();

    if (MAP.follow) {
      if (S.lat !== null) { MAP.cLat = S.lat; MAP.cLon = S.lon; }
      else if (S.start) { MAP.cLat = S.start.lat; MAP.cLon = S.start.lon; }
    }
    ctx.fillStyle = T.bg;
    ctx.fillRect(0, 0, w, h);

    if (MAP.cLat === null) {
      ctx.fillStyle = T.sub;
      ctx.font = '12.5px system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('还没有坐标', w / 2, h / 2 - 8);
      ctx.fillText('点上面「开始定位」后这里会画出轨迹', w / 2, h / 2 + 14);
      return;
    }
    MAP.cLat = clampLat(MAP.cLat);

    const mpp = metersPerPx(MAP.cLat, MAP.z);
    const cx0 = mercX(MAP.cLon, MAP.z);
    const cy0 = mercY(MAP.cLat, MAP.z);
    // 所有点位都走这一个函数。它是整套绘制里唯一的 lat/lon → 屏幕变换。
    const P = (lat, lon) => [
      w / 2 + mercX(lon, MAP.z) - cx0,
      h / 2 + mercY(lat, MAP.z) - cy0
    ];

    const gr = drawGrid(ctx, w, h, T);

    /* ---- 轨迹 ---- */
    if (S.track.length > 1) {
      ctx.beginPath();
      for (let i = 0; i < S.track.length; i++) {
        const p = S.track[i];
        const xy = P(p.lat, p.lon);
        if (i === 0) ctx.moveTo(xy[0], xy[1]);
        else ctx.lineTo(xy[0], xy[1]);
      }
      ctx.strokeStyle = T.track;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    /* ---- 起点 ---- */
    if (S.start) {
      const s = P(S.start.lat, S.start.lon);
      ctx.strokeStyle = T.start;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(s[0], s[1], 9, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = T.start;
      ctx.beginPath(); ctx.arc(s[0], s[1], 4.5, 0, Math.PI * 2); ctx.fill();
      label(ctx, '起点', s[0], s[1] - 14, T);
    }

    /* ---- 当前位置 ---- */
    if (S.lat !== null) {
      const n = P(S.lat, S.lon);

      if (S.acc) {
        // 用点位自己的纬度换算半径，别用屏幕中心的 mpp
        const r = Math.min(accuracyPx(S.lat, S.acc, MAP.z), Math.max(w, h));
        ctx.fillStyle = T.ring;
        ctx.beginPath(); ctx.arc(n[0], n[1], r, 0, Math.PI * 2); ctx.fill();
      }

      if (S.heading !== null) {
        const a = (S.heading - 90) * D2R;
        ctx.fillStyle = T.ring;
        ctx.beginPath();
        ctx.moveTo(n[0], n[1]);
        ctx.arc(n[0], n[1], 30, a - 0.36, a + 0.36);
        ctx.closePath();
        ctx.fill();
      }

      ctx.fillStyle = T.now;
      ctx.beginPath(); ctx.arc(n[0], n[1], 5.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = T.bg;
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(n[0], n[1], 7, 0, Math.PI * 2); ctx.stroke();
    }

    /* ---- 比例尺：和网格共用同一个 step / gap，长度必然一致 ---- */
    const barLabel = gr.step >= 1000 ? (gr.step / 1000) + ' km' : gr.step + ' m';
    const plateX = 8, plateY = h - 36;
    ctx.font = '10px ui-monospace,Consolas,monospace';
    const plateW = Math.max(gr.gap, ctx.measureText(barLabel).width) + 16;
    ctx.fillStyle = T.plate;
    roundRect(ctx, plateX, plateY, plateW, 28, 8);
    ctx.fill();

    const barX = plateX + 8, barY = plateY + 19;
    ctx.strokeStyle = T.text;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(barX, barY); ctx.lineTo(barX + gr.gap, barY);
    ctx.moveTo(barX, barY - 4); ctx.lineTo(barX, barY + 4);
    ctx.moveTo(barX + gr.gap, barY - 4); ctx.lineTo(barX + gr.gap, barY + 4);
    ctx.stroke();
    ctx.fillStyle = T.text;
    ctx.textAlign = 'left';
    ctx.fillText(barLabel, barX, plateY + 12);

    /* ---- 指北 ---- */
    ctx.save();
    ctx.translate(16, 20);
    ctx.fillStyle = T.plate;
    ctx.beginPath(); ctx.arc(0, 4, 13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = T.text;
    ctx.fillStyle = T.text;
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(0, 8); ctx.lineTo(0, -5); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(4, -2); ctx.lineTo(-4, -2); ctx.closePath(); ctx.fill();
    ctx.font = '9.5px system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', 0, 19);
    ctx.restore();

    /* ---- 右下角：当前尺度 ---- */
    ctx.font = '10px ui-monospace,Consolas,monospace';
    ctx.textAlign = 'right';
    const tag = mpp.toFixed(mpp < 10 ? 1 : 0) + ' m/px · WGS-84';
    const tagW = ctx.measureText(tag).width + 14;
    ctx.fillStyle = T.plate;
    roundRect(ctx, w - 10 - tagW, h - 26, tagW, 18, 6);
    ctx.fill();
    ctx.fillStyle = T.text;
    ctx.fillText(tag, w - 12, h - 13);

    const fb = $('#mapFollow');
    if (fb) fb.classList.toggle('on', MAP.follow);
  }

  function label(ctx, text, x, y, T) {
    ctx.font = '10.5px system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = T.text;
    ctx.fillText(text, x, y);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ---------------- 交互 ---------------- */

  /**
   * 缩放。dz 是 log2 级别的增量，给了锚点就保持锚点下的地面不动。
   * 在 Mercator 像素域里做加减，锚点换算才是精确的。
   */
  function mapZoom(dz, ax, ay) {
    const after = Math.max(Z_MIN, Math.min(Z_MAX, MAP.z + dz));
    if (Math.abs(after - MAP.z) < 1e-9) return;

    if (MAP.cLat === null) { MAP.z = after; drawMap(); return; }

    const sz = mapSize();
    if (ax !== undefined && sz.w > 0) {
      const gLat = invMercY(mercY(MAP.cLat, MAP.z) + (ay - sz.h / 2), MAP.z);
      const gLon = invMercX(mercX(MAP.cLon, MAP.z) + (ax - sz.w / 2), MAP.z);
      MAP.z = after;
      MAP.cLat = clampLat(invMercY(mercY(gLat, MAP.z) - (ay - sz.h / 2), MAP.z));
      MAP.cLon = invMercX(mercX(gLon, MAP.z) - (ax - sz.w / 2), MAP.z);
      MAP.follow = false;
    } else {
      MAP.z = after;
      MAP.follow = false;
    }
    drawMap();
  }

  function bindMapEvents() {
    if (!mapCv || mapCv.dataset.bound) return;
    mapCv.dataset.bound = '1';

    const dist = () => {
      const a = Array.from(MAP.ptrs.values());
      return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
    };

    mapCv.addEventListener('pointerdown', e => {
      mapCv.setPointerCapture(e.pointerId);
      MAP.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (MAP.ptrs.size === 1) MAP.drag = { x: e.clientX, y: e.clientY };
      if (MAP.ptrs.size === 2) MAP.pinch = dist();
    });

    mapCv.addEventListener('pointermove', e => {
      const p = MAP.ptrs.get(e.pointerId);
      if (!p) return;

      if (MAP.ptrs.size >= 2) {
        p.x = e.clientX; p.y = e.clientY;
        const d = dist();
        if (MAP.pinch > 0 && d > 0) {
          MAP.z = Math.max(Z_MIN, Math.min(Z_MAX, MAP.z + Math.log2(d / MAP.pinch)));
          MAP.pinch = d;
          MAP.follow = false;
          scheduleMap();
        }
        return;
      }

      if (!MAP.drag) return;
      const dx = e.clientX - MAP.drag.x;
      const dy = e.clientY - MAP.drag.y;
      p.x = e.clientX; p.y = e.clientY;
      MAP.drag = { x: e.clientX, y: e.clientY };
      if (MAP.cLat === null) return;
      MAP.cLon = invMercX(mercX(MAP.cLon, MAP.z) - dx, MAP.z);
      MAP.cLat = clampLat(invMercY(mercY(MAP.cLat, MAP.z) - dy, MAP.z));
      MAP.follow = false;
      scheduleMap();
    });

    const up = e => {
      MAP.ptrs.delete(e.pointerId);
      if (MAP.ptrs.size < 2) MAP.pinch = 0;
      if (MAP.ptrs.size === 0) MAP.drag = null;
    };
    mapCv.addEventListener('pointerup', up);
    mapCv.addEventListener('pointercancel', up);
    mapCv.addEventListener('pointerleave', up);

    mapCv.addEventListener('wheel', e => {
      e.preventDefault();
      const r = mapCv.getBoundingClientRect();
      mapZoom(e.deltaY < 0 ? 0.45 : -0.45, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });

    // 布局变化（横竖屏、侧栏宽度变化）不一定触发 window.resize
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(() => scheduleMap()).observe(mapCv);
    }
  }

  /** 缩放到能把整段轨迹和起点都装进画面 */
  function fitMap() {
    if (!mapCv) return;
    const sz = mapSize();
    const w = sz.w, h = sz.h;
    if (w < 1 || h < 1) return;

    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    const eat = (lat, lon) => {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    };
    for (let i = 0; i < S.track.length; i++) eat(S.track[i].lat, S.track[i].lon);
    if (S.start) eat(S.start.lat, S.start.lon);
    if (S.lat !== null) eat(S.lat, S.lon);
    if (minLat > maxLat) return;

    /* 中心必须在 Mercator 像素域里取中点。
       用 (minLat+maxLat)/2 看着合理，但 Mercator 的纵坐标是 log(tan) 函数，
       算术平均的中心在高纬度会明显偏北，轨迹就不在画面正中了。 */
    const xl = mercX(minLon, 0), xr = mercX(maxLon, 0);
    const yt = mercY(maxLat, 0), yb = mercY(minLat, 0);   // y 向下增大
    MAP.cLon = invMercX((xl + xr) / 2, 0);
    MAP.cLat = clampLat(invMercY((yt + yb) / 2, 0));

    const spanX = (xr - xl) / TILE_PX;
    const spanY = (yb - yt) / TILE_PX;
    const zx = spanX > 1e-12 ? Math.log2(w * 0.8 / (TILE_PX * spanX)) : Z_MAX;
    const zy = spanY > 1e-12 ? Math.log2(h * 0.8 / (TILE_PX * spanY)) : Z_MAX;
    const fit = Math.min(zx, zy);
    MAP.z = Math.max(Z_MIN, Math.min(Z_MAX, isFinite(fit) ? fit : 16));
    MAP.follow = false;
    drawMap();
  }

  const mapIn = $('#mapIn'), mapOut = $('#mapOut'), mapFollow = $('#mapFollow'), mapFit = $('#mapFit');
  const ZOOM_STEP = Math.log2(1.6);
  if (mapIn) mapIn.addEventListener('click', () => mapZoom(ZOOM_STEP));
  if (mapOut) mapOut.addEventListener('click', () => mapZoom(-ZOOM_STEP));
  if (mapFit) mapFit.addEventListener('click', fitMap);
  if (mapFollow) mapFollow.addEventListener('click', () => {
    MAP.follow = true;
    drawMap();
  });

  /* 给测试留的探针：只暴露纯计算，不参与界面逻辑。 */
  window.__mapProbe = {
    mercX, mercY, invMercX, invMercY, metersPerPx, metersPerDegLat, accuracyPx, niceStep,
    size: mapSize,
    state: () => ({
      z: MAP.z, cLat: MAP.cLat, cLon: MAP.cLon, follow: MAP.follow,
      size: mapSize()
    }),
    setView: (lat, lon, z) => {
      MAP.cLat = lat; MAP.cLon = lon; MAP.z = z; MAP.follow = false; drawMap();
    },
    /** 当前视图下，一个 lat/lon 落在屏幕哪里 */
    project: (lat, lon) => {
      const sz = mapSize();
      return [
        sz.w / 2 + mercX(lon, MAP.z) - mercX(MAP.cLon, MAP.z),
        sz.h / 2 + mercY(lat, MAP.z) - mercY(MAP.cLat, MAP.z)
      ];
    },
    /** 网格间距与比例尺长度用的是同一个值，暴露出来供断言比对 */
    grid: () => {
      const mpp = metersPerPx(MAP.cLat, MAP.z);
      const step = niceStep(mpp * 72);
      return { step: step, gap: step / mpp, mpp: mpp };
    },
    fit: fitMap,
    zoom: mapZoom
  };

  /* ================= 气压 / 天气推测 ================= */
  function initPressure() {
    const Ctor = window.AmbientPressureSensor || window.PressureSensor;
    const body = $('#wxBody');
    const chip = $('#wxChip');
    if (!Ctor) {
      chip.textContent = '无传感器';
      body.innerHTML = '此设备或浏览器不提供气压读数。<br>仍可看天判断：<b>云层变低变厚、风向突变、闷热无风</b>，都是变天前兆。';
      return;
    }
    let sensor;
    try {
      sensor = new Ctor({ frequency: 1 });
    } catch (e) {
      chip.textContent = '无传感器';
      body.innerHTML = '气压传感器不可用。用云和风判断天气同样可靠。';
      return;
    }
    chip.textContent = '已连接';
    chip.className = 'chip ok';

    sensor.addEventListener('reading', () => {
      const hpa = sensor.pressure / 100;
      const now = Date.now();
      if (!S.pressure.first) S.pressure.first = { v: hpa, t: now };
      S.pressure.last = { v: hpa, t: now };

      const span = (now - S.pressure.first.t) / 3600000;
      const delta = hpa - S.pressure.first.v;
      let trendText = '记录中…', trendColor = 'var(--muted)';
      if (span >= 0.05) {
        if (delta <= -1.5) { trendText = '气压下降 · 天气转坏'; trendColor = 'var(--danger)'; }
        else if (delta >= 1.5) { trendText = '气压上升 · 天气转好'; trendColor = 'var(--accent)'; }
        else { trendText = '气压平稳 · 天气稳定'; trendColor = 'var(--accent)'; }
      }
      const arrow = delta > 0.3 ? '↑' : delta < -0.3 ? '↓' : '→';
      body.innerHTML = `<div class="mono" style="font-size:26px;font-weight:600">${hpa.toFixed(1)} <span style="font-size:12px;color:var(--muted)">hPa</span>
        <span style="float:right;color:${trendColor}">${arrow} ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}</span></div>
        <div style="margin-top:6px;color:${trendColor}">${trendText}</div>
        <div class="hint">3 小时内每下降 3 hPa，通常意味着 6–12 小时内有风雨。</div>`;
    });
    sensor.addEventListener('error', () => {
      chip.textContent = '读取失败';
      body.textContent = '气压传感器读取失败，改看云和风判断。';
    });
    sensor.start();
  }

  /* ================= 罗盘 ================= */
  function buildCompassDial() {
    const svg = $('#compassSvg');
    const NS = 'http://www.w3.org/2000/svg';
    let html = '<g transform="translate(100,100)">';
    for (let d = 0; d < 360; d += 5) {
      // 正十字方向有方位字标注，不再画长刻度，避免与文字挤在一起
      const major = d % 45 === 0 && d % 90 !== 0;
      const mid = d % 15 === 0;
      const len = major ? 11 : mid ? 7 : 3.5;
      const a = (d - 90) * D2R;
      const r1 = 92, r2 = 92 - len;
      const x1 = Math.cos(a) * r1, y1 = Math.sin(a) * r1;
      const x2 = Math.cos(a) * r2, y2 = Math.sin(a) * r2;
      const color = major ? 'var(--text)' : 'var(--line)';
      const w = major ? 1.6 : 1;
      html += `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`;
    }
    const labels = [['北', 0], ['东', 90], ['南', 180], ['西', 270]];
    labels.forEach(([txt, deg]) => {
      const a = (deg - 90) * D2R;
      const x = Math.cos(a) * 66, y = Math.sin(a) * 66;
      const isN = deg === 0;
      html += `<text x="${x.toFixed(2)}" y="${(y + 5).toFixed(2)}" text-anchor="middle" font-size="${isN ? 17 : 13}" font-weight="${isN ? 700 : 400}" fill="${isN ? 'var(--accent)' : 'var(--muted)'}">${txt}</text>`;
    });
    for (let d = 30; d < 360; d += 30) {
      if (d % 90 === 0) continue;
      const a = (d - 90) * D2R;
      const x = Math.cos(a) * 74, y = Math.sin(a) * 74;
      html += `<text x="${x.toFixed(2)}" y="${(y + 4).toFixed(2)}" text-anchor="middle" font-size="9" fill="var(--muted)">${d}</text>`;
    }
    html += '</g>';
    svg.innerHTML = html;
  }

  function requestCompassPermission() {
    const D = window.DeviceOrientationEvent;
    if (!D) {
      $('#headingDir').textContent = '设备不支持罗盘';
      return;
    }
    if (typeof D.requestPermission === 'function') {
      D.requestPermission().then(res => {
        if (res === 'granted') bindOrientation();
        else $('#headingDir').textContent = '传感器权限被拒绝';
      }).catch(() => { $('#headingDir').textContent = '传感器权限被拒绝'; });
    } else {
      bindOrientation();
    }
  }

  let orientationBound = false;
  function bindOrientation() {
    if (orientationBound) return;
    orientationBound = true;
    window.addEventListener('deviceorientationabsolute', onOrient, true);
    window.addEventListener('deviceorientation', onOrient, true);
  }

  function onOrient(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) {
      h = e.webkitCompassHeading;           // iOS：已是罗盘方位角
    } else if (e.absolute === true && typeof e.alpha === 'number') {
      h = 360 - e.alpha;                    // Android：alpha 逆时针，转为顺时针方位
    } else if (typeof e.alpha === 'number' && S.headingState !== 'ok') {
      h = 360 - e.alpha;                    // 兜底（可能未对准真北）
    }
    if (h === null || isNaN(h)) return;

    S.headingState = 'ok';
    S.heading = wrap360(h);

    // 连续化，避免 359°→0° 时盘面倒转一圈
    if (S.headingCont === null) S.headingCont = S.heading;
    else S.headingCont += wrap180(S.heading - wrap360(S.headingCont));

    updateCompassUI();
  }

  function updateCompassUI() {
    if (S.heading === null) return;
    $('#compassSvg').style.transform = `rotate(${-S.headingCont}deg)`;
    $('#headingDeg').textContent = String(Math.round(S.heading)).padStart(3, '0');
    $('#headingDir').textContent = dirName(S.heading);

    // 锁定方位提示
    if (S.lock !== null) {
      const off = wrap180(S.lock - S.heading);
      const absOff = Math.abs(off);
      const out = $('#lockOut');
      out.hidden = false;
      const turn = absOff < 6 ? '<b style="color:var(--accent)">已对准</b>'
        : absOff < 45 ? '微调'
        : absOff < 135 ? '转 ' + (off > 0 ? '右' : '左')
        : '转身';
      out.innerHTML = `目标方位 <b>${Math.round(S.lock)}°</b>（${dirName(S.lock)}）<br>
        当前偏差 ${off > 0 ? '+' : ''}${Math.round(off)}° · ${turn}`;
      $('#lockChip').textContent = '已锁定';
      $('#lockChip').className = 'chip ok';
    }
    updateBackArrow();
  }

  function updateBackArrow() {
    if (!S.start || S.lat === null) return;
    const b = bearing(S.lat, S.lon, S.start.lat, S.start.lon);
    const rel = S.heading === null ? b : wrap180(b - S.heading);
    $('#backArrow').style.transform = `rotate(${rel}deg)`;
    $('#backArrow').style.transformOrigin = '50% 50%';
    $('#backArrow').style.transition = 'transform .12s linear';
  }

  function updateCompassTarget() {
    const chip = $('#lockChip');
    if (S.lock !== null) {
      $('#lockInfo').textContent = '已锁定一个方位。走到岔路口时，让箭头对准它就能保持原方向。';
    }
  }

  $('#btnLock').addEventListener('click', () => {
    if (S.heading === null) { toast('还没有罗盘读数，先允许传感器权限。'); return; }
    S.lock = S.heading;
    store.set('lock', S.lock);
    updateCompassUI();
    toast('已锁定 ' + Math.round(S.lock) + '°');
  });

  $('#btnToStart').addEventListener('click', () => {
    if (!S.start) { toast('先到「返回」页设置起点。'); return; }
    if (S.lat === null) { toast('还没定位。'); return; }
    S.lock = bearing(S.lat, S.lon, S.start.lat, S.start.lon);
    store.set('lock', S.lock);
    updateCompassUI();
    toast('已锁定指向起点的方位');
  });

  /* ================= 知识库 ================= */
  let activeCat = 'all';

  function renderCats() {
    const box = $('#catChips');
    box.innerHTML = CATS.map(c =>
      `<button class="chip-btn${c.id === activeCat ? ' on' : ''}" data-cat="${c.id}">${c.name}</button>`
    ).join('');
    $$('.chip-btn', box).forEach(b => b.addEventListener('click', () => {
      activeCat = b.dataset.cat;
      renderCats();
      renderGuide();
    }));
  }

  function renderGuide() {
    const q = $('#q').value.trim().toLowerCase();
    const score = (item) => {
      if (!q) return 0;
      const t = item.title.toLowerCase();
      if (t.indexOf(q) === 0) return 3;
      if (t.indexOf(q) >= 0) return 2;
      if ((item.tags || []).join(' ').toLowerCase().indexOf(q) >= 0) return 1;
      return 0;
    };
    const list = GUIDE.filter(item => {
      const catOk = activeCat === 'all' || item.cat === activeCat;
      if (!catOk) return false;
      if (!q) return true;
      const hay = (item.title + ' ' + item.body + ' ' + (item.tags || []).join(' ')).toLowerCase();
      return hay.indexOf(q) >= 0;
    }).sort((a, b) => score(b) - score(a));

    const box = $('#guideList');
    if (!list.length) {
      box.innerHTML = '<div class="empty">没找到相关内容。<br>试试「水」「火」「失温」「方向」。</div>';
      return;
    }
    box.innerHTML = list.map((item) => `
      <details class="entry">
        <summary><span class="etitle">${item.title}</span><span class="tag">${catName(item.cat)}</span></summary>
        <div class="body">${item.body}</div>
      </details>`).join('');
  }

  function catName(id) {
    const c = CATS.find(x => x.id === id);
    return c ? c.name : '';
  }

  $('#q').addEventListener('input', renderGuide);
  renderCats();
  renderGuide();

  /* ================= 工具：SOS / 照明 ================= */
  function beep(freq, ms) {
    try {
      if (!S.audio) S.audio = new (window.AudioContext || window.webkitAudioContext)();
      const ctx = S.audio;
      if (ctx.state === 'suspended') ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq || 880;
      gain.gain.value = 0.0001;
      osc.connect(gain); gain.connect(ctx.destination);
      const t = ctx.currentTime;
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      osc.start(t);
      osc.stop(t + ms / 1000 + 0.03);
    } catch (e) {}
  }

  function vib(pattern) {
    const bridge = window.AndroidBridge;
    if (bridge && typeof bridge.vibrate === 'function') {
      try {
        const ms = Array.isArray(pattern)
          ? pattern.reduce((a, b) => a + (Number(b) || 0), 0)
          : pattern;
        bridge.vibrate(Math.round(ms) || 40);
        return;
      } catch (e) { }
    }
    if (navigator.vibrate) { try { navigator.vibrate(pattern); } catch (e) {} }
  }

  const SOS = [['S', '...'], ['O', '---'], ['S', '...']];

  function runSos() {
    const layer = $('#flashLayer');
    let i = 0;
    const unit = 160;

    function step() {
      if (!S.sosOn) return;
      const ch = SOS[i % 3][1];
      let j = 0;
      const charLoop = () => {
        if (!S.sosOn) return;
        if (j >= ch.length) {
          i++;
          setTimeout(step, unit * 3);
          return;
        }
        const dash = ch[j] === '-';
        const dur = dash ? unit * 3 : unit;
        layer.style.background = '#fff';
        layer.style.opacity = '1';
        beep(1000, dur);
        vib(dur);
        setTimeout(() => {
          layer.style.background = '#000';
          layer.style.opacity = '0';
          j++;
          setTimeout(charLoop, unit);
        }, dur);
      };
      charLoop();
    }
    step();
  }

  function stopLead() {
    S.leadMode = null;
    S.sosOn = false;
    clearInterval(S.strobeTimer);
    S.strobeTimer = null;
    const layer = $('#flashLayer');
    layer.classList.remove('on');
    layer.style.background = '#fff';
    layer.style.opacity = '1';
    $('#btnSos').classList.remove('on');
    $('#btnSos').textContent = 'S O S';
  }

  function openLayer(mode) {
    const layer = $('#flashLayer');
    layer.classList.add('on');
    layer.style.opacity = '1';
    layer.style.background = '#fff';
    S.leadMode = mode;
  }

  $('#btnSos').addEventListener('click', () => {
    if (S.sosOn) { stopLead(); return; }
    S.sosOn = true;
    $('#btnSos').classList.add('on');
    $('#btnSos').textContent = '停止';
    openLayer('sos');
    runSos();
    toast('SOS 循环中，再点一次停止');
  });
  $('#btnQuickSos').addEventListener('click', () => {
    if (S.sosOn) { stopLead(); return; }
    S.sosOn = true;
    openLayer('sos');
    runSos();
  });

  $('#btnTorch').addEventListener('click', () => {
    if (S.leadMode === 'torch') { stopLead(); return; }
    stopLead();
    openLayer('torch');
    S.leadMode = 'torch';
    toast('常亮模式，点屏幕下方「停止」退出');
  });

  $('#btnStrobe').addEventListener('click', () => {
    if (S.leadMode === 'strobe') { stopLead(); return; }
    stopLead();
    openLayer('strobe');
    S.leadMode = 'strobe';
    let on = true;
    S.strobeTimer = setInterval(() => {
      on = !on;
      const layer = $('#flashLayer');
      layer.style.background = on ? '#fff' : '#000';
      if (on) vib(30);
    }, 110);
  });

  $('#flashExit').addEventListener('click', stopLead);

  /* ================= 相机闪光灯 ================= */
  function updateLedUI() {
    const btn = $('#btnLed');
    if (!btn) return;
    const chip = $('#ledChip');

    if (!IN_APP) {
      if (chip) { chip.textContent = '需装 App'; chip.className = 'chip'; }
      btn.textContent = '相机闪光灯（装成 App 可用）';
      btn.disabled = true; btn.style.opacity = '.55';
      return;
    }
    if (!call('hasFlash')) {
      if (chip) { chip.textContent = '无闪光灯'; chip.className = 'chip'; }
      btn.textContent = '这台设备没有闪光灯';
      btn.disabled = true; btn.style.opacity = '.55';
      return;
    }
    if (chip) {
      chip.textContent = S.ledOn ? '已点亮' : '就绪';
      chip.className = 'chip ' + (S.ledOn ? 'ok' : '');
    }
    btn.textContent = S.ledOn ? '关闭闪光灯' : '打开相机闪光灯';
    btn.className = S.ledOn ? 'btn ghost' : 'btn';
  }

  function toggleLed() {
    if (!IN_APP) { toast('闪光灯要装成 App 才能用'); return; }
    if (S.ledOn) {
      call('torchOff');
      S.ledOn = false;
      updateLedUI();
      return;
    }
    const r = call('torchOn');
    if (r === 'ok') {
      S.ledOn = true;
      vib(30);
    } else if (r === 'perm') {
      toast('已申请相机权限，允许后再点一次');
      return;
    } else if (r === 'noflash') {
      toast('这台设备没有闪光灯');
      return;
    } else {
      toast('打不开闪光灯：' + r);
      return;
    }
    updateLedUI();
  }

  if ($('#btnLed')) $('#btnLed').addEventListener('click', toggleLed);

  // 原生授权回调
  window.__torchPermGranted = function () {
    if (!IN_APP) return;
    const r = call('torchOn');
    if (r === 'ok') {
      S.ledOn = true;
      updateLedUI();
      toast('闪光灯已点亮');
    }
  };

  /* ================= 屏幕常亮 / 锁屏坐标 ================= */
  function syncSwitchUI() {
    const sw = $('#swScreen'), sl = $('#swLock'), chip = $('#bgChip');
    if (sw) sw.checked = !!S.screenOn;
    if (sl) sl.checked = !!S.serviceOn;
    if (chip) {
      if (!IN_APP) { chip.textContent = '仅 App 可用'; chip.className = 'chip'; }
      else if (S.serviceOn) { chip.textContent = '锁屏可见'; chip.className = 'chip ok'; }
      else { chip.textContent = '未开启'; chip.className = 'chip'; }
    }
  }

  const swScreen = $('#swScreen');
  if (swScreen) swScreen.addEventListener('change', e => {
    S.screenOn = e.target.checked;
    store.set('screenOn', S.screenOn);
    if (IN_APP) {
      call('keepScreenOn', S.screenOn);
    } else if (S.screenOn) {
      toast('网页版不能强制常亮，请把系统自动锁屏时间调长');
    }
    syncSwitchUI();
  });

  const swLock = $('#swLock');
  if (swLock) swLock.addEventListener('change', e => {
    const on = e.target.checked;
    if (!IN_APP) { toast('锁屏显示坐标要装成 App'); syncSwitchUI(); return; }

    if (on) {
      const r = call('beginTrack', !!S.tracking);
      if (r !== 'ok') { toast('启动失败：' + r); syncSwitchUI(); return; }
      store.set('lockCoords', true);
      S.serviceOn = true;
    } else {
      store.set('lockCoords', false);
      if (!S.tracking) {
        call('endTrack');
        S.serviceOn = false;
      } else {
        toast('轨迹还在记录，锁屏坐标继续显示');
      }
    }
    setTimeout(pullNative, 400);
    syncSwitchUI();
  });

  /* ================= 打开地图 / 复制坐标 ================= */
  function copyCoords() {
    if (S.lat === null) { toast('还没有坐标'); return; }
    const txt = fmtCoord(S.lat, S.lon);
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      ta.remove();
      toast(ok ? '已复制：' + txt : '复制失败，长按坐标手动复制');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => toast('已复制：' + txt), fallback);
    } else {
      fallback();
    }
  }

  const btnCopyPos = $('#btnCopyPos');
  if (btnCopyPos) btnCopyPos.addEventListener('click', copyCoords);

  const btnOpenMap = $('#btnOpenMap');
  if (btnOpenMap) btnOpenMap.addEventListener('click', () => {
    if (S.lat === null) { toast('还没有坐标，先定位'); return; }
    const g = wgs2gcj(S.lat, S.lon);
    if (IN_APP) {
      const r = call('openMap', g[0], g[1], '我的位置');
      if (r === 'web') toast('没装高德，用浏览器打开');
      else if (!r) toast('打不开地图应用');
    } else {
      window.open('https://uri.amap.com/marker?position=' + g[1] + ',' + g[0] +
        '&name=' + encodeURIComponent('我的位置') + '&src=fieldkit&coordinate=gaode&callnative=1', '_blank');
    }
  });

  /* ================= 求生计算器 ================= */
  function calcWater() {
    const w = parseFloat($('#inWeight').value) || 0;
    const k = parseFloat($('#inAct').value) || 1;
    const l = w * 0.035 * k;
    $('#outWater').textContent = l.toFixed(1);
  }

  function calcTime() {
    const d = parseFloat($('#inDist').value) || 0;
    const climb = parseFloat($('#inClimb').value) || 0;
    // Naismith 规则：平地 4.5 km/h，每爬升 450 m 追加 1 小时
    const hours = d / 4.5 + climb / 450;
    const h = Math.floor(hours);
    const m = Math.round((hours - h) * 60);
    $('#outTime').textContent = h > 0 ? `${h} 小时 ${m} 分` : `${m} 分`;
    $('#outTimeNote').textContent = climb > 600 ? '（已按重装爬升折算，建议再 ×1.2 留余量）' : '';
  }

  $('#inWeight').addEventListener('input', calcWater);
  $('#inAct').addEventListener('change', calcWater);
  $('#inDist').addEventListener('input', calcTime);
  $('#inClimb').addEventListener('input', calcTime);

  /* ================= 清单 ================= */
  function renderChecklist() {
    const done = store.get('checked', {});
    const box = $('#checkList');
    box.innerHTML = CHECKLIST.map(item => `
      <label class="check">
        <input type="checkbox" data-id="${item.id}" ${done[item.id] ? 'checked' : ''}>
        <span>${item.text}</span>
      </label>`).join('');
    $$('.check input', box).forEach(cb => cb.addEventListener('change', () => {
      const d = store.get('checked', {});
      if (cb.checked) d[cb.dataset.id] = 1; else delete d[cb.dataset.id];
      store.set('checked', d);
      updateCheckCount();
    }));
    updateCheckCount();
  }

  function updateCheckCount() {
    const n = $$('#checkList input:checked').length;
    $('#checkCount').textContent = n + ' / ' + CHECKLIST.length;
    $('#checkCount').className = 'chip ' + (n === CHECKLIST.length ? 'ok' : '');
  }

  $('#btnResetCheck').addEventListener('click', () => {
    store.set('checked', {});
    renderChecklist();
    toast('清单已重置');
  });

  /* ================= 摩斯表 ================= */
  function renderMorse() {
    const box = $('#morseTbl');
    box.innerHTML = Object.keys(MORSE).map(k =>
      `<div data-k="${k}">${k}<span>${MORSE[k]}</span></div>`
    ).join('');
    $$('div', box).forEach(el => el.addEventListener('click', () => playMorse(el.dataset.k)));
  }

  function playMorse(text) {
    const seq = text.toUpperCase().split('').map(c => MORSE[c]).filter(Boolean);
    if (!seq.length) return;
    const unit = 110;
    let t = 0;
    seq.forEach(code => {
      for (const sym of code) {
        const dur = sym === '-' ? unit * 3 : unit;
        setTimeout(() => { beep(760, dur); vib(dur); }, t);
        t += dur + unit;
      }
      t += unit * 2;
    });
  }

  /* ================= 启动 ================= */
  function boot() {
    buildCompassDial();
    renderChecklist();
    renderMorse();
    calcWater();
    calcTime();

    // 装了 App：轨迹以原生服务为准，本地缓存里的旧数据作废，避免两边打架
    if (IN_APP) {
      S.track = [];
      S.trackDist = 0;
      S.maxAlt = null;
      pullNative();
    }
    updateTrackStats();

    // 用上次位置先算日照，避免空白
    const last = store.get('lastPos', null);
    if (last && last.lat && S.lat === null) {
      S.lat = last.lat; S.lon = last.lon;
      $('#coords').textContent = fmtCoord(last.lat, last.lon);
      $('#sunChip').textContent = '按上次位置';
      refreshSun();
      S.lat = null; S.lon = null;   // 不当作当前位置
    }

    updateBackUI();
    tickClock();
    initPressure();
    updateLedUI();
    syncSwitchUI();

    // 网络状态
    const net = $('#netDot');
    const syncNet = () => {
      const online = navigator.onLine;
      net.className = 'dot ' + (online ? 'on' : '');
      net.innerHTML = '<i></i>' + (online ? '在线' : '离线');
    };
    syncNet();
    window.addEventListener('online', syncNet);
    window.addEventListener('offline', syncNet);

    if (S.lock !== null) {
      $('#lockChip').textContent = '已锁定';
      $('#lockChip').className = 'chip ok';
    }

    if (IN_APP) {
      // 恢复上次的常亮设置
      if (S.screenOn) call('keepScreenOn', true);

      // 服务在跑的时候定时把锁屏期间的点拉回来
      setInterval(() => {
        if (S.serviceOn) pullNative();
      }, 4000);

      // 从后台回到前台，立刻补一次
      window.__nativeResume = function () {
        pullNative();
        if (typeof S.ledOn === 'boolean') {
          const st = call('torchState');
          S.ledOn = !!st;
          updateLedUI();
        }
        syncSwitchUI();
      };
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) window.__nativeResume();
      });
    }

    window.addEventListener('resize', () => scheduleMap());
    drawMap();

    if ('serviceWorker' in navigator && location.protocol !== 'file:' && !IN_APP) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }

    // 带 ?debug 打开时暴露内部函数，方便在浏览器里验证算法
    if (location.search.indexOf('debug') >= 0) {
      window.__fk = {
        wgs2gcj, haversine, bearing, fmtCoord, sunTimes, drawMap,
        state: S, map: MAP, pull: pullNative
      };
    }
  }

  boot();
})();
