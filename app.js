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
    if (name === 'back') { updateBackUI(); drawMap(); offRefreshPlan(); }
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
    const firstFix = S.lat === null;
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
    // 第一次拿到坐标，离线包的圆心才有意义
    if (firstFix) offRefreshPlan();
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

  /* ================= 地图画布 =================
     两种图层，共用一套 Web Mercator 投影，所以切换时视野不跳：

       sketch —— 只用本机坐标和轨迹画示意图。不需要任何地图数据，永远可用。
       tile   —— 把已下载的 MBTiles 瓦片贴上来，能看街道。没有包时不可选。

     为什么必须换成 Mercator：瓦片是按 Mercator 切的，若沿用「等距圆柱 + 每像素
     固定米数」的近似投影，贴上去的瓦片与轨迹会差几百米——而且越往南北越离谱。
     局部小范围看着像对的，最容易上线后才被发现。 */

  const Z_MIN = 3, Z_MAX = 19;
  const TILE_PX = 256;
  const EQ_CIRC = 40075016.686;                 // 赤道周长，米
  const LAT_MAX = 85.05112878;                  // Mercator 的极点

  const MAP = {
    z: 16, follow: true, cLat: null, cLon: null,
    layer: 'sketch',
    drag: null, ptrs: new Map(), pinch: 0,
    tiles: [],                                  // 上一帧实际画上去的瓦片（调试 / 测试用）
    cov: null                                   // 上一帧的覆盖统计
  };

  const M_LAT = 110540;                         // 每度纬度约多少米
  const mPerDegLon = (lat) => 111320 * Math.cos(lat * D2R);
  const clampLat = (v) => Math.max(-LAT_MAX, Math.min(LAT_MAX, v));

  /* ---------------- Web Mercator ---------------- */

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

  /* ---------------- 瓦片缓存 ---------------- */

  const TILE_CACHE = new Map();       // 'pack/z/x/y' → { img, state: 'load' | 'ok' | 'bad' }
  const TILE_URL = new Map();         // 同 key → url，避免反复问原生
  const TILE_QUEUE = [];              // 还没开始取的瓦片
  const TILE_LIVE = new Set();        // 正在飞的请求
  const TILE_MAX_LIVE = 6;            // 同时最多几个请求：SQLite 是单写多读，压太多反而慢
  const TILE_MAX_CACHE = 180;         // 缓存上限，约三屏

  let PK = [];                        // 解析后的离线包列表

  /* ---------------- 包 → 瓦片 ---------------- */

  /** 把原生返回的包列表整理成能直接判定覆盖范围的结构 */
  function parsePacks(list) {
    const out = [];
    (list || []).forEach(p => {
      if (!p || p.ok === false || !p.name) return;
      const b = String(p.bounds || '').split(',').map(Number);
      const hasB = b.length === 4 && b.every(isFinite);
      out.push({
        name: p.name,
        // 老版本下载的包没有 format 字段，按栅格处理
        format: p.format === 'pbf' ? 'pbf' : 'png',
        minz: p.minz || 0,
        maxz: (p.maxz == null ? 19 : p.maxz),
        w: hasB ? b[0] : -180, s: hasB ? b[1] : -LAT_MAX,
        e: hasB ? b[2] : 180, n: hasB ? b[3] : LAT_MAX
      });
    });
    // maxz 大的优先：同一个位置有粗包和细包时，用细的
    out.sort((a, b) => b.maxz - a.maxz || a.minz - b.minz);
    return out;
  }

  /** 一个瓦片覆盖的经纬度范围 */
  function tileBBox(z, x, y) {
    const n = Math.pow(2, z);
    return {
      w: x / n * 360 - 180,
      e: (x + 1) / n * 360 - 180,
      n: invMercY(y * TILE_PX, z),
      s: invMercY((y + 1) * TILE_PX, z)
    };
  }

  /**
   * 哪张包能提供这个瓦片。
   *
   * 返回值带上 inBounds：位置落在包的范围里、但这个包没存这一级，和位置根本
   * 不在任何包里，是两件完全不同的事。前者该提示"缩小一点"，后者该提示
   * "这一片没下过"。混成一句"没有地图"会让人以为整个功能坏了。
   */
  function packFor(z, x, y, fmt) {
    if (!PK.length) return { pack: null, inBounds: false };
    const want = fmt || 'png';
    const bb = tileBBox(z, x, y);
    let inBounds = false;
    for (let i = 0; i < PK.length; i++) {
      const p = PK[i];
      if (bb.e < p.w || bb.w > p.e || bb.n < p.s || bb.s > p.n) continue;
      // 格式也必须对得上：栅格包不能拿来当矢量数据画，否则每张都解码失败，
      // 用户看到的是"这里没地图"，但其实是选错了图层
      if (p.format !== want) continue;
      if (z >= p.minz && z <= p.maxz) return { pack: p, inBounds: true };
      inBounds = true;
    }
    return { pack: null, inBounds };
  }

  /**
   * 挑一个真正有瓦片的级别。
   *
   * MAP.z 可以是 17.3，但包里可能只存到 z16——这时不能干脆不画，而要退到
   * z16 把瓦片放大 2.6 倍显示。地图软件放大到超过数据级别时都是这么做的
   * （overzoom），糊一点但位置是对的，比一片空白强得多。
   */
  function chooseZoom(z, fmt) {
    if (!PK.length) return Math.round(z);
    const want = Math.round(z);
    const f = fmt || 'png';
    const offs = [0, -1, 1, -2, 2, -3, 3];
    for (let i = 0; i < offs.length; i++) {
      const zz = want + offs[i];
      if (zz < Z_MIN || zz > Z_MAX) continue;
      for (let j = 0; j < PK.length; j++) {
        if (PK[j].format !== f) continue;
        if (zz >= PK[j].minz && zz <= PK[j].maxz) return zz;
      }
    }
    return want;
  }

  function tileEntry(pack, z, x, y) {
    const key = pack + '/' + z + '/' + x + '/' + y;
    let e = TILE_CACHE.get(key);
    if (e) return e;
    e = { img: null, state: 'load' };
    TILE_CACHE.set(key, e);
    if (TILE_LIVE.size < TILE_MAX_LIVE) startTile(key, pack, z, x, y);
    else TILE_QUEUE.push([key, pack, z, x, y]);
    trimTileCache();
    return e;
  }

  function startTile(key, pack, z, x, y) {
    let url = TILE_URL.get(key);
    if (url === undefined) {
      url = call('tileUrl', pack, z, x, y) || '';
      TILE_URL.set(key, url);
    }
    if (!url) { settleTile(key, null); return; }

    const img = new Image();
    TILE_LIVE.add(key);
    const settle = (ok) => { settleTile(key, ok ? img : null); };
    img.onload = () => settle(img.naturalWidth > 0);
    img.onerror = () => settle(false);
    img.src = url;
  }

  function settleTile(key, img) {
    TILE_LIVE.delete(key);
    const e = TILE_CACHE.get(key);
    if (e) {
      e.state = img ? 'ok' : 'bad';
      e.img = img;
    }
    // 一只补一只，保持并发数稳定
    while (TILE_LIVE.size < TILE_MAX_LIVE && TILE_QUEUE.length) {
      const t = TILE_QUEUE.shift();
      startTile(t[0], t[1], t[2], t[3], t[4]);
    }
    scheduleMap();
  }

  function trimTileCache() {
    if (TILE_CACHE.size <= TILE_MAX_CACHE) return;
    for (const [k, v] of TILE_CACHE) {
      if (TILE_CACHE.size <= TILE_MAX_CACHE) break;
      if (v.state === 'load') continue;        // 正在取的别动
      TILE_CACHE.delete(k);
      TILE_URL.delete(k);
    }
  }

  /** 包变了（新增 / 删除）就把瓦片全丢掉重来，否则会贴旧图 */
  function mapClearTiles() {
    TILE_CACHE.clear();
    TILE_URL.clear();
    TILE_QUEUE.length = 0;
    V_CACHE.clear();
    V_QUEUE.length = 0;
    scheduleMap();
  }

  function mapSetPacks(list) {
    PK = parsePacks(list);
    if (!PK.length && MAP.layer !== 'sketch') {
      MAP.layer = 'sketch';
      mapClearTiles();
    }
    // updateMapChip 内部会处理「当前图层没包了」的退位
    updateMapChip();
    scheduleMap();
  }

  /* ---------------- 绘制 ---------------- */

  let mapCv = null, mapCtx = null, mapTimer = null;

  function scheduleMap() {
    if (mapTimer) return;
    mapTimer = setTimeout(() => { mapTimer = null; drawMap(); }, 120);
  }

  function mapColors() {
    const light = document.documentElement.getAttribute('data-theme') === 'light';
    return light
      ? { bg: '#eceade', grid: '#d9d5c6', track: '#0d6e5f', start: '#0d6e5f', now: '#bd3219',
          text: '#42524a', sub: '#7d8b83', ring: 'rgba(189,50,25,.13)',
          halo: 'rgba(255,255,255,.92)', wait: 'rgba(0,0,0,.05)', shade: 'rgba(20,30,25,.72)',
          plate: 'rgba(255,255,255,.88)',
          card: 'rgba(255,255,255,.97)', cardLine: 'rgba(0,0,0,.12)', cardText: '#22302a' }
      : { bg: '#070b09', grid: '#1b2620', track: '#4fd1a5', start: '#4fd1a5', now: '#ff6b57',
          text: '#93a69b', sub: '#5f7169', ring: 'rgba(255,107,87,.13)',
          halo: 'rgba(0,0,0,.55)', wait: 'rgba(255,255,255,.05)', shade: 'rgba(0,0,0,.72)',
          plate: 'rgba(6,12,9,.66)',
          card: 'rgba(16,24,20,.95)', cardLine: 'rgba(255,255,255,.14)', cardText: '#e8efe9' };
  }

  function niceStep(v) {
    if (!isFinite(v) || v <= 0) return 100;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }

  /**
   * 贴瓦片。返回本帧的覆盖统计，用来决定要不要提示「这里没数据」。
   *
   * 瓦片级别必须取整（瓦片是按整数级切好的），而 MAP.z 可以是小数——所以
   * 用 round 得到 zi，再用 2^(MAP.z-zi) 把每张瓦片在屏幕上放大/缩小。
   * 这就是拖动缩放时画面能连续变化、又不会每变 0.1 级就去重新取图的原因。
   */
  function drawTileLayer(ctx, w, h, T) {
    const zi = Math.max(Z_MIN, Math.min(Z_MAX, chooseZoom(MAP.z, 'png')));
    const scale = Math.pow(2, MAP.z - zi);
    const n = 1 << zi;

    // 屏幕左上角对应的世界像素（zi 尺度）
    const ox = mercX(MAP.cLon, zi) - w / 2 / scale;
    const oy = mercY(MAP.cLat, zi) - h / 2 / scale;

    const x0 = Math.floor(ox / TILE_PX), x1 = Math.floor((ox + w / scale) / TILE_PX);
    const y0 = Math.floor(oy / TILE_PX), y1 = Math.floor((oy + h / scale) / TILE_PX);

    MAP.tiles = [];
    let want = 0, ok = 0, missing = 0, waiting = 0, zoomMiss = 0;

    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % n) + n) % n;          // 经度方向是循环的
        // 用取整后的边界算宽高，相邻瓦片才能严丝合缝，不留一像素缝
        const left = (tx * TILE_PX - ox) * scale;
        const right = ((tx + 1) * TILE_PX - ox) * scale;
        const top = (ty * TILE_PX - oy) * scale;
        const bot = ((ty + 1) * TILE_PX - oy) * scale;
        const px = Math.round(left), py = Math.round(top);
        const pw = Math.round(right) - px, ph = Math.round(bot) - py;

        want++;
        const hit = packFor(zi, wx, ty, 'png');
        if (!hit.pack) {
          missing++;
          // 位置在包内、只是这一级没存：单独计数，好给准确的提示
          if (hit.inBounds) zoomMiss++;
          continue;
        }
        const pack = hit.pack;

        const e = tileEntry(pack.name, zi, wx, ty);
        if (e.state === 'ok' && e.img) {
          try {
            ctx.drawImage(e.img, px, py, pw, ph);
            ok++;
            MAP.tiles.push({ z: zi, x: wx, y: ty, px, py, pw, ph, pack: pack.name });
          } catch (err) {
            missing++;
          }
        } else if (e.state === 'load') {
          ctx.fillStyle = T.wait;
          ctx.fillRect(px, py, pw, ph);
          waiting++;
        } else {
          missing++;
        }
      }
    }
    return { z: zi, want, ok, missing, waiting, zoomMiss };
  }

  /* ---------------- 矢量底图（MVT） ----------------
     渲染模型照着 MapLibre 来，只是把 WebGL 换成了 Canvas 2D：

       样式 = 一串有序图层，每层声明「从哪个 source-layer 取、什么条件算命中、怎么画」
       取数 = 每张瓦片解一次，按图层名缓存，拖动时复用
       标注 = 候选点 → 按优先级排 → 贪心避让 → 放不下的丢掉

     为什么不用 MapLibre GL JS 本体：它是 900 KB 的 WebGL 引擎，还要配字体 glyph
     （中文一套十几 MB）和 sprite。这个 App 装完才 128 KB。而真正需要的东西只有
     「按样式把 MVT 画出来」，其余全是包袱。 */ 

  const MVT_OK = typeof MVT === 'object' && MVT && typeof MVT.decode === 'function';

  const V_CACHE = new Map();          // 'pack/z/x/y' → { state, tile, err }
  const V_LIVE = new Set();           // 正在解/取的瓦片
  const V_QUEUE = [];
  const V_MAX_LIVE = 4;               // 解码比画图贵，并发压到 4
  const V_MAX_CACHE = 60;             // 解出来的瓦片比图片占内存，缓存 60 张

  const pkRaster = () => PK.some(p => p.format === 'png');
  const pkVector = () => PK.some(p => p.format === 'pbf');

  /* 道路宽度基准值（z16 时的大致像素）。等级名按 OpenMapTiles / Mapbox Streets
     通行的 class 取值，认不出来的当 minor 处理，不至于不画。 */
  const ROAD_W = {
    motorway: 5.2, motorway_link: 2.6, trunk: 4.6, trunk_link: 2.4,
    primary: 4.0, primary_link: 2.2, secondary: 3.4, secondary_link: 2.0,
    tertiary: 2.8, tertiary_link: 1.8,
    minor: 2.2, residential: 2.2, unclassified: 2.0, living_street: 1.8,
    service: 1.4, track: 1.1, path: 0.9, footway: 0.9, cycleway: 0.9,
    steps: 1.2, rail: 1.2, transit: 1.2
  };
  const MAJOR = { motorway: 1, trunk: 1, primary: 1, motorway_link: 1, trunk_link: 1, primary_link: 1 };
  const PAVED = { path: 0, footway: 0, track: 0, steps: 0, cycleway: 0 };

  /** 要素等级：有的数据源写 class，有的写 type（Mapbox Streets 用 type） */
  const clsOf = (p) => (p['class'] !== undefined ? p['class'] : (p.type !== undefined ? p.type : ''));

  function roadWidth(p, z) {
    const c = String(clsOf(p) || 'minor');
    const base = ROAD_W[c] || 1.8;
    // 每升一级放大 1.11 倍左右：道路在屏幕上要跟着底图一起变宽，但比几何慢一点
    const k = Math.pow(2, (z - 16) * 0.15);
    return Math.max(0.6, Math.min(13, base * k));
  }

  /**
   * 配色。底图配色不跟随 App 的深浅主题乱翻：深色界面配深色底图、浅色配浅色，
   * 这样轨迹和浮层在两套主题下都能保持对比度。
   */
  function vecColors() {
    const light = document.documentElement.getAttribute('data-theme') === 'light';
    return light
      ? { bg: '#f1eee7', green: '#d5e5c4', water: '#a8cfe3', waterLine: '#8fbcd4',
          building: '#e3ded2', boundary: '#b3aa99',
          roadCasing: '#d8d2c3', road: '#ffffff', roadMajor: '#fbe9b8',
          label: '#3b4a52', labelStrong: '#1d2b33', labelDim: '#5d6d75',
          halo: 'rgba(255,255,255,.92)' }
      : { bg: '#10171a', green: '#1b3327', water: '#12303f', waterLine: '#1b4256',
          building: '#1c2529', boundary: '#3f4b4e',
          roadCasing: '#070b0d', road: '#3a454b', roadMajor: '#525d60',
          label: '#c2d0d6', labelStrong: '#e6f0f3', labelDim: '#93a4ab',
          halo: 'rgba(0,0,0,.78)' };
  }

  /**
   * 样式表。
   *
   * filter 用的是 MapLibre 表达式的子集（见 vMatch），写成数据而不是 if-else，
   * 是为了加减图层、换配色时不用碰绘制代码——这也正是样式引擎的意义。
   */
  const V_STYLE = [
    { id: 'landcover', type: 'fill', src: 'landcover', color: 'green', alpha: 0.55,
      filter: ['any', ['==', ['get', 'class'], 'grass'], ['==', ['get', 'class'], 'wood'],
                     ['==', ['get', 'class'], 'forest'], ['==', ['get', 'class'], 'park'],
                     ['==', ['get', 'class'], 'meadow'], ['==', ['get', 'class'], 'scrub']] },

    { id: 'water', type: 'fill', src: 'water', color: 'water', alpha: 0.95 },

    { id: 'waterway', type: 'line', src: 'waterway', color: 'waterLine',
      width: { stops: [[10, 0.7], [14, 1.8], [18, 5]] } },

    { id: 'building', type: 'fill', src: 'building', color: 'building', alpha: 0.85, minz: 14 },

    { id: 'boundary', type: 'line', src: 'boundary', color: 'boundary',
      dash: [3, 2], width: 1.1 },

    // 小路不描边：密起来会把底图糊成一片黑
    { id: 'road-casing', type: 'line', src: 'transportation', color: 'roadCasing',
      width: (p, z) => roadWidth(p, z) + 1.7, minz: 11,
      filter: ['!', ['any', ['==', ['get', 'class'], 'path'],
                          ['==', ['get', 'class'], 'footway'],
                          ['==', ['get', 'class'], 'steps']]] },

    { id: 'road', type: 'line', src: 'transportation', minz: 11,
      fallbackColors: ['roadCasing', 'road', 'road'],
      color: (p, pal) => {
        const c = String(clsOf(p));
        if (c === 'rail' || c === 'transit') return pal.labelDim;
        return MAJOR[c] ? pal.roadMajor : pal.road;
      },
      dash: (p) => (PAVED[String(clsOf(p))] ? [2, 2] : null),
      width: (p, z) => roadWidth(p, z) },

    { id: 'road-name', type: 'line-label', src: 'transportation_name',
      field: 'name', size: 10, color: 'label', prio: 4, minz: 13 },

    { id: 'place', type: 'point-label', src: 'place', field: 'name',
      size: (p) => (String(clsOf(p)) === 'city' || String(clsOf(p)) === 'capital' ? 12.5 : 11),
      bold: true, color: 'labelStrong', prio: 10, minz: 7 },

    { id: 'poi', type: 'point-label', src: 'poi', field: 'name',
      size: 9.5, color: 'labelDim', prio: 2, minz: 16 }
  ];

  /* ---------------- 迷你表达式求值 ---------------- */

  /**
   * 支持 MapLibre 表达式的一个子集：get / == / != / > < >= <= / in / has / all / any / !
   *
   * 有一处刻意的偏离：`['get','class']` 在要素没有 class 时返回 type。因为
   * OpenMapTiles 写 class、Mapbox Streets 写 type，同一个样式表要能吃两种数据源，
   * 否则用户换一个源整个底图就空了，还看不出原因。
   */
  function vMatch(expr, props) {
    if (expr === undefined || expr === null) return true;
    // 字面量原样返回。这里不能写 !!expr —— 那样 'primary' 会变成 true，
    // 于是 ['==', ['get','class'], 'primary'] 永远是「属性 === true」，全都不命中。
    if (!Array.isArray(expr)) return expr;
    const op = expr[0];

    if (op === 'get') {
      const k = expr[1];
      if (props[k] !== undefined && props[k] !== null) return props[k];
      if (k === 'class') return props.type;
      return undefined;
    }
    if (op === 'has') return props[expr[1]] !== undefined;

    const a = vMatch(expr[1], props);

    if (op === '!') return !a;
    if (op === 'all') { for (let i = 1; i < expr.length; i++) if (!vMatch(expr[i], props)) return false; return true; }
    if (op === 'any') { for (let i = 1; i < expr.length; i++) if (vMatch(expr[i], props)) return true; return false; }

    const b = vMatch(expr[2], props);
    if (op === '==') return a === b;
    if (op === '!=') return a !== b;
    if (op === '>') return a > b;
    if (op === '<') return a < b;
    if (op === '>=') return a >= b;
    if (op === '<=') return a <= b;
    if (op === 'in') {
      for (let i = 2; i < expr.length; i++) if (String(a) === String(vMatch(expr[i], props))) return true;
      return false;
    }
    return false;
  }

  /** 按 zoom 在 stops 之间线性插值（MapLibre 的 exponential/linear 的线性版） */
  function zoomStops(v, z) {
    if (typeof v === 'number') return v;
    if (!v || !v.stops || !v.stops.length) return 1;
    const st = v.stops;
    if (z <= st[0][0]) return st[0][1];
    for (let i = 1; i < st.length; i++) {
      if (z <= st[i][0]) {
        const z0 = st[i - 1][0], v0 = st[i - 1][1];
        const z1 = st[i][0], v1 = st[i][1];
        return z1 === z0 ? v1 : v0 + (v1 - v0) * (z - z0) / (z1 - z0);
      }
    }
    return st[st.length - 1][1];
  }

  function styleValue(v, p, z, pal) {
    const got = typeof v === 'function' ? v(p, pal, z) : v;
    return typeof got === 'number' ? got : zoomStops(got, z);
  }

  /* ---------------- 取瓦片 ---------------- */

  function vecEntry(pack, z, x, y) {
    const key = pack + '/' + z + '/' + x + '/' + y;
    let e = V_CACHE.get(key);
    if (e) return e;
    e = { state: 'load', tile: null, err: '' };
    V_CACHE.set(key, e);
    if (V_LIVE.size < V_MAX_LIVE) startVec(key, pack, z, x, y);
    else V_QUEUE.push([key, pack, z, x, y]);
    trimVecCache();
    return e;
  }

  function startVec(key, pack, z, x, y) {
    let url = TILE_URL.get(key);
    if (url === undefined) {
      url = call('tileUrl', pack, z, x, y) || '';
      TILE_URL.set(key, url);
    }
    if (!url) { settleVec(key, null, '取不到瓦片地址'); return; }

    V_LIVE.add(key);
    const done = (tile, err) => settleVec(key, tile, err);
    try {
      // 走拦截的虚拟域名，拿原始字节自己解——这样一张瓦片只闪一次 XMLHttp 的开销，
      // 不需要 base64 跨 JNI 传（一张 MVT 几十 KB，转 base64 会膨胀三分之一）
      fetch(url).then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.arrayBuffer();
      }).then((buf) => {
        let tile = null, err = '';
        try { tile = MVT.decode(new Uint8Array(buf)); }
        catch (e) { err = (e && e.message) || '解码失败'; }
        done(tile, err);
      }).catch((e) => done(null, String((e && e.message) || e)));
    } catch (e) {
      done(null, String(e));
    }
  }

  function settleVec(key, tile, err) {
    V_LIVE.delete(key);
    const e = V_CACHE.get(key);
    if (e) {
      e.state = tile ? 'ok' : 'bad';
      e.tile = tile;
      e.err = err || '';
      // 图层名在解码时算一次就够了，放进每帧循环里纯属浪费
      e.names = tile ? MVT.layerStats(tile).map(st => st.name) : [];
    }
    while (V_LIVE.size < V_MAX_LIVE && V_QUEUE.length) {
      const t = V_QUEUE.shift();
      startVec(t[0], t[1], t[2], t[3], t[4]);
    }
    scheduleMap();
  }

  function trimVecCache() {
    if (V_CACHE.size <= V_MAX_CACHE) return;
    for (const [k, v] of V_CACHE) {
      if (V_CACHE.size <= V_MAX_CACHE) break;
      if (v.state === 'load') continue;
      V_CACHE.delete(k);
      TILE_URL.delete(k);
    }
  }

  /* ---------------- 标注避让 ---------------- */

  /**
   * 贪心避让：按优先级从高到低试放，和已放下的框重叠就丢掉。
   *
   * measure 传进来而不是内部取 ctx，是为了让这段逻辑能在 Node 里测——
   * 标注挤成一团是地图最容易出的丑，光靠看截图不可靠。
   */
  function placeLabels(cands, w, h, measure) {
    const sorted = cands.slice().sort((a, b) => (b.prio - a.prio) || (b.size - a.size));
    const boxes = [];
    const placed = [];
    let skipped = 0;

    for (let i = 0; i < sorted.length; i++) {
      const c = sorted[i];
      if (!c.text) { continue; }
      const tw = measure(c.text, c.size) + 2;
      const th = c.size * 1.18;

      let bw, bh;
      if (c.angle) {
        // 沿线旋转的标注：用旋转后的外接框近似，宁可多避一点也别压字
        const rad = Math.abs(c.angle) * D2R;
        bw = tw * Math.cos(rad) + th * Math.sin(rad);
        bh = tw * Math.sin(rad) + th * Math.cos(rad);
      } else {
        bw = tw; bh = th;
      }
      // 点标注放在点正上方，线标注以段中点为中心
      const bx = c.x - bw / 2;
      const by = c.angle ? c.y - bh / 2 : c.y - bh - 3;

      if (bx < 1 || by < 1 || bx + bw > w - 1 || by + bh > h - 1) { skipped++; continue; }

      let hit = false;
      for (let b = 0; b < boxes.length; b++) {
        const o = boxes[b];
        if (bx < o[0] + o[2] && bx + bw > o[0] && by < o[1] + o[3] && by + bh > o[1]) { hit = true; break; }
      }
      if (hit) { skipped++; continue; }

      boxes.push([bx, by, bw, bh]);
      // 已放下的框太多就别再加了：一屏几十个标注已经够密，再加只会互相压
      if (boxes.length > 140) { skipped += sorted.length - i - 1; break; }

      placed.push({ text: c.text, x: c.x, y: c.y, size: c.size, color: c.color,
                    bold: c.bold, angle: c.angle, prio: c.prio });
    }
    return { placed, skipped };
  }

  /* ---------------- 绘制 ---------------- */

  function drawVectorLayer(ctx, w, h) {
    const zi = Math.max(Z_MIN, Math.min(Z_MAX, chooseZoom(MAP.z, 'pbf')));
    const scale = Math.pow(2, MAP.z - zi);
    const n = 1 << zi;
    const pal = vecColors();

    const ox = mercX(MAP.cLon, zi) - w / 2 / scale;
    const oy = mercY(MAP.cLat, zi) - h / 2 / scale;
    const x0 = Math.floor(ox / TILE_PX), x1 = Math.floor((ox + w / scale) / TILE_PX);
    const y0 = Math.floor(oy / TILE_PX), y1 = Math.floor((oy + h / scale) / TILE_PX);

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    MAP.tiles = [];
    const tiles = [];
    const seen = new Set();
    let want = 0, ok = 0, missing = 0, waiting = 0, zoomMiss = 0, failed = 0;
    let verr = '';

    for (let ty = y0; ty <= y1; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (let tx = x0; tx <= x1; tx++) {
        const wx = ((tx % n) + n) % n;
        want++;
        const hit = packFor(zi, wx, ty, 'pbf');
        if (!hit.pack) {
          missing++;
          if (hit.inBounds) zoomMiss++;
          continue;
        }
        const pack = hit.pack;
        const e = vecEntry(pack.name, zi, wx, ty);
        if (e.state === 'ok' && e.tile) {
          ok++;
          tiles.push({ tx, ty, e, pack });
          MAP.tiles.push({ z: zi, x: wx, y: ty, pack: pack.name });
          const names = e.names || [];
          for (let i = 0; i < names.length; i++) seen.add(names[i]);
        } else if (e.state === 'load') {
          waiting++;
          const px = Math.round((tx * TILE_PX - ox) * scale);
          const py = Math.round((ty * TILE_PX - oy) * scale);
          const pw = Math.round((tx + 1) * TILE_PX - ox) * 1;
          ctx.fillStyle = 'rgba(255,255,255,.04)';
          ctx.fillRect(px, py, Math.round(TILE_PX * scale), Math.round(TILE_PX * scale));
          void pw;
        } else {
          missing++;
          failed++;
          if (!verr) verr = e.err || '解码失败';
        }
      }
    }

    /* 每个样式层单独过一遍所有瓦片，而不是逐瓦片画完所有层。
       道路描边必须先于路面全画完，否则相邻瓦片的路面会盖住隔壁的描边，
       接缝处出现一圈缺口。 */
    let hitLayers = 0, feats = 0;
    const cands = [];

    for (let li = 0; li < V_STYLE.length; li++) {
      const L = V_STYLE[li];
      if (zi < (L.minz || 0) || zi > (L.maxz || 99)) continue;
      let used = 0;

      for (let ti = 0; ti < tiles.length; ti++) {
        const t = tiles[ti];
        const layer = t.e.tile.byName[L.src];
        if (!layer) continue;

        const ext = layer.extent || 4096;
        const k = TILE_PX / ext * scale;
        const dx = (t.tx * TILE_PX - ox) * scale;
        const dy = (t.ty * TILE_PX - oy) * scale;

        for (let fi = 0; fi < layer.features.length; fi++) {
          const f = layer.features[fi];
          if (L.filter && !vMatch(L.filter, f.props)) continue;

          // 视口裁剪：按要素 bbox 换到屏幕坐标，整块在外面就跳过
          const bb = f.bbox;
          const sx0 = dx + bb.minX * k, sx1 = dx + bb.maxX * k;
          const sy0 = dy + bb.minY * k, sy1 = dy + bb.maxY * k;
          if (sx1 < -8 || sx0 > w + 8 || sy1 < -8 || sy0 > h + 8) continue;

          if (f.type === 3 && (L.type === 'fill' || L.type === 'line')) {
            paintArea(ctx, f, L, k, dx, dy, pal, zi);
            used++; feats++;
          } else if (f.type === 2 && (L.type === 'line' || L.type === 'line-label')) {
            if (L.type === 'line') { paintLine(ctx, f, L, k, dx, dy, pal, zi); used++; feats++; }
            else collectLineLabel(cands, f, L, k, dx, dy, pal, zi);
          } else if (f.type === 1 && L.type === 'point-label') {
            collectPointLabel(cands, f, L, k, dx, dy, pal, zi);
          }
        }
      }
      if (used) hitLayers++;
    }

    /* 标注最后画，压在所有要素上面 */
    let placed = 0, skippedLabels = 0;
    if (cands.length) {
      const res = placeLabels(cands, w, h, (text, size) => {
        ctx.font = labelFont(size, false);
        return ctx.measureText(text).width;
      });
      placed = res.placed.length;
      skippedLabels = res.skipped;
      for (let i = 0; i < res.placed.length; i++) {
        const l = res.placed[i];
        ctx.save();
        ctx.translate(l.x, l.y);
        if (l.angle) ctx.rotate(l.angle * D2R);
        ctx.font = labelFont(l.size, l.bold);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        // 两遍：先描一圈背景色，再填字。底图颜色杂，不描边读不清
        ctx.lineWidth = Math.max(2.5, l.size * 0.28);
        ctx.strokeStyle = pal.halo;
        ctx.lineJoin = 'round';
        ctx.strokeText(l.text, 0, 0);
        ctx.fillStyle = l.color || pal.label;
        ctx.fillText(l.text, 0, 0);
        ctx.restore();
      }
    }

    return {
      z: zi, want, ok, missing, waiting, zoomMiss, failed, verr,
      feats, hitLayers, labels: placed, labelsSkipped: skippedLabels,
      layers: Array.from(seen)
    };
  }

  function labelFont(size, bold) {
    return (bold ? '600 ' : '') + size + 'px system-ui,-apple-system,"Segoe UI",sans-serif';
  }

  function paintArea(ctx, f, L, k, dx, dy, pal, zi) {
    const col = typeof L.color === 'function'
      ? L.color(f.props, pal) : pal[L.color];
    if (!col) return;

    ctx.beginPath();
    for (let a = 0; a < f.geom.length; a++) {
      const part = f.geom[a];
      if (part.length < 3) continue;
      for (let i = 0; i < part.length; i++) {
        const sx = dx + part[i][0] * k, sy = dy + part[i][1] * k;
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
    }
    ctx.globalAlpha = L.alpha == null ? 1 : L.alpha;
    ctx.fillStyle = col;
    // evenodd：洞也能挖对，不用去管环的绕向（外环顺时针、内环逆时针那条规矩
    // 各家数据源并不都守）
    ctx.fill('evenodd');
    ctx.globalAlpha = 1;
  }

  function paintLine(ctx, f, L, k, dx, dy, pal, zi) {
    const col = typeof L.color === 'function' ? L.color(f.props, pal) : pal[L.color];
    if (!col) return;
    const lw = styleValue(L.width, f.props, zi, pal);
    if (!(lw > 0)) return;

    const dash = typeof L.dash === 'function' ? L.dash(f.props) : L.dash;
    ctx.setLineDash(dash || []);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = col;
    ctx.lineWidth = lw;

    ctx.beginPath();
    let drew = false;
    for (let a = 0; a < f.geom.length; a++) {
      const part = f.geom[a];
      if (part.length < 2) continue;
      let lx = NaN, ly = NaN, moved = false;
      for (let i = 0; i < part.length; i++) {
        const sx = dx + part[i][0] * k, sy = dy + part[i][1] * k;
        if (!moved) { ctx.moveTo(sx, sy); moved = true; lx = sx; ly = sy; continue; }
        // 屏幕距离小于 0.6px 的点丢掉：一个 z16 瓦片能有几千个顶点，不抽稀会明显掉帧
        const ddx = sx - lx, ddy = sy - ly;
        const last = i === part.length - 1;
        if (!last && ddx * ddx + ddy * ddy < 0.36) continue;
        ctx.lineTo(sx, sy);
        lx = sx; ly = sy;
      }
      drew = true;
    }
    if (drew) ctx.stroke();
    ctx.setLineDash([]);
  }

  function collectPointLabel(cands, f, L, k, dx, dy, pal, zi) {
    const text = f.props[L.field];
    if (!text) return;
    const p = f.geom[0] && f.geom[0][0];
    if (!p) return;
    cands.push({
      text: String(text),
      x: dx + p[0] * k,
      y: dy + p[1] * k,
      size: styleValue(L.size, f.props, zi, pal),
      color: pal[L.color] || pal.label,
      bold: !!L.bold,
      prio: (L.prio || 0) + (f.props.rank ? Math.max(0, 12 - Number(f.props.rank)) : 0),
      angle: 0
    });
  }

  /** 沿线标注：挑最长的一段做基线，角度太陡就放弃（竖排的路名读不了） */
  function collectLineLabel(cands, f, L, k, dx, dy, pal, zi) {
    const text = f.props[L.field];
    if (!text) return;

    let best = null, bestLen = 0;
    for (let a = 0; a < f.geom.length; a++) {
      const part = f.geom[a];
      for (let i = 1; i < part.length; i++) {
        const x0 = dx + part[i - 1][0] * k, y0 = dy + part[i - 1][1] * k;
        const x1 = dx + part[i][0] * k, y1 = dy + part[i][1] * k;
        const d = (x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0);
        if (d > bestLen) { bestLen = d; best = [x0, y0, x1, y1]; }
      }
    }
    if (!best) return;

    let ang = Math.atan2(best[3] - best[1], best[2] - best[0]) / D2R;
    while (ang > 90) ang -= 180;
    while (ang < -90) ang += 180;
    if (Math.abs(ang) > 42) return;          // 太陡，横排字压上去谁也读不出来

    cands.push({
      text: String(text),
      x: (best[0] + best[2]) / 2,
      y: (best[1] + best[3]) / 2,
      size: styleValue(L.size, f.props, zi, pal),
      color: pal[L.color] || pal.label,
      bold: !!L.bold,
      prio: L.prio || 0,
      angle: ang
    });
  }

  function drawMap() {
    if (!mapCv) {
      mapCv = $('#mapCanvas');
      if (!mapCv) return;
      mapCtx = mapCv.getContext('2d');
      bindMapEvents();
    }
    const box = mapCv.parentElement;
    const w = box.clientWidth, h = box.clientHeight;
    if (!w || !h) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (mapCv.width !== Math.round(w * dpr) || mapCv.height !== Math.round(h * dpr)) {
      mapCv.width = Math.round(w * dpr);
      mapCv.height = Math.round(h * dpr);
    }
    const ctx = mapCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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
    const P = (lat, lon) => [
      w / 2 + mercX(lon, MAP.z) - cx0,
      h / 2 + mercY(lat, MAP.z) - cy0
    ];

    /* ---- 底层：矢量 / 栅格 或 网格 ---- */
    const hasR = pkRaster();
    const hasV = pkVector() && MVT_OK;
    let kind = MAP.layer;
    // 当前图层没数据就退到可用的那个，别让人对着空底图猜
    if (kind === 'raster' && !hasR) kind = hasV ? 'vector' : 'sketch';
    if (kind === 'vector' && !hasV) kind = hasR ? 'raster' : 'sketch';
    const tiling = kind !== 'sketch';

    if (kind === 'raster') {
      MAP.cov = drawTileLayer(ctx, w, h, T);
    } else if (kind === 'vector') {
      MAP.cov = drawVectorLayer(ctx, w, h);
    } else {
      MAP.cov = null;
      const step = niceStep(mpp * 72);
      const dLat = step / M_LAT;
      const dLon = step / mPerDegLon(MAP.cLat);
      const top = MAP.cLat + (h / 2) * mpp / M_LAT;      // 视野上边界纬度
      const bot = MAP.cLat - (h / 2) * mpp / M_LAT;
      const leftLon = MAP.cLon - (w / 2) * mpp / mPerDegLon(MAP.cLat);
      const rightLon = MAP.cLon + (w / 2) * mpp / mPerDegLon(MAP.cLat);

      ctx.strokeStyle = T.grid;
      ctx.lineWidth = 1;
      for (let la = Math.ceil(bot / dLat) * dLat; la <= top; la += dLat) {
        const py = Math.round(P(la, MAP.cLon)[1]) + .5;
        ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(w, py); ctx.stroke();
      }
      for (let lo = Math.ceil(leftLon / dLon) * dLon; lo <= rightLon; lo += dLon) {
        const px = Math.round(P(MAP.cLat, lo)[0]) + .5;
        ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, h); ctx.stroke();
      }
    }

    /* ---- 轨迹：贴了地图要加深色描边，否则亮绿压在浅色街道上看不清 ----
       描边固定用深色而不是跟随主题：瓦片底图基本都是浅色的（OSM 标准样式），
       浅色主题下如果按主题给白描边，等于没描。 */
    const haloCol = 'rgba(0,0,0,.55)';
    if (S.track.length > 1) {
      const stroke = () => {
        ctx.beginPath();
        for (let i = 0; i < S.track.length; i++) {
          const p = S.track[i];
          const xy = P(p.lat, p.lon);
          if (i === 0) ctx.moveTo(xy[0], xy[1]);
          else ctx.lineTo(xy[0], xy[1]);
        }
        ctx.stroke();
      };
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (tiling) {
        ctx.strokeStyle = haloCol;
        ctx.lineWidth = 6;
        stroke();
      }
      ctx.strokeStyle = T.track;
      ctx.lineWidth = 3;
      stroke();
    }

    /* ---- 起点 ---- */
    if (S.start) {
      const s = P(S.start.lat, S.start.lon);
      if (tiling) {
        ctx.strokeStyle = haloCol;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(s[0], s[1], 9, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.strokeStyle = T.start;
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(s[0], s[1], 9, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = T.start;
      ctx.beginPath(); ctx.arc(s[0], s[1], 4.5, 0, Math.PI * 2); ctx.fill();
      label(ctx, '起点', s[0], s[1] - 14, T, tiling);
    }

    /* ---- 当前位置 ---- */
    if (S.lat !== null) {
      const n = P(S.lat, S.lon);

      if (S.acc) {
        const r = Math.min(S.acc / mpp, Math.max(w, h));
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
      ctx.strokeStyle = tiling ? haloCol : T.bg;
      ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(n[0], n[1], 7, 0, Math.PI * 2); ctx.stroke();
    }

    /* ---- 没数据的提示：比画个空底图然后让人以为坏了强 ---- */
    const cov = MAP.cov;
    if (tiling && cov && cov.ok === 0 && cov.waiting === 0) {
      if (!PK.length) {
        hintCard(ctx, w, h, T, ['还没有离线包']);
      } else if (cov.verr) {
        hintCard(ctx, w, h, T, ['矢量瓦片解码失败', String(cov.verr).slice(0, 30)]);
      } else if (cov.zoomMiss > 0 && cov.zoomMiss >= cov.missing) {
        // 全都因为级别不够：说清楚该往哪调，别让人去重新下载
        const top = Math.max.apply(null, PK.map(p => p.maxz));
        hintCard(ctx, w, h, T, ['这一级没有瓦片', '缩小到 z' + top + ' 以内就有']);
      } else {
        hintCard(ctx, w, h, T, ['这里不在离线包范围内', '回下面「离线地图包」下载这一片']);
      }
    } else if (tiling && cov && cov.ok > 0 && cov.hitLayers === 0) {
      // 瓦片解出来了，但一个样式层都没命中：说明这个包用了别的图层命名体系。
      // 不把名字列出来，用户只会觉得"地图是空的"，而真正的原因是源换了个 schema。
      const names = (cov.layers || []).slice(0, 4).join('、') || '（空）';
      hintCard(ctx, w, h, T, ['矢量包读到了，但图层名不认识', names,
        '样式按 OpenMapTiles 命名编写']);
    }

    /* ---- 比例尺：做成浮在图上的一块圆角标签，压住轨迹和底图都读得清 ---- */
    const step = niceStep(mpp * 72);
    const barPx = step / mpp;
    const barLabel = step >= 1000 ? (step / 1000) + ' km' : step + ' m';
    ctx.font = '10px ui-monospace,Consolas,monospace';
    const barTextW = ctx.measureText(barLabel).width;
    const plateW = Math.max(barPx, barTextW) + 16;
    // 太窄时别让标签顶到左边框
    const plateX = 8, plateY = h - 36;
    ctx.fillStyle = T.plate;
    roundRect(ctx, plateX, plateY, plateW, 28, 8);
    ctx.fill();

    const barX = plateX + 8, barY = plateY + 19;
    ctx.strokeStyle = T.text;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(barX, barY); ctx.lineTo(barX + barPx, barY);
    ctx.moveTo(barX, barY - 4); ctx.lineTo(barX, barY + 4);
    ctx.moveTo(barX + barPx, barY - 4); ctx.lineTo(barX + barPx, barY + 4);
    ctx.stroke();
    ctx.fillStyle = T.text;
    ctx.textAlign = 'left';
    ctx.fillText(barLabel, barX, plateY + 12);

    /* ---- 指北：加圆底衬，压在亮色底图上也看得见 ---- */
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

    /* ---- 右下角：米/像素 + 瓦片级别 ---- */
    ctx.font = '10px ui-monospace,Consolas,monospace';
    ctx.textAlign = 'right';
    const tag = (mpp).toFixed(mpp < 10 ? 1 : 0) + ' m/px' +
      (tiling && cov ? ' · z' + cov.z : '');
    const tagW = ctx.measureText(tag).width + 14;
    ctx.fillStyle = T.plate;
    roundRect(ctx, w - 10 - tagW, h - 26, tagW, 18, 6);
    ctx.fill();
    ctx.fillStyle = T.text;
    ctx.fillText(tag, w - 12, h - 13);

    const fb = $('#mapFollow');
    if (fb) fb.classList.toggle('on', MAP.follow);
  }

  /** 图上居中的提示卡。宽度按最长一行的实测宽度算——写死会被中文顶出卡片 */
  function hintCard(ctx, w, h, T, lines) {
    ctx.font = '12.5px system-ui,sans-serif';
    ctx.textAlign = 'center';

    let need = 0;
    lines.forEach(s => { need = Math.max(need, ctx.measureText(s).width); });
    // 右边还有缩放按钮，别压上去
    const bw = Math.min(w - 96, need + 30);
    const lh = 21;
    const bh = lh * lines.length + 18;
    const bx = (w - bw) / 2, by = h / 2 - bh / 2 + 8;

    ctx.fillStyle = T.card;
    roundRect(ctx, bx, by, bw, bh, 10);
    ctx.fill();
    ctx.strokeStyle = T.cardLine;
    ctx.lineWidth = 1;
    roundRect(ctx, bx + .5, by + .5, bw - 1, bh - 1, 10);
    ctx.stroke();

    ctx.fillStyle = T.cardText;
    lines.forEach((str, i) => ctx.fillText(str, w / 2, by + 22 + i * lh));
  }

  /** 文字加底衬。贴瓦片时必须加，压在任何底色上都读得清；示意图里保持轻量不加 */
  function label(ctx, text, x, y, T, withHalo) {
    ctx.font = '10.5px system-ui,sans-serif';
    ctx.textAlign = 'center';
    if (withHalo) {
      const wd = ctx.measureText(text).width;
      ctx.fillStyle = T.halo;
      roundRect(ctx, x - wd / 2 - 3, y - 9, wd + 6, 13, 3);
      ctx.fill();
    }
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
   * 缩放。dz 是级别增量（不是倍数）——瓦片级别本来就是 log2 尺度，
   * 用增量算比用倍数好写，也不会在连点时累积浮点误差。
   * 给了锚点就保持锚点下的地面不动。
   */
  function mapZoom(dz, ax, ay) {
    const after = Math.max(Z_MIN, Math.min(Z_MAX, MAP.z + dz));
    if (Math.abs(after - MAP.z) < 1e-9) return;

    if (MAP.cLat === null) { MAP.z = after; drawMap(); return; }

    if (ax !== undefined && mapCv) {
      const box = mapCv.parentElement;
      const w = box.clientWidth, h = box.clientHeight;
      // 先记下锚点此刻对应的地面位置
      const gLat = invMercY(mercY(MAP.cLat, MAP.z) + (ay - h / 2), MAP.z);
      const gLon = invMercX(mercX(MAP.cLon, MAP.z) + (ax - w / 2), MAP.z);
      MAP.z = after;
      // 改完级别再反推中心，让那个点回到原处
      MAP.cLat = clampLat(invMercY(mercY(gLat, MAP.z) - (ay - h / 2), MAP.z));
      MAP.cLon = invMercX(mercX(gLon, MAP.z) - (ax - w / 2), MAP.z);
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
          const dz = Math.log2(d / MAP.pinch);
          MAP.z = Math.max(Z_MIN, Math.min(Z_MAX, MAP.z + dz));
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
      // 在 Mercator 像素域里移动再反算，比「纬度 × 每度米数」的近似准得多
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
  }

  /** 缩放到能把整段轨迹和起点都装进画面 */
  function fitMap() {
    if (!mapCv) return;
    const box = mapCv.parentElement;
    const w = box.clientWidth, h = box.clientHeight;
    if (!w || !h) return;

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

    MAP.cLat = clampLat((minLat + maxLat) / 2);
    MAP.cLon = (minLon + maxLon) / 2;

    // 在归一化世界坐标里算跨度，再反推该用哪一级
    const spanX = Math.abs((maxLon - minLon) / 360);
    const spanY = Math.abs(mercY(minLat, 0) - mercY(maxLat, 0)) / TILE_PX;
    const zx = spanX > 1e-12 ? Math.log2(w * 0.8 / (TILE_PX * spanX)) : Z_MAX;
    const zy = spanY > 1e-12 ? Math.log2(h * 0.8 / (TILE_PX * spanY)) : Z_MAX;

    // 只有单个点时也留个能看清街道的级别，别一下缩到 z19
    const fit = Math.min(zx, zy);
    MAP.z = Math.max(Z_MIN, Math.min(Z_MAX, isFinite(fit) ? fit : 16));
    MAP.follow = false;
    drawMap();
  }

  /**
   * 图层按钮：按 示意 → 栅格 → 矢量 循环，只列出真的有包的那几种。
   *
   * 做成一个循环按钮而不是下拉菜单，是因为这里最多三个选项，而地图上多一层
   * 弹出菜单会挡住底图本身——用户切图层的目的恰恰是想看清底图。
   */
  function mapLayers() {
    const out = ['sketch'];
    if (pkRaster()) out.push('raster');
    if (pkVector() && MVT_OK) out.push('vector');
    return out;
  }

  const LAYER_NAME = { sketch: '本机示意', raster: '栅格地图', vector: '矢量地图' };

  function updateMapChip() {
    const chip = $('#mapChip');
    if (!chip) return;
    const avail = mapLayers();
    const can = avail.length > 1;
    chip.disabled = !can;

    if (!can) {
      chip.textContent = '本机示意';
      chip.className = 'chip';
      chip.title = '还没有离线包';
      MAP.layer = 'sketch';
      return;
    }
    // 当前图层不可用（刚把最后一个包删了）就退到第一个可用图层
    if (avail.indexOf(MAP.layer) < 0) MAP.layer = avail[1];

    chip.textContent = LAYER_NAME[MAP.layer] || '本机示意';
    chip.className = 'chip' + (MAP.layer === 'sketch' ? '' : ' ok');
    chip.title = '点击切换底图（' + avail.map(k => LAYER_NAME[k]).join(' / ') + '）';
  }

  const mapIn = $('#mapIn'), mapOut = $('#mapOut'), mapFollow = $('#mapFollow'), mapFit = $('#mapFit');
  const mapChipBtn = $('#mapChip');
  const ZOOM_STEP = Math.log2(1.6);
  if (mapIn) mapIn.addEventListener('click', () => mapZoom(ZOOM_STEP));
  if (mapOut) mapOut.addEventListener('click', () => mapZoom(-ZOOM_STEP));
  if (mapFit) mapFit.addEventListener('click', fitMap);
  if (mapFollow) mapFollow.addEventListener('click', () => {
    MAP.follow = true;
    drawMap();
  });
  if (mapChipBtn) {
    mapChipBtn.addEventListener('click', () => {
      if (mapChipBtn.disabled) {
        toast('先在下面「离线地图包」里下载一片区域');
        return;
      }
      const avail = mapLayers();
      const i = avail.indexOf(MAP.layer);
      MAP.layer = avail[(i + 1) % avail.length];
      updateMapChip();
      drawMap();
      if (MAP.layer !== 'sketch' && MAP.cLat !== null) {
        // 视野里确实没有数据时，明确说一句，别让人对着空底图猜
        const c = MAP.cov;
        if (c && c.ok === 0 && c.waiting === 0) toast('这一片还没下载离线包');
      }
    });
  }

  /* 给测试留的探针：不参与界面逻辑，只暴露纯计算，方便断言投影与瓦片范围 */
  window.__mapProbe = {
    mercX, mercY, invMercX, invMercY, metersPerPx, tileBBox, fit: fitMap,
    state: () => ({
      z: MAP.z, cLat: MAP.cLat, cLon: MAP.cLon, layer: MAP.layer,
      tiles: MAP.tiles.slice(), cov: MAP.cov, packs: PK.slice()
    }),
    setView: (lat, lon, z) => {
      MAP.cLat = lat; MAP.cLon = lon; MAP.z = z; MAP.follow = false; drawMap();
    },
    zoom: mapZoom,

    /* 样式引擎的纯函数，给单元测试用：表达式求值、逐级插值、标注避让 */
    styleMatch: vMatch,
    zoomStops,
    roadWidth,
    placeLabels: (cands, w, h) => placeLabels(cands, w, h, (t, s) => t.length * s * 0.62),
    layers: mapLayers,
    setLayer: (k) => { MAP.layer = k; updateMapChip(); drawMap(); },
    clearTiles: mapClearTiles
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

  /* ================= 离线地图包（MBTiles） =================
     下载由原生做：网页只负责「要多大的范围」和「把进度画出来」。
     瓦片数学全部在 TileMath.java 里，这里不重复实现，避免两边算出不同的张数。

     两种格式，各自要自己的瓦片源：
       png —— 栅格图片，老牌做法，任何看图的软件都能开；体积小，放大就是糊的
       pbf —— 矢量数据，客户端自己配色和排字，任何级别都清晰；体积约 2.5 倍 */
  const OFF_URL = {
    png: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    pbf: 'https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'
  };

  const OFF = {
    km: 5, zMin: 13, zMax: 16,
    format: 'png',
    url: { png: OFF_URL.png, pbf: OFF_URL.pbf },
    plan: null,
    timer: null,
    running: false
  };

  const offSupported = () => IN_APP && typeof APP.tilePlan === 'function';

  /** 瓦片源地址够不够用：必须 http(s)，且带 {z}{x}{y} 三件套 */
  function offUrlOk() {
    const el = $('#offUrl');
    if (!el) return false;
    const u = (el.value || '').trim();
    if (!/^https?:\/\//i.test(u)) return false;
    return u.indexOf('{z}') >= 0 && u.indexOf('{x}') >= 0 &&
      (u.indexOf('{y}') >= 0 || u.indexOf('{-y}') >= 0);
  }

  function fmtBytes(b) {
    if (!b || b < 0) return '0 B';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(0) + ' KB';
    if (b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
    return (b / 1073741824).toFixed(2) + ' GB';
  }

  function fmtDur(sec) {
    sec = Math.max(0, Math.round(sec));
    if (sec < 60) return sec + ' 秒';
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ' 分' + (s ? ' ' + s + ' 秒' : '');
  }

  /** 用哪个点当圆心：当前定位 > 已设起点 > 上次位置 */
  function offAnchor() {
    if (S.lat !== null && S.lon !== null) return { lat: S.lat, lon: S.lon, src: '当前位置' };
    if (S.start) return { lat: S.start.lat, lon: S.start.lon, src: '起点' };
    const last = store.get('lastPos', null);
    if (last && typeof last.lat === 'number') {
      return { lat: last.lat, lon: last.lon, src: '上次位置' };
    }
    return null;
  }

  function offRefreshPlan() {
    if (!offSupported()) return;
    const est = $('#offEstimate');
    if (!est) return;
    const a = offAnchor();
    if (!a) {
      OFF.plan = null;
      est.innerHTML = '还没有坐标。先到「现在」页点<b>开始定位</b>，或在「返回」页设一个起点。';
      $('#btnOffline').disabled = true;
      return;
    }
    const raw = call('tilePlan', a.lat, a.lon, OFF.km, OFF.zMin, OFF.zMax, OFF.format);
    let p = null;
    try { p = raw ? JSON.parse(raw) : null; } catch (e) { p = null; }
    if (!p || !p.ok) {
      OFF.plan = null;
      est.textContent = '无法计算范围';
      $('#btnOffline').disabled = true;
      return;
    }
    OFF.plan = p;

    const vec = OFF.format === 'pbf';
    const lv = (p.levels || []).map(l => 'z' + l.z + '×' + l.n).join(' · ');
    let html = '<b>' + p.tiles.toLocaleString() + '</b> 张瓦片 · 约 <b>' + fmtBytes(p.bytes) +
      '</b> · 预计 ' + fmtDur(p.seconds) +
      '<br><span class="hint" style="padding:0">' + a.src + ' ' + OFF.km + ' km 半径 · z' +
      OFF.zMin + '–' + OFF.zMax + ' · ' + (vec ? '矢量' : '栅格') + ' · ' + lv + '</span>';

    if (p.over) {
      html += '<br><span style="color:var(--danger)">超过单包上限 ' +
        p.limit.toLocaleString() + ' 张，请缩小半径或降低级别。</span>';
    }
    if (!offUrlOk()) {
      html += '<br><span style="color:var(--danger)">下面「高级」里的瓦片源地址不完整，' +
        '需要 http(s) 开头并含 {z} {x} {y}。</span>';
    }
    est.innerHTML = html;
    $('#btnOffline').disabled = !!p.over || OFF.running || !offUrlOk();
  }

  function offRenderPacks(list) {
    const box = $('#offPacks');
    if (!box) return;
    // 地图的瓦片来源就是这份列表，每次刷新都要同步，否则下完还得重启 App 才看得见
    mapSetPacks(list);
    if (!list || !list.length) {
      box.innerHTML = '<p class="hint" style="padding:12px 0 0">本机还没有离线包。</p>';
      const chip = $('#offChip');
      if (chip) { chip.textContent = '无离线包'; chip.className = 'chip'; }
      return;
    }
    let total = 0;
    box.innerHTML = list.map(p => {
      total += p.diskBytes || 0;
      const when = p.mtime ? new Date(p.mtime) : null;
      const stamp = when
        ? (when.getMonth() + 1) + '-' + String(when.getDate()).padStart(2, '0') + ' ' +
          String(when.getHours()).padStart(2, '0') + ':' + String(when.getMinutes()).padStart(2, '0')
        : '';
      const meta = p.ok
        ? (p.format === 'pbf' ? '矢量' : '栅格') + ' · ' +
          p.tiles.toLocaleString() + ' 张 · z' + p.minz + '–' + p.maxz + ' · ' +
          fmtBytes(p.diskBytes) + ' · ' + stamp
        : (p.error || '包损坏');
      return '<div class="packitem' + (p.ok ? '' : ' bad') + '">' +
        '<div class="pi-main"><b>' + (p.title || p.name) + '</b><small>' + meta + '</small></div>' +
        '<button class="del" data-del="' + p.name + '" aria-label="删除这个包">✕</button>' +
        '</div>';
    }).join('');

    $$('#offPacks .del').forEach(b => {
      b.addEventListener('click', () => {
        const name = b.getAttribute('data-del');
        if (!window.confirm('删除离线包「' + name + '」？删除后需要重新下载。')) return;
        const r = call('tileDelete', name);
        if (r === 'ok') {
          mapClearTiles();
          toast('已删除');
          offLoadPacks();
        }
        else toast('删除失败：' + r);
      });
    });

    const chip = $('#offChip');
    if (chip) {
      chip.textContent = list.length + ' 个包 · ' + fmtBytes(total);
      chip.className = 'chip ok';
    }
  }

  function offLoadPacks() {
    if (!offSupported()) return;
    const raw = call('tilePacks');
    let list = null;
    try { list = raw ? JSON.parse(raw) : null; } catch (e) { list = null; }
    offRenderPacks(list || []);
  }

  function offSetRunning(on) {
    OFF.running = on;
    $('#btnOffline').hidden = on;
    $('#btnOffCancel').hidden = !on;
    $('#offProg').hidden = !on;
    if (!on) $('#btnOffline').disabled = !!(OFF.plan && OFF.plan.over);
  }

  function offApplyState(st) {
    if (!st) return;
    const pct = st.total > 0 ? Math.round(st.done / st.total * 100) : 0;
    const bar = $('#offBar');
    bar.style.width = pct + '%';

    const chip = $('#offChip');
    if (chip && st.state === 'running') {
      chip.textContent = pct + '% · ' + st.done + '/' + st.total;
      chip.className = 'chip';
    }

    const speed = st.elapsed > 0 ? st.done / st.elapsed : 0;
    const left = speed > 0 ? (st.total - st.done) / speed : 0;
    let line = pct + '% · ' + st.done + ' / ' + st.total + ' 张 · ' + fmtBytes(st.bytes);
    if (st.failed) line += ' · 失败 ' + st.failed;
    if (st.state === 'running') {
      line += speed > 0 ? ' · 剩约 ' + fmtDur(left) : '';
    } else {
      line = (st.msg || '结束') + '（' + st.done + ' 张，' + fmtBytes(st.bytes) + '）';
    }
    if (st.state !== 'running' && st.verify === false) line += ' · 自检未通过';
    $('#offProgText').textContent = line;

    if (st.state !== 'running') {
      offStopPolling();
      offSetRunning(false);
      offRefreshPlan();
      offLoadPacks();
      if (st.state === 'done' && st.verify) toast('离线包已就绪');
      else if (st.state === 'error') toast(st.msg || '下载失败');
    }
  }

  function offPollOnce() {
    const raw = call('tileState');
    let st = null;
    try { st = raw ? JSON.parse(raw) : null; } catch (e) { st = null; }
    if (!st) { offStopPolling(); return; }
    offApplyState(st);
  }

  function offStartPolling() {
    if (OFF.timer) return;
    OFF.timer = setInterval(offPollOnce, 900);
  }

  function offStopPolling() {
    if (OFF.timer) { clearInterval(OFF.timer); OFF.timer = null; }
  }

  function offStart() {
    const a = offAnchor();
    if (!a) { toast('先定位或用起点'); return; }
    if (!OFF.plan) { offRefreshPlan(); return; }
    if (OFF.plan.over) { toast('范围太大，先缩小'); return; }
    if (!offUrlOk()) { toast('瓦片源地址不完整'); return; }

    const url = ($('#offUrl').value || '').trim();
    const vec = OFF.format === 'pbf';
    const title = a.src + ' ' + OFF.km + 'km z' + OFF.zMin + '-' + OFF.zMax +
      (vec ? ' 矢量' : '');
    const r = call('tileStart', a.lat, a.lon, OFF.km, OFF.zMin, OFF.zMax, title, url, OFF.format);

    if (r === 'ok') {
      offSetRunning(true);
      $('#offBar').style.width = '0%';
      $('#offProgText').textContent = '正在连接瓦片源…';
      offStartPolling();
      return;
    }
    const why = {
      busy: '已经有一个下载任务在跑',
      too_many: '瓦片太多，超过单包上限',
      bad_url: '瓦片源地址不对，必须是 http(s) 且含 {z} {x} {y}',
      empty: '这个范围里没有瓦片',
      no_ctx: '原生模块未初始化，请重装应用',
      bad_zoom: '缩放级别不合法'
    }[r];
    toast(why || ('启动失败：' + r));
  }

  function initOffline() {
    if (!offSupported()) {
      $('#offChip').textContent = '仅 App';
      $('#offNa').hidden = false;
      return;
    }
    $('#offMain').hidden = false;

    // 记住上次的选择
    const saved = store.get('offPref', null);
    if (saved) {
      if (saved.km) OFF.km = saved.km;
      if (saved.zMin && saved.zMax) { OFF.zMin = saved.zMin; OFF.zMax = saved.zMax; }
      if (saved.format === 'pbf' || saved.format === 'png') OFF.format = saved.format;
      if (saved.url && typeof saved.url === 'object') {
        if (typeof saved.url.png === 'string' && saved.url.png) OFF.url.png = saved.url.png;
        if (typeof saved.url.pbf === 'string' && saved.url.pbf) OFF.url.pbf = saved.url.pbf;
      }
    }

    /**
     * 切格式。两种格式的瓦片源根本不是一回事（.png 和 .pbf），所以要各存一份地址，
     * 不是把同一个地址改个后缀——真那么干的人不少，结果两边都下不下来。
     */
    function applyFormat(fmt) {
      OFF.format = fmt;
      $$('#offFormat .chip-btn').forEach(o => o.classList.toggle('on', o.dataset.fmt === fmt));

      const vec = fmt === 'pbf';
      const note = $('#offFmtNote');
      if (note) {
        note.hidden = !vec;
        if (vec) {
          note.innerHTML = '矢量包体积约为栅格的 <b>2.5 倍</b>，换来的是任意级别都不糊，' +
            '而且有路名和地名。<br>默认源 OpenFreeMap 免费、无需密钥，请勿大范围抓取。';
        }
      }
      const uh = $('#offUrlHint');
      if (uh) {
        uh.innerHTML = vec
          ? '矢量瓦片是 <b>.pbf</b> 结尾的地址模板，支持 <b>{z}</b> <b>{x}</b> <b>{y}</b>。<br>' +
            '源需要按 OpenMapTiles 命名（water / transportation / place …）；自建可用 tileserver-gl 或 tilemaker。'
          : '支持 <b>{z}</b> <b>{x}</b> <b>{y}</b> 与 <b>{−y}</b>（TMS 行号）。<br>' +
            '默认走 OpenStreetMap 公共瓦片服务，由志愿者出资维护，只适合小范围、低频使用。' +
            '要下大片区域请换成自建或商业瓦片源，否则可能被限流甚至封禁。';
      }
      const el = $('#offUrl');
      if (el) el.value = OFF.url[fmt] || '';
    }

    applyFormat(OFF.format);

    $$('#offFormat .chip-btn').forEach(b => {
      b.addEventListener('click', () => {
        if (OFF.running) return;
        // 先把当前格式手改过的地址存回去，否则切走再切回来就丢了
        OFF.url[OFF.format] = ($('#offUrl').value || '').trim();
        applyFormat(b.dataset.fmt);
        savePref();
        offRefreshPlan();
      });
    });

    $$('#offRadius .chip-btn').forEach(b => {
      b.classList.toggle('on', +b.dataset.km === OFF.km);
      b.addEventListener('click', () => {
        if (OFF.running) return;
        OFF.km = +b.dataset.km;
        $$('#offRadius .chip-btn').forEach(o => o.classList.toggle('on', o === b));
        savePref();
        offRefreshPlan();
      });
    });

    $$('#offZoom .chip-btn').forEach(b => {
      const [a, z] = b.dataset.z.split(',').map(Number);
      b.classList.toggle('on', a === OFF.zMin && z === OFF.zMax);
      b.addEventListener('click', () => {
        if (OFF.running) return;
        OFF.zMin = a; OFF.zMax = z;
        $$('#offZoom .chip-btn').forEach(o => o.classList.toggle('on', o === b));
        savePref();
        offRefreshPlan();
      });
    });

    $('#offUrl').addEventListener('change', () => {
      OFF.url[OFF.format] = ($('#offUrl').value || '').trim();
      savePref();
      offRefreshPlan();
    });

    function savePref() {
      store.set('offPref', {
        km: OFF.km, zMin: OFF.zMin, zMax: OFF.zMax,
        format: OFF.format,
        url: { png: OFF.url.png, pbf: OFF.url.pbf }
      });
    }

    $('#btnOffline').addEventListener('click', offStart);
    $('#btnOffCancel').addEventListener('click', () => {
      call('tileCancel');
      $('#offProgText').textContent = '正在停止…';
    });
    $('#btnOffRefresh').addEventListener('click', () => {
      offLoadPacks();
      offRefreshPlan();
      toast('已刷新');
    });

    const info = call('tileInfo');
    if (info) {
      try {
        const d = JSON.parse(info);
        $('#offDir').textContent = d.dir || '—';
        $('#offDir').title = '已占用 ' + (d.usedText || '0 B');
      } catch (e) { /* 忽略 */ }
    }

    offLoadPacks();
    offRefreshPlan();

    // 进来时可能正有一个后台任务在跑（用户切走过）
    const st = call('tileState');
    try {
      const s = st ? JSON.parse(st) : null;
      if (s && s.state === 'running') {
        offSetRunning(true);
        offApplyState(s);
        offStartPolling();
      }
    } catch (e) { /* 忽略 */ }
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
    initOffline();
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
