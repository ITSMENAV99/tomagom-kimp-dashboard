/* 토마곰 김프 대시보드 — 화면 로직 (바닐라 JS, 외부 라이브러리 없음) */
'use strict';
(() => {
  const { $, $$, EX, EXS, esc, ok, fKRW, fFix, fUSD, fPct, fPctU, fSigned, fWon, fMan, fVol, fUsdVol, fNum, fCountdown, fTime, fDT, sgn, axisPct, axisNum, cssVar, parseNum, mean, quant, movAvg, bisect, alignTo, api, lineChart, legend } = window.TG;
  const FUT_UNIT = 10000;
  // 달러선물 가격 출처: 실시간(한국투자증권) / 추정(현물+베이시스) / 20분 지연 / 장 마감
  const FSRC = { rt: '실시간', est: '추정', delayed: '20분 전', close: '마감' };

  // ───────── 기기별 화면 설정 (localStorage) ─────────
  const PREF_KEY = 'tomagom.prefs.v2';
  const safeJSON = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
  const v1 = safeJSON(localStorage.getItem('tomagom.prefs.v1')) || {};
  const carry = {};
  ['dom', 'ovs', 'basis', 'onlyHedge', 'hideWarn', 'onlyFav', 'minVol', 'sortKey', 'sortDir', 'sound', 'volume', 'amount', 'sel'].forEach((k) => { if (k in v1) carry[k] = v1[k]; });
  const prefs = Object.assign({
    dom: null, ovs: null, basis: 'tether', onlyHedge: true, hideWarn: false, onlyFav: false, minVol: 1e9,
    sortKey: 'dv', sortDir: -1, theme: 'light', sound: false, volume: 0.6, amount: null, sel: 'BTC',
    hcRange: '365', hcBasis: 'fx', fxRange: '1d', dRange: '1d', tfSide: 'long', tfN: 1, tfDom: 'upbit', tfDelta: 3,
  }, carry, safeJSON(localStorage.getItem(PREF_KEY)) || {});
  const savePrefs = () => localStorage.setItem(PREF_KEY, JSON.stringify(prefs));

  // ───────── 상태 ─────────
  const S = {
    settings: null, info: null, snap: null, rows: [], byCoin: new Map(), view: [], lastMsg: 0, es: null,
    prev: new Map(), hover: false, lastSort: 0, pool: [], cols: [], colKey: '', staleLevel: 0,
    events: [], posLive: [], hist: null, hs: null, route: '', drawerOpen: false,
    depth: null, sim: null, intra: null, compare: null, btcDepth: null, hInt: null, fxs: {}, lastLists: 0, posHover: false,
    disconnectedAt: 0,
  };
  const isMobile = () => window.innerWidth < 768;
  const fees = () => (S.settings && S.settings.fees) || { upbit: 0.05, bithumb: 0.04, binance: 0.05, bybit: 0.055, okx: 0.05, krxfut: 0.003 };
  const favs = () => new Set((S.settings && S.settings.favorites) || []);
  const amount = () => prefs.amount ?? S.settings?.amount ?? 1e7;
  async function saveSettings(patch, msg = '저장됨') {
    S.settings = await api('/api/settings', patch);
    if (msg) toast({ level: 'ok', title: msg, ttl: 2000 });
    scheduleRender(true);
  }
  const pctLabel = (p) => (p == null ? '' : p >= 50 ? `상위 ${Math.max(1, Math.round(100 - p))}%` : `하위 ${Math.max(1, Math.round(p))}%`);

  // ════════════════════ 코인 표 ════════════════════
  const COLS = [
    { k: 'fav', t: '', w: 30, cls: 'c-fav', nosort: true },
    { k: 's', t: '코인', w: 140, fr: 1.4, cls: 'l c-coin' },
    { k: 'st', t: '상태', w: 120, cls: 'c-st', nosort: true, tip: '유의·주의 / 입출금 중단(빗썸) / 매핑 의심 / 입출금 막힘 의심(다른 코인보다 3%p↑) / 업비트·빗썸 김프 차 2%p↑ / 헷지 불가' },
    { k: 'kin', t: '진입김프', w: 98, cls: 'c-k', tip: '국내 매도1호가로 사고 해외 매수1호가에 숏 칠 때의 김프 (최우선 호가). 금액을 넣은 실제 체결 김프는 코인을 눌러 확인' },
    { k: 'kout', t: '탈출김프', w: 98, cls: 'c-k', tip: '국내 매수1호가에 팔고 해외 매도1호가로 숏을 정리할 때의 김프 (최우선 호가)' },
    { k: 'gap', t: '왕복갭', w: 72, tip: '진입김프 − 탈출김프 (%p). 들어갔다 바로 나오면 잃는 양쪽 호가 스프레드' },
    { k: 'klast', t: '체결김프', w: 84, tip: '방금 체결된 가격 기준 김프 (참고용 — 실제 주문은 호가로 체결됩니다)' },
    { k: 'T', t: '테더값', w: 92, tip: '국내가 ÷ 해외가 (원/USDT). 김프매매 손익은 진입·탈출 테더값의 차이로 정해집니다' },
    { k: 'fday', t: '펀딩', w: 112, tip: '해외 무기한 선물의 예상 펀딩비(회당)와 정산 주기. + 면 숏이 받음, − 면 숏이 냄.\n정렬은 하루 환산값 기준 (1h·4h·8h 주기 차이 보정)' },
    { k: 'nf', t: '정산까지', w: 78, tip: '다음 펀딩 정산까지 남은 시간' },
    { k: 'dv', t: '거래대금', w: 84, tip: '국내 거래소 24시간 거래대금' },
    { k: 'dp', t: '국내가', w: 110, tip: '국내 최근 체결가 (원)' },
    { k: 'okrw', t: '해외가(원)', w: 110, tip: '해외 선물 최근 체결가 × 기준(테더 또는 환율)' },
  ];
  const DROP_ORDER = ['okrw', 'T', 'klast', 'gap', 'dp', 'nf', 'st'];
  const MOBILE_COLS = ['s', 'kin', 'kout', 'fday'];

  function computeCols() {
    let cols;
    if (isMobile()) cols = COLS.filter((c) => MOBILE_COLS.includes(c.k));
    else {
      const avail = ($('#tbl').clientWidth || 1100) - 32;
      cols = COLS.slice();
      const width = () => cols.reduce((a, c) => a + c.w + 10, 0);
      for (const k of DROP_ORDER) { if (width() <= avail) break; cols = cols.filter((c) => c.k !== k); }
    }
    const key = cols.map((c) => c.k).join(',') + (isMobile() ? 'm' : '');
    if (key === S.colKey) return false;
    S.colKey = key;
    S.cols = cols;
    const tpl = cols.map((c) => (c.fr ? `minmax(${c.w}px,${c.fr}fr)` : isMobile() && c.k !== 's' ? `minmax(${c.w - 20}px,1fr)` : `${c.w}px`)).join(' ');
    const tbl = $('#tbl');
    tbl.style.setProperty('--cols', tpl);
    tbl.style.setProperty('--tbl-min', isMobile() ? '0px' : cols.reduce((a, c) => a + c.w + 10, 0) + 'px');
    renderHead();
    $('#rows').innerHTML = '';
    S.pool = [];
    return true;
  }
  function renderHead() {
    $('#thead').innerHTML = S.cols.map((c) => {
      const sorted = prefs.sortKey === c.k;
      const ar = sorted ? `<span class="ar">${prefs.sortDir < 0 ? '▼' : '▲'}</span>` : '';
      const cls = ['th', c.cls && c.cls.includes('l') ? 'l' : '', c.nosort ? 'c' : '', sorted ? 'sorted' : ''].join(' ');
      return `<div class="${cls}" data-k="${c.k}" ${c.tip ? `data-tip="${esc(c.tip)}"` : ''}>${esc(c.t)}${ar}</div>`;
    }).join('');
  }

  function buildRows(snap) {
    const idx = {};
    snap.cols.forEach((c, i) => (idx[c] = i));
    const base = prefs.basis === 'fx' ? snap.fx && snap.fx.p : snap.U;
    const out = [], map = new Map();
    for (const a of snap.rows) {
      const g = (k) => a[idx[k]];
      const r = {
        s: g('s'), n: g('n'), dp: g('dp'), db: g('db'), da: g('da'), dv: g('dv'), dc: g('dc'), warn: g('warn'),
        cau: g('cau') || [], dep: g('dep'), wd: g('wd'), op: g('op'), ob: g('ob'), oa: g('oa'), ov: g('ov'),
        fr: g('fr'), nf: g('nf'), fi: g('fi'), m: g('m'), sym: g('sym'), kt: g('kt'), flags: g('flags') || [],
      };
      r.hedge = r.op != null;
      r.bad = r.flags.includes('bad');
      if (r.hedge && !r.bad) {
        if (r.dp && r.op) r.T = r.dp / r.op;
        if (r.da && r.ob) r.Tin = r.da / r.ob;
        if (r.db && r.oa) r.Tout = r.db / r.oa;
        if (base) {
          r.kin = r.Tin ? r.Tin / base - 1 : null;
          r.kout = r.Tout ? r.Tout / base - 1 : null;
          r.klast = r.T ? r.T / base - 1 : null;
          r.gap = r.kin != null && r.kout != null ? r.kin - r.kout : null;
          r.okrw = r.op * base;
        }
      }
      r.fday = r.fr != null ? (r.fr * 24) / (r.fi || 8) : null;
      r.risky = !!(r.warn || r.cau.length || r.dep === false || r.wd === false || r.bad || r.flags.some((f) => f === 'map' || f === 'sus' || f === 'div'));
      out.push(r);
      map.set(r.s, r);
    }
    S.rows = out;
    S.byCoin = map;
  }

  function badges(r, max = 2) {
    const b = [];
    if (r.bad) b.push(['danger', '다른코인?', '국내·해외 가격이 50% 넘게 달라 같은 코인이 아닐 가능성이 큽니다. 김프를 숨깁니다.']);
    if (r.warn) b.push(['danger', '유의', '투자유의 종목 — 거래지원 종료 가능성. 신규 진입 금지 권장']);
    if (r.dep === false || r.wd === false) b.push(['danger', r.dep === false && r.wd === false ? '입출금중단' : r.dep === false ? '입금중단' : '출금중단', '빗썸 입출금 상태 기준. 김프가 정상으로 돌아오지 않을 수 있습니다']);
    if (r.flags.includes('map')) b.push(['warn', '매핑?', '국내·해외 가격 차이가 10%를 넘습니다. 같은 코인인지(티커 동명이종) 확인하세요. 알림에서 제외됩니다']);
    if (r.flags.includes('sus')) b.push(['warn', '입출금?', '다른 코인보다 김프가 3%p 이상 높습니다. 입출금이 막혔을 가능성 (업비트는 공개 API가 없어 추정)']);
    if (r.flags.includes('div')) b.push(['warn', '거래소차', '업비트·빗썸 김프가 2%p 넘게 다릅니다']);
    if (r.cau.length) b.push(['warn', '주의', '투자주의: ' + r.cau.join(', ')]);
    if (r.fday != null && r.fday <= -0.0003) b.push(['info', r.fday <= -0.001 ? '펀딩−−' : '펀딩−', `숏이 펀딩비를 냅니다 (하루 ${fPctU(r.fday, 3)})`]);
    if (!r.hedge) b.push(['mute', '헷지불가', '선택한 해외 거래소에 USDT 무기한 선물이 없습니다']);
    const one = ([c, t, tip]) => `<span class="bd ${c}" data-tip="${esc(tip)}">${t}</span>`;
    if (max == null || b.length <= max) return b.map(one).join('');
    const rest = b.slice(max - 1);
    return b.slice(0, max - 1).map(one).join('') + `<span class="bd mute" data-tip="${esc(rest.map((x) => x[1] + ': ' + x[2]).join('\n'))}">+${rest.length}</span>`;
  }

  function resort() {
    const q = ($('#search').value || '').trim().toLowerCase();
    const fv = favs();
    const minVol = Number(prefs.minVol) || 0;
    let v = S.rows.filter((r) => {
      if (q) return r.s.toLowerCase().includes(q) || (r.n || '').toLowerCase().includes(q);
      if (prefs.onlyFav && !fv.has(r.s)) return false;
      if (prefs.onlyHedge && !r.hedge) return false;
      if (prefs.hideWarn && r.risky) return false;
      if (minVol && (r.dv || 0) < minVol && !fv.has(r.s)) return false;
      return true;
    });
    const k = prefs.sortKey, dir = prefs.sortDir;
    v.sort((a, b) => {
      const va = a[k], vb = b[k];
      const na = va == null, nb = vb == null;
      if (na || nb) return na && nb ? (b.dv || 0) - (a.dv || 0) : na ? 1 : -1;
      if (typeof va === 'string') return va.localeCompare(vb) * dir;
      return va === vb ? (b.dv || 0) - (a.dv || 0) : (va - vb) * dir;
    });
    if (!prefs.onlyFav && !q) v = [...v.filter((r) => fv.has(r.s)), ...v.filter((r) => !fv.has(r.s))];
    S.view = v.map((r) => r.s);
    S.lastSort = Date.now();
    $('#rowCount').textContent = `${S.view.length} / ${S.rows.length}종목`;
  }

  let rafPending = false, forceNext = false;
  function scheduleRender(force) {
    if (force) forceNext = true;
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; const f = forceNext; forceNext = false; if (S.route === 'coins') renderTable(f); });
  }
  const rowH = () => parseFloat(getComputedStyle($('#tbl')).getPropertyValue('--row-h')) || 46;

  function exitTargets() {
    const m = new Map();
    for (const x of S.posLive) {
      const p = x.p;
      if (p.kind !== 'tf' && p.dom === prefs.dom && p.ovs === prefs.ovs && x.live && x.live.Te) m.set(p.coin, { Te: x.live.Te, tgt: (x.live.target ?? S.settings?.target_pct ?? 0.5) / 100 });
    }
    return m;
  }
  function renderTable(force) {
    const tbl = $('#tbl');
    if (computeCols()) force = true;
    const rh = rowH(), n = S.view.length;
    $('#tbody').style.height = n * rh + 'px';
    $('#tblEmpty').hidden = n > 0 || !S.snap;
    const top = Math.max(0, tbl.scrollTop - 40);
    const first = Math.max(0, Math.floor(top / rh) - 6);
    const last = Math.min(n, Math.ceil((top + tbl.clientHeight) / rh) + 6);
    const rowsEl = $('#rows');
    rowsEl.style.transform = `translateY(${first * rh}px)`;
    const need = last - first;
    while (S.pool.length < need) {
      const el = document.createElement('div');
      el.className = 'row';
      el.innerHTML = S.cols.map((c) => `<div class="c ${c.cls || ''}"></div>`).join('');
      el._cache = [];
      rowsEl.appendChild(el);
      S.pool.push(el);
    }
    for (let i = need; i < S.pool.length; i++) S.pool[i].hidden = true;
    const ctx = { fav: favs(), exits: exitTargets(), now: Date.now(), entryMark: (S.settings?.entry_mark ?? -0.3) / 100, flashOk: n < 2000 };
    for (let i = 0; i < need; i++) {
      const el = S.pool[i];
      el.hidden = false;
      const r = S.byCoin.get(S.view[first + i]);
      if (r) fillRow(el, r, ctx, force);
    }
  }
  function cellOf(r, c, ctx) {
    const stale = S.staleLevel >= 2;
    switch (c.k) {
      case 'fav': return [ctx.fav.has(r.s) ? '★' : '☆', 'c c-fav' + (ctx.fav.has(r.s) ? ' on' : '')];
      case 's': return [`<b>${esc(r.s)}</b><span>${esc(r.n)}${isMobile() ? ' · ' + fVol(r.dv) : ''}</span>`, 'c l c-coin'];
      case 'st': return [badges(r, 2), 'c c-st'];
      case 'kin': case 'kout': case 'klast': {
        const v = r[c.k];
        if (stale || v == null) return ['—', 'c c-k flat'];
        let cls = 'c c-k ' + sgn(v);
        let html = fPct(v);
        if (c.k === 'kin' && prefs.basis === 'tether' && v <= ctx.entryMark && !r.risky) { cls += ' entry'; html = `<span>${html}</span>`; }
        if (c.k === 'kout') { const t = ctx.exits.get(r.s); if (t && r.Tout && r.Tout / t.Te - 1 >= t.tgt) { cls += ' exit'; html = `<span>${html}</span>`; } }
        if (c.k === 'klast') cls = 'c ' + sgn(v);
        return [html, cls];
      }
      case 'gap': return [r.gap == null || stale ? '—' : (r.gap * 100).toFixed(2), 'c muted'];
      case 'T': return [r.T == null || stale ? '—' : fFix(r.T, 2), 'c'];
      case 'fday': return r.fr == null ? ['—', 'c flat'] : [`${fPct(r.fr, 4)}<span class="tag">${Math.round(r.fi || 8)}h</span>`, 'c ' + sgn(r.fr, 0)];
      case 'nf': return [r.nf ? fCountdown(r.nf - ctx.now) : '—', 'c muted'];
      case 'dv': return [fVol(r.dv), 'c'];
      case 'dp': return [fKRW(r.dp), 'c ' + sgn(r.dc, 0)];
      case 'okrw': return [r.okrw == null ? '—' : fKRW(r.okrw, r.dp), 'c'];
    }
    return ['', 'c'];
  }
  const FLASH_TH = { kin: 0.0005, kout: 0.0005, dp: 0, okrw: 0 };
  function fillRow(el, r, ctx, force) {
    const same = el.dataset.coin === r.s;
    if (!same) { el.dataset.coin = r.s; el._cache = []; }
    el.classList.toggle('sel', r.s === prefs.sel && S.drawerOpen);
    el.classList.toggle('dim', r.bad);
    const prev = S.prev.get(r.s) || {};
    const kids = el.children;
    S.cols.forEach((c, i) => {
      const [html, cls] = cellOf(r, c, ctx);
      const cell = kids[i];
      if (!cell) return;
      if (force || el._cache[i] !== html) { cell.innerHTML = html; el._cache[i] = html; }
      let fc = cls;
      if (!same) cell._fUntil = 0;
      if (same && c.k in FLASH_TH && ctx.flashOk && S.staleLevel < 2) {
        const v = r[c.k], pv = prev[c.k];
        if (v != null && pv != null && v !== pv && Math.abs(v - pv) > FLASH_TH[c.k]) {
          const tog = (cell._t = !cell._t);
          cell._fCls = v > pv ? (tog ? 'fu-a' : 'fu-b') : (tog ? 'fd-a' : 'fd-b');
          cell._fUntil = ctx.now + 700;
          prev[c.k] = v;
        } else if (pv == null) prev[c.k] = v;
      } else if (c.k in FLASH_TH) prev[c.k] = r[c.k];
      if (cell._fUntil && ctx.now < cell._fUntil) fc += ' ' + cell._fCls;
      if (cell.className !== fc) cell.className = fc;
    });
    S.prev.set(r.s, prev);
  }

  // ════════════════════ 실시간 연결 ════════════════════
  function connect() {
    if (S.es) S.es.close();
    S.snap = null;
    const es = new EventSource(`/api/stream?dom=${prefs.dom}&ovs=${prefs.ovs}`);
    es.addEventListener('snap', (e) => {
      const snap = JSON.parse(e.data);
      if (snap.dom !== prefs.dom || snap.ovs !== prefs.ovs) return;
      S.lastMsg = Date.now();
      onSnap(snap);
    });
    es.addEventListener('alert', (e) => onAlerts(JSON.parse(e.data)));
    S.es = es;
  }
  function onSnap(snap) {
    const first = !S.snap;
    if (first) { $('#rows').innerHTML = ''; S.pool = []; }
    S.snap = snap;
    buildRows(snap);
    S.posLive = snap.positions || [];
    const fd = snap.feeds || {};
    const age = (k) => (fd[k] && fd[k].age != null ? fd[k].age : 999);
    const lvl = Math.max(age(prefs.dom), age(prefs.ovs)) > 30 ? 2 : 0;
    if (lvl !== S.staleLevel) { S.staleLevel = lvl; S.colKey = ''; }
    if (first || (!S.hover && Date.now() - S.lastSort > 3000)) resort();
    renderStrip(snap);
    renderKisStat();
    const pc = S.posLive.length;
    $('#posCnt').hidden = !pc; $('#posCnt').textContent = pc;
    $('#bellCnt').hidden = !snap.unread; $('#bellCnt').textContent = snap.unread > 99 ? '99+' : snap.unread;
    const hb = $('#bnHold');
    hb.hidden = !snap.hold;
    if (snap.hold) hb.textContent = `테더 급변 감지 (${snap.hold}) — 김프 알림을 잠시 보류합니다`;
    if (S.route === 'home') renderHomeLive(first);
    else if (S.route === 'coins') scheduleRender(first);
    else if (S.route === 'fx') { renderFxStats(); renderTfCalc(false); }
    else if (S.route === 'pos') renderPositions();
    if (S.drawerOpen) updateDetailLive();
  }

  function fxNow() {
    const sn = S.snap || {};
    const fx = sn.fx && sn.fx.p, fut = sn.fut || {};
    const uu = sn.usdt?.upbit?.mid, ub = sn.usdt?.bithumb?.mid;
    const src = fut.Fsrc || (fut.live && fut.est ? 'est' : fut.live ? 'delayed' : 'close');
    const F = fut.F ?? (fut.live && fut.est ? fut.est : fut.f1);
    const kis = fut.kis || {};
    return { fx, fut, uu, ub, F, src, rt: src === 'rt', live: src === 'rt' || src === 'est', kis, usdt: sn.usdt || {} };
  }
  function btcNow() {
    const r = S.byCoin.get('BTC');
    const { fx } = fxNow();
    const kfx = r && r.T && fx ? r.T / fx - 1 : null;
    return { r, kfx, kt: r ? r.kt : null, T: r ? r.T : null };
  }
  function histPct(v, vals) { if (v == null || !vals || !vals.length) return null; return (100 * vals.filter((x) => x <= v).length) / vals.length; }

  function renderStrip(snap) {
    const { fx, fut, uu, ub, F, src, rt, live, kis } = fxNow();
    const set = (id, txt, cls) => { const el = $(id); el.textContent = txt; if (cls !== undefined) el.className = cls; };
    set('#vFx', fx ? fFix(fx, 2) : '—');
    set('#vFut', F ? fFix(F, live ? 2 : 1) : '—');
    set('#vFutS', !F ? '' : FSRC[src], 'st-s' + (rt ? ' good' : ''));
    $('#stFut').dataset.tip = rt ? `KRX 미국달러선물 ${kis.name || '근월물'} · 한국투자증권 실시간 체결가` :
      `KRX 미국달러선물 근월물 · 무료 공개 시세라 20분 늦습니다${kis.enabled ? ` · 실시간: ${kis.msg || ''}` : ''}`;
    set('#vUp', uu ? fFix(uu, 1) : '—');
    const pu = uu && fx ? uu / fx - 1 : null;
    set('#vUpP', pu == null ? '' : fPctU(pu), 'st-s num ' + sgn(pu));
    set('#vBt', ub ? fFix(ub, 1) : '—');
    const { kfx } = btcNow();
    set('#vBtc', fPctU(kfx), 'num ' + sgn(kfx));
    const p = histPct(kfx, S.hs && S.hs.vals365);
    set('#vBtcP', p == null ? '' : '1년 ' + pctLabel(p), 'st-s');
    const kdot = (() => {
      if (!kis.enabled) return '';
      const st = kis.state === 'ok' ? 'ok' : kis.state === 'connecting' ? 'slow' : 'bad';
      const tip = `실시간 달러선물(한국투자증권): ${kis.msg || ''}${kis.state === 'ok' && !kis.live ? ' · 장이 쉬는 중이면 체결이 없습니다' : ''}`;
      return `<span class="fd ${st}" data-tip="${esc(tip)}"><i></i>선물</span>`;
    })();
    $('#feedDots').innerHTML = kdot + ['upbit', 'bithumb', 'binance', 'bybit', 'okx', 'fx'].map((k) => {
      const f = (snap.feeds || {})[k];
      const a = f ? f.age : null;
      const lim = k === 'fx' ? [90, 300] : [3, 10];
      const st = !f || !f.ok ? 'bad' : a > lim[1] ? 'bad' : a > lim[0] ? 'slow' : 'ok';
      const tip = `${EX[k]}: ${!f ? '대기' : f.ok ? `${a}초 전 갱신${f.latency ? ` · 응답 ${Math.round(f.latency * 1000)}ms` : ''}` : '오류 ' + (f.error || '')}`;
      return `<span class="fd ${st}" data-tip="${esc(tip)}"><i></i>${EXS[k]}</span>`;
    }).join('');
  }

  // ════════════════════ 알림 수신 ════════════════════
  let actx = null;
  function beep(level) {
    if (!prefs.sound) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const seq = level === 'entry' ? [660, 880] : level === 'exit' ? [880, 660] : level === 'danger' ? [740, 740, 740] : level === 'warn' ? [700, 560] : [720];
      let t = actx.currentTime + 0.02;
      for (const f of seq) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.25 * prefs.volume, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        o.connect(g).connect(actx.destination);
        o.start(t); o.stop(t + 0.18);
        t += 0.19;
      }
    } catch (e) { /* 소리 실패는 무시 */ }
  }
  function onAlerts(list) {
    for (const ev of list) {
      S.events.push(ev);
      toast({ level: ev.level, title: ev.title, body: ev.body, ts: ev.ts, ttl: ev.level === 'danger' ? 0 : ev.level === 'warn' ? 10000 : 8000, coin: ev.coin });
      beep(ev.level);
      if (navigator.vibrate && isMobile()) navigator.vibrate(ev.level === 'danger' ? [150, 80, 150, 80, 150] : [120, 60, 120]);
      if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
        try { new Notification('토마곰 · ' + ev.title, { body: ev.body, icon: 'favicon.svg', tag: ev.key }); } catch (e) { /* noop */ }
      }
    }
    if (S.events.length > 300) S.events = S.events.slice(-300);
    if (S.route === 'alerts') renderLog();
  }
  function toast({ level = 'info', title, body = '', ts, ttl = 6000, coin }) {
    const box = $('#toasts');
    while (box.children.length >= 3) box.firstElementChild.remove();
    const el = document.createElement('div');
    el.className = 'toast ' + level;
    el.innerHTML = `<div class="tt">${esc(title)}</div>${body ? `<div class="tb">${esc(body)}</div>` : ''}${ts ? `<div class="tm">${fTime(ts)}</div>` : ''}`;
    el.onclick = () => { el.remove(); if (coin && S.byCoin.has(coin)) selectCoin(coin); };
    box.appendChild(el);
    if (ttl) setTimeout(() => el.remove(), ttl);
  }

  // ════════════════════ 대시보드 ════════════════════
  async function loadHistory() {
    try { S.hist = await api('/api/btc-history'); } catch (e) { S.hist = { rows: [], err: e.message }; }
    const rows = (S.hist.rows || []);
    const last = rows.slice(-365);
    const vals365 = last.map((r) => r.kfx).filter(ok);
    const sorted = vals365.slice().sort((a, b) => a - b);
    const prem = last.map((r) => (r.u && r.fx ? r.u / r.fx - 1 : null)).filter(ok);
    S.hs = {
      vals365, sorted, lo: sorted[0], hi: sorted[sorted.length - 1], p10: quant(sorted, 0.1), p50: quant(sorted, 0.5), p90: quant(sorted, 0.9),
      m7: mean(vals365.slice(-7)), m30: mean(vals365.slice(-30)), m365: mean(vals365), prem, premMean: mean(prem),
    };
    if (S.route === 'home') { renderHomeChart(false); renderHomeLive(true); }
    if (S.route === 'fx') { drawFx(); renderFxStats(); }
  }

  function renderHomeLive(full) {
    renderNow();
    renderIndicators();
    if (full || Date.now() - S.lastLists > 2000) { renderLists(); S.lastLists = Date.now(); }
    renderHomePos();
    renderQuick();
  }
  function renderNow() {
    const { r, kfx, kt, T } = btcNow();
    const { fx } = fxNow();
    const fxb = prefs.hcBasis === 'fx';
    const v = fxb ? kfx : kt;
    const el = $('#hnVal');
    el.textContent = r ? fPctU(v) : '—'; el.className = 'big num ' + sgn(v);
    $('#hnBasis').textContent = fxb ? '환율 기준' : '테더 기준';
    const t2 = $('#hnT');
    t2.textContent = fxb ? fPctU(kt) : fPctU(kfx); t2.className = 'num ' + sgn(fxb ? kt : kfx);
    t2.previousElementSibling.textContent = fxb ? '테더 기준' : '환율 기준';
    $('#hnTv').textContent = T ? fFix(T, 2) + '원' : '—';
    $('#hnFx').textContent = fx ? fFix(fx, 2) + '원' : '—';
  }
  function renderIndicators() {
    const hs = S.hs;
    const { kfx } = btcNow();
    const { fx, fut, uu, ub, F, live, rt } = fxNow();
    if (hs && hs.vals365.length) {
      const p = histPct(kfx, hs.vals365);
      $('#iPos').textContent = p == null ? '—' : pctLabel(p);
      const span = (hs.hi - hs.lo) || 1;
      const pos = (v) => Math.max(0, Math.min(100, ((v - hs.lo) / span) * 100));
      $('#iDot').style.left = kfx == null ? '50%' : pos(kfx) + '%';
      const band = $('#iBand');
      band.style.left = pos(hs.p10) + '%'; band.style.width = (pos(hs.p90) - pos(hs.p10)) + '%';
      $('#iLo').textContent = `1년 최저 ${fPctU(hs.lo, 1)}`;
      $('#iHi').textContent = `최고 ${fPctU(hs.hi, 1)}`;
      const below = kfx == null ? 0 : hs.vals365.filter((x) => x <= kfx).length;
      $('#iPos').nextElementSibling.dataset.tip = `지금 ${fPctU(kfx)} · 최근 ${hs.vals365.length}일 중 ${below}일이 지금보다 낮거나 같았습니다\n노란 칸 = 1년 중 80%의 날이 머문 구간 (${fPctU(hs.p10, 1)} ~ ${fPctU(hs.p90, 1)})`;
      const dd = $$('#iAvg dd');
      [hs.m7, hs.m30, hs.m365].forEach((v, i) => { dd[i].textContent = fPctU(v); dd[i].className = 'num ' + sgn(v); });
      $('#iAvgNote').textContent = kfx != null && hs.m30 != null ? `지금은 30일 평균보다 ${fSigned((kfx - hs.m30) * 100, 2)}%p` : '일별 종가로 계산';
    } else if (S.hist && S.hist.err) $('#iPos').textContent = '불러오기 실패';
    const pu = uu && fx ? uu / fx - 1 : null, pb = ub && fx ? ub / fx - 1 : null;
    const ip = $('#iPrem'); ip.textContent = fPctU(pu); ip.className = 'big2 num ' + sgn(pu);
    $('#iPremNote').textContent = `빗썸 ${fPctU(pb)}` + (hs && hs.premMean != null ? ` · 1년 평균 ${fPctU(hs.premMean)}` : '') + (hs && pu != null && hs.prem.length ? ` · 1년 ${pctLabel(histPct(pu, hs.prem))}` : '');
    const it = $('#iTf');
    const gap = uu && F ? uu - F : null;
    it.textContent = gap == null ? '—' : fSigned(gap, 2, '원'); it.className = 'big2 num ' + sgn(gap, 0.005);
    const bs = rt ? fut.basis_rt : fut.basis;
    $('#iTfKv').innerHTML = `<span>테더 (업비트)</span><b>${fFix(uu, 1)}</b>
      <span>${rt ? '달러선물 실시간' : live ? '달러선물 지금 추정' : '달러선물 (장 마감)'}</span><b>${fFix(F, 2)}</b>
      ${rt ? `<span>선물 매수 / 매도호가</span><b>${fFix(fut.bid, 2)} / ${fFix(fut.ask, 2)}</b>` : `<span>20분 전 선물 체결</span><b>${fFix(fut.f1, 1)}</b>`}
      <span>선물 − 현물 (베이시스)</span><b>${bs != null ? fSigned(bs, 2) : '—'}</b>`;
  }
  function renderSpark() {
    const box = $('#iPremSpark');
    if (!S.hist || !S.hist.rows) return;
    const rows = S.hist.rows.slice(-120).filter((r) => r.u && r.fx);
    lineChart(box, { mini: true, series: [{ x: rows.map((r) => Date.parse(r.d)), y: rows.map((r) => r.u / r.fx - 1), color: cssVar('--ch-u'), w: 1.5, fill: cssVar('--ch-fill-u') }], hlines: [{ y: 0, color: cssVar('--ch-zero'), dash: [3, 3] }], yfmt: (v) => fPct(v) });
  }

  function listRow(r, val, cls, bar, barColor) {
    return `<div class="lc-row" data-coin="${esc(r.s)}"><div class="nm"><b>${esc(r.s)}</b><span>${esc(r.n || '')} · ${fVol(r.dv)}</span></div><div class="vv num ${cls}">${val}</div>
      <div class="bar"><i style="width:${Math.max(3, bar * 100).toFixed(0)}%;background:${barColor}"></i></div></div>`;
  }
  function renderLists() {
    const cand = S.rows.filter((r) => r.hedge && !r.risky && (r.dv || 0) >= 1e9 && r.kin != null);
    $('#hlNote').textContent = `헷지 가능 · 거래대금 10억 이상 · 위험 코인 제외 · ${prefs.basis === 'fx' ? '환율' : '테더'} 기준 · ${EX[prefs.dom]} × ${EX[prefs.ovs]}`;
    const fill = (id, list, key, fmt, empty) => {
      const el = $(id);
      if (!list.length) { el.innerHTML = `<div class="empty">${S.snap ? empty : '시세 받는 중…'}</div>`; return; }
      const mx = Math.max(...list.map((r) => Math.abs(r[key]))) || 1;
      el.innerHTML = list.map((r) => listRow(r, fmt(r[key]), sgn(r[key], key === 'fday' ? 0 : 0.00005), Math.abs(r[key]) / mx, r[key] >= 0 ? 'var(--up)' : 'var(--down)')).join('');
    };
    fill('#hlLow', cand.slice().sort((a, b) => a.kin - b.kin).slice(0, 6), 'kin', (v) => fPctU(v), '조건에 맞는 코인 없음');
    fill('#hlHigh', cand.filter((r) => r.kout != null).sort((a, b) => b.kout - a.kout).slice(0, 6), 'kout', (v) => fPctU(v), '조건에 맞는 코인 없음');
    fill('#hlFund', cand.filter((r) => r.fday != null && r.fday > 0).sort((a, b) => b.fday - a.fday).slice(0, 6), 'fday', (v) => fPctU(v, 3), '펀딩을 받는 코인이 없습니다');
  }
  function renderHomePos() {
    const el = $('#hPos');
    if (!S.posLive.length) { el.innerHTML = ''; return; }
    if (S.posHover) return;
    const tot = S.posLive.reduce((a, x) => a + (x.live && x.live.ok ? x.live.total : 0), 0);
    el.innerHTML = `<div class="sec-title"><h3>내 포지션</h3><span>총 평가 <b class="${sgn(tot, 0)}">${fWon(tot)}</b> · ${S.posLive.length}개</span><a class="more" href="#/pos">전체 보기 →</a></div>
      <div class="pos-grid">${S.posLive.slice(0, 3).map(posCard).join('')}</div>`;
  }
  function renderQuick() {
    $('#hqAmt').textContent = fMan(amount());
    const r = S.byCoin.get('BTC');
    const res = S.btcDepth ? simulate(S.btcDepth, 'BTC', amount(), 'tether') : null;
    const set = (id, txt, cls) => { const el = $(id); el.textContent = txt; el.className = 'num ' + (cls || ''); };
    set('#hqIn', res && res.kin != null ? fPctU(res.kin) : '—', sgn(res ? res.kin : null));
    set('#hqRt', res && res.rt != null ? fWon(res.rt) : '—', sgn(res ? res.rt : null, 0));
    set('#hqF', r && r.fday != null ? `${fPctU(r.fday, 3)} · ${fWon(amount() * r.fday)}` : '—', sgn(r ? r.fday : null, 0));
  }
  async function fetchBtcDepth() {
    if (S.route !== 'home' || document.hidden) return;
    try { S.btcDepth = await api(`/api/depth?coin=BTC&dom=${prefs.dom}&ovs=${prefs.ovs}`); renderQuick(); } catch (e) { /* 다음 주기에 재시도 */ }
  }

  // 큰 BTC 김프 차트
  let hcSeq = 0;
  async function renderHomeChart(refetch) {
    const box = $('#hcChart');
    const rng = prefs.hcRange, fxb = prefs.hcBasis === 'fx';
    $$('#hcRange button').forEach((b) => b.classList.toggle('on', b.dataset.v === rng));
    $$('#hcBasis button').forEach((b) => b.classList.toggle('on', b.dataset.v === prefs.hcBasis));
    const seq = ++hcSeq;
    let x = [], y = [], raw = null, sub = '', daily = false;
    const hs = S.hs;
    if (rng === '1d' || rng === '30d') {
      const key = `${rng}|${prefs.dom}|${prefs.ovs}`;
      if (refetch || !S.hInt || S.hInt.key !== key) {
        if (!S.hInt || S.hInt.key !== key) box.innerHTML = '<div class="ch-empty">불러오는 중…</div>';
        try {
          const d = await api(`/api/intraday?coin=BTC&dom=${prefs.dom}&ovs=${prefs.ovs}&rng=${rng}`);
          if (seq !== hcSeq) return;
          S.hInt = { key, d };
        } catch (e) { if (seq === hcSeq) box.innerHTML = `<div class="ch-empty">불러오기 실패: ${esc(e.message)}</div>`; return; }
      }
      const c = S.hInt.d.candles || { t: [], kt: [], kfx: [] };
      x = c.t.slice(); y = (fxb ? c.kfx : c.kt).slice();
      if (rng === '1d') { raw = y; y = movAvg(raw, 6); }
      sub = `${EX[prefs.dom]} × ${EX[prefs.ovs]} · ${rng === '1d' ? '5분 종가 (굵은 선 = 30분 평균)' : '4시간 종가'}`;
    } else {
      if (!S.hist) { box.innerHTML = '<div class="ch-empty">9년치 데이터를 불러오는 중…</div>'; $('#hcSub').textContent = '—'; return; }
      let rows = S.hist.rows || [];
      if (rng !== 'all') rows = rows.slice(-Number(rng));
      let i0 = 0; while (i0 < rows.length && !ok(fxb ? rows[i0].kfx : rows[i0].kt)) i0++;
      rows = rows.slice(i0);
      x = rows.map((r) => Date.parse(r.d + 'T00:00:00Z'));
      y = rows.map((r) => (fxb ? r.kfx : r.kt));
      daily = true;
      sub = `${S.hist.src || ''} · 일별 종가${rows.length ? ` · ${rows[0].d.slice(0, 7).replace('-', '.')} ~` : ''} · 맨 끝 = 지금`;
    }
    const nowV = fxb ? btcNow().kfx : btcNow().kt;
    if (ok(nowV) && x.length) { x.push(Date.now()); y.push(nowV); if (raw) raw.push(nowV); }
    $('#hcSub').textContent = sub;
    const vals = y.filter(ok).slice().sort((a, b) => a - b);
    let band = null, bandTxt = '';
    if (fxb && hs && hs.p10 != null) { band = { y0: hs.p10, y1: hs.p90 }; bandTxt = `최근 1년 80%가 머문 구간 (${fPctU(hs.p10, 1)} ~ ${fPctU(hs.p90, 1)})`; }
    else if (vals.length > 10) { band = { y0: quant(vals, 0.1), y1: quant(vals, 0.9) }; bandTxt = `이 기간 80%가 머문 구간 (${fPctU(band.y0, 2)} ~ ${fPctU(band.y1, 2)})`; }
    const line = cssVar('--ch-line');
    const series = [];
    if (raw) series.push({ x, y: raw, color: line, w: 1, alpha: 0.25, name: '5분 종가', main: true });
    series.push({ x, y, color: line, w: 2, name: raw ? '30분 평균' : `BTC 김프 (${fxb ? '환율' : '테더'} 기준)`, main: !raw, fill: cssVar('--ch-fill'), gaps: true });
    lineChart(box, {
      series, bands: band ? [{ ...band, color: cssVar('--ch-band'), edge: cssVar('--butter-2') }] : [],
      hlines: [{ y: 0, color: cssVar('--ch-zero'), dash: [5, 4] }],
      yfmt: (v) => fPct(v, 2) + '%', yaxis: axisPct, endLabel: !isMobile(), daily, empty: '데이터 없음',
    });
    $('#hcLegend').innerHTML = legend([[line, `BTC 김프 (${fxb ? '환율' : '테더'} 기준)`], ...(band ? [['', bandTxt, 'band']] : []), ['', '0% (김프 없음)', 'dash']]) +
      (fxb ? '' : '<span class="muted">테더 기준은 국내 차익거래 때문에 늘 0% 근처입니다</span>');
    renderSpark();
  }

  // ════════════════════ 코인 상세 (서랍) ════════════════════
  function selectCoin(c) {
    if (!c) return;
    prefs.sel = c; savePrefs();
    openDrawer();
    renderDetail();
    scheduleRender();
  }
  function openDrawer() {
    S.drawerOpen = true;
    $('#drawer').classList.add('open'); $('#drawer').setAttribute('aria-hidden', 'false');
    $('#drawerBack').hidden = false;
  }
  function closeDrawer() {
    if (!S.drawerOpen) return;
    S.drawerOpen = false;
    $('#drawer').classList.remove('open'); $('#drawer').setAttribute('aria-hidden', 'true');
    $('#drawerBack').hidden = true;
    scheduleRender(true);
  }

  function renderDetail() {
    const c = prefs.sel, box = $('#detail'), r = S.byCoin.get(c);
    if (!r) { box.innerHTML = `<div class="d-head"><span class="sym">${esc(c)}</span><button class="ib sm" id="dClose" style="margin-left:auto">✕</button></div><div class="empty">시세를 받는 중이거나 ${EX[prefs.dom]}에 없는 코인입니다.</div>`; $('#dClose').onclick = closeDrawer; return; }
    const fv = favs().has(c);
    const amt = amount();
    box.innerHTML = `
      <div class="d-head">
        <button class="star ${fv ? 'on' : ''}" id="dStar" data-tip="즐겨찾기 (F)">${fv ? '★' : '☆'}</button>
        <span class="sym">${esc(c)}</span><span class="nm">${esc(r.n)}</span>
        <span class="pr">${EX[prefs.dom]} × ${EX[prefs.ovs]}<br>${esc(r.sym || '')}</span>
        <button class="ib sm" id="dClose" data-tip="닫기 (Esc)"><svg viewBox="0 0 24 24"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z"/></svg></button>
      </div>
      <div class="d-badges" id="dBadges"></div>
      <div class="d-big">
        <div class="card"><div class="lbl">진입 김프</div><div class="v num" id="dKin">—</div><div class="s num" id="dKinS">&nbsp;</div></div>
        <div class="card"><div class="lbl">탈출 김프</div><div class="v num" id="dKout">—</div><div class="s num" id="dKoutS">&nbsp;</div></div>
        <div class="card"><div class="lbl">펀딩 / 하루</div><div class="v num" id="dF">—</div><div class="s num" id="dFS">&nbsp;</div></div>
      </div>
      <div class="card d-sec">
        <div class="card-h"><div><h2>김프 추이</h2><p class="sub" id="dChSub"></p></div>
          <div class="tools"><div class="seg sm" id="dRange"><button data-v="1d">24시간</button><button data-v="7d">7일</button><button data-v="30d">30일</button></div></div></div>
        <div class="chart" id="dChart" style="height:240px"></div>
        <div class="legend" id="dLegend"></div>
        <p class="note" id="q7note"></p>
      </div>
      <div class="card d-sec">
        <div class="card-h"><div><h2>얼마 들어가면 얼마?</h2><p class="sub" id="simAge">진입금액만큼 호가를 쓸어 계산</p></div></div>
        <div class="amount-row">
          <input class="inp r num" id="amt" inputmode="numeric" value="${amt.toLocaleString('ko-KR')}"><span class="muted">원</span>
          ${[1e6, 5e6, 1e7, 3e7, 1e8].map((v) => `<button class="qchip" data-amt="${v}">${fMan(v).replace('원', '')}</button>`).join('')}
        </div>
        <div class="kpis">
          <div class="kpi"><div class="l">진입 김프</div><div class="v num" id="sKin">—</div><div class="s num" id="sKinS">&nbsp;</div></div>
          <div class="kpi"><div class="l">탈출 김프 <small>(같은 수량)</small></div><div class="v num" id="sKout">—</div><div class="s num" id="sKoutS">&nbsp;</div></div>
          <div class="kpi res"><div class="l">바로 나오면</div><div class="v num" id="sRT">—</div><div class="s" id="sRTS">수수료 포함</div></div>
        </div>
        <div id="simWarn"></div>
        <dl class="kv" id="simKv"></dl>
        <div class="helper" id="helper" hidden></div>
        <div class="btn-row">
          <button class="btn ink" id="btnRecPos">이 값으로 포지션 기록</button>
          <button class="btn" id="btnAddRule">이 코인 알림 추가</button>
        </div>
      </div>
      <div class="card d-sec"><div class="card-h"><div><h2>펀딩비</h2><p class="sub">숏 기준 · + 면 받음</p></div></div><dl class="kv" id="fundKv"></dl></div>
      <div class="card d-sec"><div class="card-h"><div><h2>거래소 쌍 비교</h2><p class="sub">최우선 호가 · 테더 기준 · 행을 누르면 전환</p></div></div><div id="cmp"><div class="empty">불러오는 중…</div></div></div>`;
    $('#dClose').onclick = closeDrawer;
    $('#dStar').onclick = () => toggleFav(c);
    const amtEl = $('#amt');
    amtEl.oninput = () => {
      const v = Number(amtEl.value.replace(/[^\d]/g, '')) || 0;
      prefs.amount = v; savePrefs();
      const pos = amtEl.selectionStart, len = amtEl.value.length;
      amtEl.value = v ? v.toLocaleString('ko-KR') : '';
      try { amtEl.setSelectionRange(pos + amtEl.value.length - len, pos + amtEl.value.length - len); } catch (e) { /* noop */ }
      renderSim();
    };
    $$('.qchip', box).forEach((b) => (b.onclick = () => { prefs.amount = Number(b.dataset.amt); savePrefs(); amtEl.value = prefs.amount.toLocaleString('ko-KR'); renderSim(); }));
    $('#btnRecPos').onclick = () => openPositionForm(simToPosition());
    $('#btnAddRule').onclick = () => { closeDrawer(); location.hash = '#/alerts'; setTimeout(() => { const ci = $('#rCoin'); if (ci) { ci.value = c; $('#rValue').focus(); } }, 80); };
    $$('#dRange button').forEach((b) => { b.classList.toggle('on', b.dataset.v === prefs.dRange); b.onclick = () => { prefs.dRange = b.dataset.v; savePrefs(); $$('#dRange button').forEach((x) => x.classList.toggle('on', x === b)); S.intra = null; fetchIntraday(); }; });
    $('#drawer .drawer-in').scrollTop = 0;
    S.depth = null; S.intra = null; S.compare = null;
    updateDetailLive();
    fetchDepth(); fetchIntraday(); fetchCompare();
  }

  function updateDetailLive() {
    const r = S.byCoin.get(prefs.sel);
    if (!r || !$('#dKin')) return;
    $('#dBadges').innerHTML = badges(r, null);
    const set = (id, txt, cls) => { const el = $(id); el.textContent = txt; if (cls !== undefined) el.className = cls; };
    set('#dKin', fPctU(r.kin), 'v num ' + sgn(r.kin));
    set('#dKinS', r.Tin ? `테더값 ${fFix(r.Tin, 2)}` : r.hedge ? '—' : '해외 선물 없음');
    set('#dKout', fPctU(r.kout), 'v num ' + sgn(r.kout));
    set('#dKoutS', r.Tout ? `테더값 ${fFix(r.Tout, 2)}` : '—');
    set('#dF', r.fday == null ? '—' : fPctU(r.fday, 3), 'v num ' + sgn(r.fday, 0));
    set('#dFS', r.fr == null ? '—' : `회당 ${fPctU(r.fr, 4)} · ${Math.round(r.fi || 8)}h${r.nf ? ' · ' + fCountdown(r.nf - Date.now()) : ''}`);
    const fk = $('#fundKv');
    if (r.fr == null) fk.innerHTML = '<dt>펀딩</dt><dd>—</dd>';
    else {
      const est = amount() * r.fr;
      const nfTxt = r.nf ? `${new Date(r.nf).toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit' })} (${fCountdown(r.nf - Date.now())} 남음)` : '—';
      const lvl = r.fday <= -0.001 ? '<span class="bd danger">위험 · 진입 금지 권장</span>' : r.fday <= -0.0003 ? '<span class="bd warn">경고</span>' : r.fday < 0 ? '<span class="bd info">주의</span>' : '<span class="bd ok">숏이 받음</span>';
      fk.innerHTML = `
        <dt>예상 펀딩비 (회당)</dt><dd class="${sgn(r.fr, 0)}">${fPctU(r.fr, 4)} · ${Math.round(r.fi || 8)}시간마다</dd>
        <dt>다음 정산</dt><dd>${nfTxt}</dd>
        <dt>하루 / 1년 환산</dt><dd class="${sgn(r.fday, 0)}">${fPctU(r.fday, 3)} / ${fPctU(r.fday * 365, 1)}</dd>
        <dt>진입금액 기준 다음 정산</dt><dd class="${sgn(est, 0)}">${fWon(est)} ${est >= 0 ? '받음' : '냄'}</dd>
        <dt>상태</dt><dd>${lvl}</dd>`;
    }
    if (S.depth) renderSim();
  }

  async function fetchDepth() {
    const c = prefs.sel;
    if (!c || !S.drawerOpen) return;
    const key = `${c}|${prefs.dom}|${prefs.ovs}`;
    try {
      const d = await api(`/api/depth?coin=${encodeURIComponent(c)}&dom=${prefs.dom}&ovs=${prefs.ovs}`);
      if (key !== `${prefs.sel}|${prefs.dom}|${prefs.ovs}`) return;
      S.depth = d;
      renderSim();
    } catch (e) { const w = $('#simWarn'); if (w) w.innerHTML = `<div class="alert-box warn">호가 조회 실패: ${esc(e.message)}</div>`; }
  }

  // 오더북을 걸어 내려가며 평균 체결가 (국내는 금액, 해외는 수량 기준)
  function walkByAmount(levels, krw) {
    let rem = krw, q = 0, cost = 0;
    for (const [p, s] of levels) {
      const v = p * s;
      if (v >= rem) { q += rem / p; cost += rem; rem = 0; break; }
      q += s; cost += v; rem -= v;
    }
    return { q, cost, avg: q ? cost / q : null, short: rem > 1 };
  }
  function walkByQty(levels, qty) {
    let got = 0, val = 0;
    for (const [p, s] of levels) {
      const take = Math.min(s, qty - got);
      got += take; val += take * p;
      if (got >= qty - 1e-12) break;
    }
    return { q: got, avg: got ? val / got : null, short: got < qty - 1e-9 * Math.max(1, qty) };
  }
  function simulate(d, coin, amt, basis) {
    const r = S.byCoin.get(coin);
    if (!d || !r || !d.dom_book) return null;
    const base = (basis || prefs.basis) === 'fx' ? d.fx : d.U;
    const res = { amt, base, warn: [] };
    const db = d.dom_book, ob = d.ovs_book, spec = d.spec;
    if (!db.asks.length || !db.bids.length) { res.warn.push(['danger', '국내 호가가 비어 있습니다']); return res; }
    const buy = walkByAmount(db.asks, amt);
    res.buy = buy;
    if (buy.short) res.warn.push(['warn', `국내 호가 ${db.asks.length}단으로는 ${fWon(buy.cost, false)}까지만 체결됩니다. 금액을 줄이거나 나눠서 진입하세요.`]);
    if (!ob) { res.warn.push(['info', '해외 선물이 없어 헷지할 수 없습니다']); return res; }
    const unitCoin = spec ? (spec.mult || 1) * (spec.ct || 1) : 1;
    const coinStep = spec && spec.step ? spec.step * unitCoin : 0;
    const Qh = coinStep ? Math.floor(buy.q / coinStep + 1e-9) * coinStep : buy.q;
    res.Qh = Qh; res.spec = spec; res.unhedged = buy.q - Qh;
    const sh = walkByQty(ob.bids, Qh);
    res.sh = sh;
    if (sh.short) res.warn.push(['warn', '해외 호가 깊이가 부족합니다. 분할 주문이 필요합니다.']);
    if (spec) {
      const orderQty = Qh / unitCoin;
      res.orderQty = orderQty;
      if (spec.minQty && orderQty < spec.minQty) res.warn.push(['danger', `해외 최소 주문 수량(${spec.minQty} ${spec.unit}) 미달`]);
      if (spec.minNotional && sh.avg && Qh * sh.avg < spec.minNotional) res.warn.push(['danger', `해외 최소 주문 금액(${spec.minNotional} USDT) 미달`]);
      if (spec.maxMkt && orderQty > spec.maxMkt) res.warn.push(['warn', `시장가 1회 최대 ${fNum(spec.maxMkt)} ${spec.unit} — 나눠서 주문하세요`]);
    }
    const sell = walkByQty(db.bids, Qh), cover = walkByQty(ob.asks, Qh);
    if (sell.short) res.warn.push(['warn', '국내 매수 호가(탈출 쪽) 깊이가 부족합니다']);
    if (buy.avg && sh.avg && base) {
      res.Tin = buy.avg / sh.avg; res.kin = res.Tin / base - 1;
      res.kinTop = db.asks[0][0] / (ob.bids[0][0] * base) - 1;
      res.slipD = buy.avg / db.asks[0][0] - 1; res.slipF = 1 - sh.avg / ob.bids[0][0];
    }
    if (sell.avg && cover.avg && base) {
      res.Tout = sell.avg / cover.avg; res.kout = res.Tout / base - 1;
      res.koutTop = db.bids[0][0] / (ob.asks[0][0] * base) - 1;
    }
    const f = fees();
    res.fd = (f[prefs.dom] ?? 0.05) / 100; res.ff = (f[prefs.ovs] ?? 0.05) / 100;
    res.feeRT = 2 * res.fd + 2 * res.ff;
    if (res.kin != null && res.kout != null) res.rt = buy.cost * ((res.kout - res.kin) / (1 + res.kin) - 2 * res.fd - (2 * res.ff) / (1 + res.kin));
    const tgt = (S.settings?.target_pct ?? 0.5) / 100;
    if (res.Tin) { res.beT = res.Tin * (1 + res.feeRT); res.tgtT = res.Tin * (1 + tgt); res.tgt = tgt; }
    if (r.fday != null && r.fday <= -0.0003) res.warn.push(['warn', `펀딩비 마이너스(하루 ${fPctU(r.fday, 3)}) — 보유하는 동안 숏이 펀딩비를 냅니다`]);
    if (r.warn) res.warn.push(['danger', '투자유의 종목입니다. 상장폐지 위험이 있어 신규 진입을 권하지 않습니다.']);
    if (r.flags.includes('map') || r.bad) res.warn.push(['danger', '국내·해외 가격 차이가 비정상입니다. 같은 코인인지 먼저 확인하세요.']);
    if (r.dep === false || r.wd === false || r.flags.includes('sus')) res.warn.push(['warn', '입출금 이상(또는 의심) 코인입니다. 김프가 돌아오지 않을 수 있습니다.']);
    return res;
  }
  function renderSim() {
    if (!$('#sKin')) return;
    const res = simulate(S.depth, prefs.sel, amount());
    if (!res) return;
    S.sim = res;
    const set = (id, txt, cls) => { const el = $(id); el.textContent = txt; if (cls !== undefined) el.className = cls; };
    set('#sKin', fPctU(res.kin), 'v num ' + sgn(res.kin));
    set('#sKinS', res.Tin ? `테더값 ${res.Tin.toFixed(2)} · 미끄러짐 ${fPct(res.kin - res.kinTop, 3)}%p` : '—');
    set('#sKout', fPctU(res.kout), 'v num ' + sgn(res.kout));
    set('#sKoutS', res.Tout ? `테더값 ${res.Tout.toFixed(2)} · 미끄러짐 ${fPct(res.koutTop - res.kout, 3)}%p` : '—');
    set('#sRT', res.rt == null ? '—' : fWon(res.rt), 'v num ' + sgn(res.rt, 0));
    set('#sRTS', res.feeRT != null ? `왕복 수수료 ${(res.feeRT * 100).toFixed(2)}% 포함` : '수수료 포함');
    $('#simWarn').innerHTML = res.warn.map(([lv, t]) => `<div class="alert-box ${lv}">${esc(t)}</div>`).join('');
    const kv = [];
    if (res.buy) kv.push(['국내 매수 평균가 · 수량', `${fKRW(res.buy.avg)}원 · ${fNum(res.buy.q, 6)}`]);
    if (res.sh && res.sh.avg) kv.push(['해외 숏 평균가 · 수량', `${fUSD(res.sh.avg)} USDT · ${fNum(res.sh.q, 6)}`]);
    if (res.slipD != null) kv.push(['미끄러짐 (국내 / 해외)', `${(res.slipD * 100).toFixed(3)}% / ${(res.slipF * 100).toFixed(3)}%`]);
    if (res.feeRT != null) kv.push(['왕복 수수료', `${(res.feeRT * 100).toFixed(3)}% (${EX[prefs.dom]} ${(res.fd * 100).toFixed(3)}% ×2, ${EX[prefs.ovs]} ${(res.ff * 100).toFixed(3)}% ×2)`]);
    if (res.beT) kv.push(['본전 탈출 테더값', `${res.beT.toFixed(2)}원 (김프 ${fPctU(res.beT / res.base - 1)})`]);
    if (res.tgtT) kv.push([`목표 탈출 테더값 (+${(res.tgt * 100).toFixed(2)}%)`, `${res.tgtT.toFixed(2)}원 (김프 ${fPctU(res.tgtT / res.base - 1)})`]);
    $('#simKv').innerHTML = kv.map(([a, b]) => `<dt>${esc(a)}</dt><dd>${esc(b)}</dd>`).join('');
    const h = $('#helper');
    if (res.buy && res.Qh != null && res.spec) {
      const sp = res.spec;
      const ordTxt = sp.unit === '계약' ? `${fNum(res.orderQty, 4)} 계약 (1계약 = ${fNum(sp.ct, 8)} ${prefs.sel})` : `${fNum(res.orderQty, 8)} ${sp.unit}` + (sp.mult > 1 ? ` (= ${fNum(res.Qh, 4)} ${prefs.sel})` : '');
      h.hidden = false;
      h.innerHTML = `<h4>주문 도우미 <small class="muted">참고용 · 실제 체결 수량을 확인하고 맞추세요</small></h4>
        <dl class="kv">
          <dt>① ${EX[prefs.dom]} 시장가 매수</dt><dd>${fWon(res.buy.cost, false)} → 약 ${fNum(res.buy.q, 6)} ${esc(prefs.sel)}</dd>
          <dt>② ${EX[prefs.ovs]} ${esc(S.depth.sym || '')} 숏</dt><dd class="big">${esc(ordTxt)}</dd>
          <dt>주문 단위</dt><dd>${fNum(sp.step, 8)} ${esc(sp.unit)}</dd>
          <dt>헷지 안 된 잔량</dt><dd>${fNum(res.unhedged, 8)} ${esc(prefs.sel)} ≈ ${fWon(res.unhedged * (res.buy.avg || 0), false)}</dd>
        </dl>`;
    } else h.hidden = true;
    const age = S.depth ? (Date.now() - S.depth.t) / 1000 : null;
    $('#simAge').textContent = `진입금액만큼 호가를 쓸어 계산 · ${age == null ? '' : age < 3 ? '방금' : Math.round(age) + '초 전'}`;
  }
  function simToPosition() {
    const r = S.byCoin.get(prefs.sel), res = S.sim;
    const p = { coin: prefs.sel, dom: prefs.dom, ovs: prefs.ovs, u0: S.snap?.U ? Number(S.snap.U.toFixed(2)) : null };
    if (res && res.buy && res.sh && res.sh.avg) {
      p.qd = Number(res.buy.q.toFixed(8)); p.pd = Number(res.buy.avg >= 100 ? res.buy.avg.toFixed(2) : res.buy.avg.toPrecision(8));
      p.qs = Number(res.Qh.toFixed(8)); p.ps = Number(res.sh.avg.toPrecision(8));
    } else if (r) { p.pd = r.da; p.ps = r.ob; }
    return p;
  }

  async function fetchIntraday() {
    const c = prefs.sel;
    if (!c || !S.drawerOpen) return;
    const key = `${c}|${prefs.dom}|${prefs.ovs}|${prefs.dRange}`;
    if (!S.intra) $('#dChart').innerHTML = '<div class="ch-empty">불러오는 중…</div>';
    try {
      const d = await api(`/api/intraday?coin=${encodeURIComponent(c)}&dom=${prefs.dom}&ovs=${prefs.ovs}&rng=${prefs.dRange}`);
      if (key !== `${prefs.sel}|${prefs.dom}|${prefs.ovs}|${prefs.dRange}`) return;
      S.intra = d;
      drawIntraday();
    } catch (e) { const el = $('#dChart'); if (el) el.innerHTML = `<div class="ch-empty">불러오기 실패: ${esc(e.message)}</div>`; }
  }
  function drawIntraday() {
    const d = S.intra, box = $('#dChart');
    if (!d || !box) return;
    const fxb = prefs.basis === 'fx', rng = d.rng || '1d';
    const series = [];
    const line = cssVar('--ch-line');
    if (d.candles && d.candles.t.length) {
      const raw = fxb ? d.candles.kfx : d.candles.kt;
      if (rng === '1d') {
        series.push({ x: d.candles.t, y: raw, color: line, w: 1, alpha: 0.25, name: '5분 종가' });
        series.push({ x: d.candles.t, y: movAvg(raw, 12), color: line, w: 2, name: '1시간 평균', main: true, fill: cssVar('--ch-fill') });
      } else series.push({ x: d.candles.t, y: raw, color: line, w: 1.8, name: rng === '7d' ? '1시간 종가' : '4시간 종가', main: true, fill: cssVar('--ch-fill') });
    }
    if (d.rec && !fxb && d.rec.t.length) {
      series.push({ x: d.rec.t, y: d.rec.kin, color: cssVar('--entry'), w: 1.2, name: '진입김프 (1분 기록)' });
      series.push({ x: d.rec.t, y: d.rec.kout, color: cssVar('--exit'), w: 1.2, name: '탈출김프 (1분 기록)' });
    }
    const em = (S.settings?.entry_mark ?? -0.3) / 100;
    const hl = [{ y: 0, color: cssVar('--ch-zero'), dash: [5, 4] }];
    if (!fxb) hl.push({ y: em, color: cssVar('--entry'), dash: [3, 3], label: `진입 표시선 ${fPctU(em)}`, soft: true });
    lineChart(box, { series, hlines: hl, yfmt: (v) => fPct(v, 2) + '%', yaxis: axisPct, empty: d.err || '데이터 없음', endLabel: !isMobile() });
    $('#dLegend').innerHTML = legend(series.filter((s) => (s.alpha ?? 1) > 0.5).map((s) => [s.color, s.name]));
    $('#dChSub').textContent = `${fxb ? '환율' : '테더'} 기준 · ${EX[prefs.dom]} × ${EX[prefs.ovs]}`;
    const q = d.q7;
    $('#q7note').textContent = q && !fxb ? `최근 7일 1분 기록(${q.n}개) 진입김프 — 하위10% ${fPctU(q.p10)} · 중앙 ${fPctU(q.p50)} · 상위10% ${fPctU(q.p90)}` :
      (!fxb ? '1분 기록(진입·탈출 김프)은 대시보드가 켜져 있는 동안 즐겨찾기·포지션 코인에 대해 쌓입니다.' : '');
  }
  async function fetchCompare() {
    const c = prefs.sel;
    if (!c || !S.drawerOpen) return;
    try {
      const d = await api(`/api/compare?coin=${encodeURIComponent(c)}`);
      if (d.coin !== prefs.sel) return;
      S.compare = d;
      renderCompare();
    } catch (e) { const el = $('#cmp'); if (el) el.innerHTML = `<div class="empty">비교 실패: ${esc(e.message)}</div>`; }
  }
  function renderCompare() {
    const d = S.compare, el = $('#cmp');
    if (!d || !el) return;
    if (!d.rows.length) { el.innerHTML = '<div class="empty">해외 선물 상장 거래소가 없습니다</div>'; return; }
    const bestIn = Math.min(...d.rows.map((r) => r.kin ?? 9));
    const bestF = Math.max(...d.rows.map((r) => r.fday ?? -9));
    el.innerHTML = `<div class="tscroll"><table class="t"><thead><tr><th class="l">거래소 쌍</th><th>진입</th><th>탈출</th><th>펀딩/일</th><th>해외 거래대금</th></tr></thead><tbody>
      ${d.rows.map((r) => `<tr class="click ${r.dom === prefs.dom && r.ovs === prefs.ovs ? 'cur' : ''}" data-dom="${r.dom}" data-ovs="${r.ovs}">
        <td class="l">${EX[r.dom]} × ${EX[r.ovs]}</td>
        <td class="${r.kin === bestIn ? 'best' : sgn(r.kin)}">${fPctU(r.kin)}</td>
        <td class="${sgn(r.kout)}">${fPctU(r.kout)}</td>
        <td class="${r.fday === bestF ? 'best' : sgn(r.fday, 0)}">${fPctU(r.fday, 3)}</td>
        <td>${fUsdVol(r.ov)}</td></tr>`).join('')}</tbody></table></div>
      <p class="note">진입은 낮을수록, 펀딩은 높을수록 유리합니다 (초록 = 가장 유리).</p>`;
    $$('tr[data-dom]', el).forEach((tr) => (tr.onclick = () => setPair(tr.dataset.dom, tr.dataset.ovs)));
  }

  // ════════════════════ 환율·테더 ════════════════════
  function renderFxStats() {
    const { fx, fut, uu, ub, F, src, rt, live, kis } = fxNow();
    const sn = S.snap || {};
    const set = (id, txt, cls) => { const el = $(id); el.textContent = txt; if (cls !== undefined) el.className = cls; };
    set('#fxSpot', fx ? fFix(fx, 2) : '—');
    set('#fxSpotS', sn.fx && sn.fx.ts ? `${sn.fx.src || ''} · ${fTime(sn.fx.ts, false)}` : '');
    const kisNote = kis.enabled && !rt ? ` · 실시간: ${kis.msg || '연결 중'}` : '';
    if (rt) {
      const r = fut.rt || {};
      set('#fxFutB', `실시간 · 한국투자증권 · ${r.session === 'night' ? '야간' : '주간'}`, 'pill live');
      set('#fxFut', fFix(F, 2));
      set('#fxFutS', `매수 ${fFix(fut.bid, 2)} · 매도 ${fFix(fut.ask, 2)}${r.chg != null ? ' · 전일 대비 ' + fSigned(r.chg, 2) : ''}${r.hi ? ` · 고 ${fFix(r.hi, 1)} · 저 ${fFix(r.lo, 1)}` : ''}`);
      $('#fxFut').parentElement.dataset.tip = `${r.name || ''} (${r.code || ''}) · 한국투자증권 실시간 체결가`;
      set('#fxEstL', '선물 − 현물 (베이시스)');
      set('#fxEstB', '실시간', 'pill live');
      set('#fxEst', fut.basis_rt != null ? fSigned(fut.basis_rt, 2) : '—');
      set('#fxEstS', `실시간 선물 ${fFix(F, 2)} − 현물 ${fFix(fx, 2)} · 추정 대신 실제 체결가 사용 중`);
    } else {
      set('#fxFutB', 'KRX 근월 · 20분 지연', 'pill warn');
      set('#fxFut', fut.f1 ? fFix(fut.f1, 1) : '—');
      set('#fxFutS', !fut.f1 ? '시세 받는 중…' : `${fut.chg != null ? '전일 대비 ' + fSigned(fut.chg, 1) + ' · ' : ''}고 ${fFix(fut.hi, 1)} · 저 ${fFix(fut.lo, 1)}${fut.upd ? ` · ${fTime(fut.upd, false)} 체결분` : ''}${kisNote}`);
      set('#fxEstL', '지금 선물가 추정');
      set('#fxEstB', '현물 + 베이시스', 'pill ghost');
      set('#fxEst', src === 'est' ? fFix(fut.est, 2) : '—');
      set('#fxEstS', !fut.f1 ? '' : src === 'est' ? `베이시스(선물 − 현물) ${fSigned(fut.basis, 2)}원` : '선물 장이 열려 있지 않아 추정하지 않음');
    }
    $('#fxDelayNote').hidden = rt;
    set('#fxU', uu ? fFix(uu, 1) : '—');
    const pu = uu && fx ? uu / fx - 1 : null;
    set('#fxUS', `빗썸 ${fFix(ub, 1)} · 환율 대비 ${fPctU(pu)}`);
    const gap = uu && F ? uu - F : null;
    set('#fxTf', gap == null ? '—' : fSigned(gap, 2, '원'), 'v num ' + sgn(gap, 0.005));
    set('#fxTfS', gap == null ? '' : `테더가 선물보다 ${gap >= 0 ? '비쌈' : '쌈'} · ${fPctU(uu / F - 1)} · 선물 ${rt ? '실시간' : live ? '추정가' : src === 'delayed' ? '20분 전 체결가' : '마지막 체결가'}`);
    const fp = $('#fpNow'); fp.textContent = fPctU(pu); fp.className = 'big2 num ' + sgn(pu);
    const hs = S.hs;
    $('#fpPct').textContent = hs && hs.prem.length && pu != null ? `업비트 · 1년 ${pctLabel(histPct(pu, hs.prem))} · 1년 평균 ${fPctU(hs.premMean)}` : '업비트 USDT ÷ 원/달러 환율 − 1';
  }

  let fxSeq = 0;
  async function loadFx(refetch) {
    const rng = prefs.fxRange;
    $$('#fxRange button').forEach((b) => b.classList.toggle('on', b.dataset.v === rng));
    if (['1d', '7d', '30d'].includes(rng) && (refetch || !S.fxs[rng])) {
      const seq = ++fxSeq;
      if (!S.fxs[rng]) { $('#fxChart').innerHTML = '<div class="ch-empty">불러오는 중…</div>'; $('#fpChart').innerHTML = ''; }
      try {
        const d = await api(`/api/fx-series?rng=${rng}`);
        if (seq !== fxSeq) return;
        S.fxs[rng] = d;
      } catch (e) { $('#fxChart').innerHTML = `<div class="ch-empty">불러오기 실패: ${esc(e.message)}</div>`; return; }
    }
    drawFx();
  }
  function drawFx() {
    if (S.route !== 'fx') return;
    const rng = prefs.fxRange;
    const cU = cssVar('--ch-u'), cU2 = cssVar('--ch-u2'), cFx = cssVar('--ch-fx'), cFut = cssVar('--ch-fut');
    const main = [], prem = [];
    let note = '', daily = false;
    if (['1d', '7d', '30d'].includes(rng)) {
      const d = S.fxs[rng];
      if (!d) return;
      const gap = { '1d': 12 * 60e3, '7d': 2 * 3600e3, '30d': 6 * 3600e3 }[rng];
      main.push({ x: d.upbit.t, y: d.upbit.v, color: cU, w: 2.2, name: '테더 업비트', main: true, fmt: (v) => fFix(v, 1) });
      main.push({ x: d.bithumb.t, y: d.bithumb.v, color: cU2, w: 1.2, name: '테더 빗썸', fmt: (v) => fFix(v, 1) });
      main.push({ x: d.fx.t, y: d.fx.v, color: cFx, w: 1.6, name: '원/달러 현물', fmt: (v) => fFix(v, 2) });
      const rec = d.rec || { t: [] };
      const fr = rec.fr || [];
      const rtT = [];
      rec.t.forEach((t, i) => { if (ok(fr[i])) rtT.push(t); });
      const pts = rec.t.map((t, i) => (ok(fr[i]) ? [t, fr[i]] : null)).filter(Boolean);
      let nDelayed = 0;
      rec.t.forEach((t, i) => {
        if (!ok(rec.f1[i]) || ok(fr[i])) return;
        const x = t - 1200e3;   // 20분 늦게 받은 값 → 실제 체결 시각으로
        const j = bisect(rtT, x);
        if (j >= 0 && Math.abs(rtT[j] - x) < 3 * 60e3) return;   // 그 시각에 실시간 기록이 있으면 실시간을 씀
        pts.push([x, rec.f1[i]]); nDelayed++;
      });
      pts.sort((a, b) => a[0] - b[0]);
      const ft = pts.map((p) => p[0]), fv = pts.map((p) => p[1]);
      if (ft.length) main.push({ x: ft, y: fv, color: cFut, w: 1.8, name: rtT.length ? '달러선물 (실시간 기록)' : '달러선물 (실제 체결 시각)', fmt: (v) => fFix(v, 2) });
      note = !ft.length ? '달러선물 선은 대시보드를 켜 두면 1분마다 기록되어 그려집니다 (무료 공개 이력이 없음). 선물 장이 열린 시간에만 쌓입니다.' :
        rtT.length && !nDelayed ? '달러선물은 한국투자증권 실시간 체결가를 1분마다 기록한 값입니다.' :
        rtT.length ? '달러선물: 실시간 연결 동안은 실시간 체결가, 그 밖의 시간은 20분 늦게 온 시세를 실제 체결 시각으로 옮겨 그렸습니다.' :
        '달러선물은 20분 늦게 오는 시세를 실제 체결 시각으로 옮겨 그렸습니다 (이 PC가 켜져 있던 동안 1분마다 기록).';
      const fxa = alignTo(d.upbit.t, d.fx.t, d.fx.v, gap);
      prem.push({ x: d.upbit.t, y: d.upbit.v.map((v, i) => (fxa[i] ? v / fxa[i] - 1 : null)), color: cU, w: 2, name: '테더 ÷ 환율 − 1', main: true, fill: cssVar('--ch-fill-u') });
      if (ft.length) {
        const fa = alignTo(d.upbit.t, ft, fv, rng === '1d' ? 6 * 60e3 : gap);
        prem.push({ x: d.upbit.t, y: d.upbit.v.map((v, i) => (fa[i] ? v / fa[i] - 1 : null)), color: cFut, w: 1.6, name: '테더 ÷ 달러선물 − 1', gaps: true });
      }
    } else {
      if (!S.hist) { $('#fxChart').innerHTML = '<div class="ch-empty">불러오는 중…</div>'; return; }
      let rows = (S.hist.rows || []).filter((r) => r.fx);
      if (rng !== 'all') rows = rows.slice(-Number(rng));
      const nw = fxNow();
      if (nw.fx && nw.uu) rows = [...rows, { d: null, u: nw.uu, fx: nw.fx }];
      const x = rows.map((r) => (r.d ? Date.parse(r.d + 'T00:00:00Z') : Date.now()));
      main.push({ x, y: rows.map((r) => r.u || null), color: cU, w: 2, name: '테더 업비트 (일별)', main: true, gaps: true, fmt: (v) => fFix(v, 1) });
      main.push({ x, y: rows.map((r) => r.fx), color: cFx, w: 1.5, name: '원/달러 (일별)', fmt: (v) => fFix(v, 1) });
      prem.push({ x, y: rows.map((r) => (r.u ? r.u / r.fx - 1 : null)), color: cU, w: 1.8, name: '테더 ÷ 환율 − 1', main: true, gaps: true, fill: cssVar('--ch-fill-u') });
      daily = true;
      note = '1년·전체는 일별 종가입니다. 업비트 USDT 원화 시세는 공개 이력이 2023년 이후만 있고, 달러선물 일별 이력은 무료 출처가 없어 24시간·7일·30일에서만 보입니다.';
    }
    $('#fcSub').textContent = '원/USDT · 원/달러 · ' + ({ '1d': '5분', '7d': '1시간', '30d': '4시간' }[rng] || '일별') + ' 종가';
    lineChart($('#fxChart'), { series: main, yfmt: (v) => fFix(v, 1), yaxis: axisNum, daily, endLabel: !isMobile(), empty: '데이터 없음' });
    $('#fxLegend').innerHTML = legend(main.map((s) => [s.color, s.name])) + `<span class="muted" style="flex-basis:100%">${esc(note)}</span>`;
    const pv = prem[0] ? prem[0].y.filter(ok).slice().sort((a, b) => a - b) : [];
    lineChart($('#fpChart'), {
      series: prem, daily, yfmt: (v) => fPct(v, 2) + '%', yaxis: axisPct,
      bands: pv.length > 10 ? [{ y0: quant(pv, 0.1), y1: quant(pv, 0.9), color: cssVar('--ch-band') }] : [],
      hlines: [{ y: 0, color: cssVar('--ch-zero'), dash: [5, 4] }], empty: '데이터 없음',
    });
    $('#fpLegend').innerHTML = legend(prem.map((s) => [s.color, s.name])) + (pv.length > 10 ? legend([['', '이 기간 80% 구간', 'band']]) : '');
  }

  // 테더 + 달러선물 계산기
  function tfCalc() {
    const { fut, F, src, rt, live, usdt } = fxNow();
    const q0 = usdt[prefs.tfDom] || {};
    const side = prefs.tfSide === 'short' ? -1 : 1;
    const n = Math.max(1, Math.round(Number(prefs.tfN) || 1));
    const q = n * FUT_UNIT;
    const Ua = q0.a, Ub = q0.b;
    if (!Ua || !Ub || !F) return null;
    const Uin = side > 0 ? Ua : Ub;
    // 실시간 호가가 있으면 선물도 호가로: 선물 매도 = 매수호가, 선물 매수 = 매도호가
    const Fb = rt && fut.bid ? fut.bid : F, Fa = rt && fut.ask ? fut.ask : F;
    const Fin = side > 0 ? Fb : Fa, Fout = side > 0 ? Fa : Fb;
    const s0 = Uin - Fin;
    const f = fees();
    const fd = (f[prefs.tfDom] ?? 0.05) / 100, ff = (f.krxfut ?? 0.003) / 100;
    const feeU = q * Ua * fd + q * Ub * fd, feeF = FUT_UNIT * n * (Fin + Fout) * ff;
    const fee = feeU + feeF;
    const be = fee / q;
    const instant = -(Ua - Ub) * q - (Fa - Fb) * FUT_UNIT * n - fee;
    const delta = Math.abs(Number(prefs.tfDelta) || 0);
    const pnlAt = (dSpread) => side * q * dSpread - fee;   // dSpread = 정리할 때 괴리 − 진입 괴리
    return { side, n, q, Ua, Ub, Uin, F: Fin, Fa, Fb, f1: fut.f1, src, rt, live, s0, fd, ff, feeU, feeF, fee, be, instant, delta, pnlAt, krw: q * Uin };
  }
  function renderTfCalc(full) {
    const box = $('#tfCalc');
    if (full || !box.firstChild) {
      box.innerHTML = `
        <div class="card-h"><div><h2>계산해 보기</h2><p class="sub" id="tfSub">KRX 미국달러선물 1계약 = 1만 달러</p></div></div>
        <div class="tf-in">
          <div class="fld"><span>방향</span><div class="seg" id="tfSide"><button data-v="long">테더 매수 + 선물 매도</button><button data-v="short">테더 매도 + 선물 매수</button></div></div>
          <div class="fld"><span>선물 계약 수</span><div class="stepper"><button data-d="-1">−</button><input id="tfN" class="num" inputmode="numeric" value="${prefs.tfN}"><button data-d="1">+</button></div></div>
          <div class="fld"><span>테더 거래소</span><div class="seg" id="tfDom"><button data-v="upbit">업비트</button><button data-v="bithumb">빗썸</button></div></div>
          <div class="fld"><span id="tfDeltaL">목표 (원)</span><input class="inp r num" id="tfDelta" style="width:110px" value="${prefs.tfDelta}"></div>
        </div>
        <div class="tf-grid">
          <div class="tf-box"><div class="l">테더 수량 · 필요 원화</div><div class="v num" id="tfQ">—</div><div class="s" id="tfQS"></div></div>
          <div class="tf-box"><div class="l">진입 가격 (테더 / 선물)</div><div class="v num" id="tfPx">—</div><div class="s" id="tfPxS"></div></div>
          <div class="tf-box"><div class="l">진입 괴리 (테더 − 선물)</div><div class="v num" id="tfS0">—</div><div class="s" id="tfS0S"></div></div>
          <div class="tf-box"><div class="l">왕복 수수료</div><div class="v num" id="tfFee">—</div><div class="s" id="tfFeeS"></div></div>
          <div class="tf-box"><div class="l">본전 (괴리 변화)</div><div class="v num" id="tfBe">—</div><div class="s" id="tfBeS"></div></div>
          <div class="tf-box res"><div class="l" id="tfResL">목표 도달 시</div><div class="v num" id="tfRes">—</div><div class="s" id="tfResS"></div></div>
        </div>
        <div class="tscroll" style="margin-top:14px"><table class="t" id="tfSens"></table></div>
        <div class="btn-row"><button class="btn ink" id="tfRec">이 값으로 포지션 기록</button><span class="note" style="margin:0;align-self:center">환율 방향과 무관하게 괴리 변화만 손익이 됩니다 (테더 수량 = 1만 달러 × 계약 수일 때)</span></div>`;
      const segSet = (id, key) => $$(`#${id} button`).forEach((b) => { b.classList.toggle('on', b.dataset.v === prefs[key]); b.onclick = () => { prefs[key] = b.dataset.v; savePrefs(); $$(`#${id} button`).forEach((x) => x.classList.toggle('on', x === b)); renderTfCalc(false); }; });
      segSet('tfSide', 'tfSide'); segSet('tfDom', 'tfDom');
      const nEl = $('#tfN');
      $$('.stepper button', box).forEach((b) => (b.onclick = () => { prefs.tfN = Math.max(1, Math.min(500, (Number(prefs.tfN) || 1) + Number(b.dataset.d))); nEl.value = prefs.tfN; savePrefs(); renderTfCalc(false); }));
      nEl.oninput = () => { const v = parseInt(nEl.value.replace(/[^\d]/g, ''), 10); if (v > 0) { prefs.tfN = Math.min(500, v); savePrefs(); renderTfCalc(false); } };
      $('#tfDelta').oninput = (e) => { const v = parseNum(e.target.value); if (v != null && isFinite(v)) { prefs.tfDelta = Math.abs(v); savePrefs(); renderTfCalc(false); } };
      $('#tfRec').onclick = () => { const c = tfCalc(); openTfForm(c ? { side: prefs.tfSide, dom: prefs.tfDom, q: c.q, u0: c.Uin, n: c.n, f0: Math.round(c.F * 100) / 100 } : { side: prefs.tfSide, dom: prefs.tfDom }); };
    }
    const c = tfCalc();
    const set = (id, txt, cls) => { const el = $(id); el.textContent = txt; if (cls !== undefined) el.className = cls; };
    if (!c) { set('#tfQ', '—'); set('#tfQS', '시세 받는 중…'); return; }
    const long = c.side > 0;
    set('#tfSub', `KRX 미국달러선물 1계약 = 1만 달러 · 선물은 ${c.rt ? '한국투자증권 실시간 호가' : c.live ? '20분 지연 시세로 만든 추정가' : '마지막 체결가(장 마감)'} 사용`);
    set('#tfDeltaL', long ? '목표: 괴리가 몇 원 벌어지면' : '목표: 괴리가 몇 원 좁혀지면');
    set('#tfQ', `${c.q.toLocaleString('ko-KR')} USDT`);
    set('#tfQS', `≈ ${fMan(c.krw)} · 선물 ${c.n}계약 증거금 별도`);
    set('#tfPx', `${fFix(c.Uin, 1)} / ${fFix(c.F, 2)}`);
    set('#tfPxS', `테더 ${long ? '매도호가로 매수' : '매수호가로 매도'} · 선물 ${c.rt ? (long ? '매수호가로 매도' : '매도호가로 매수') + ' (실시간)' : (c.live ? '추정가' : '마지막 체결가(장 마감)') + ` · 20분 전 ${fFix(c.f1, 1)}`}`);
    set('#tfS0', fSigned(c.s0, 2, '원'), 'v num ' + sgn(c.s0, 0.005));
    set('#tfS0S', `바로 정리하면 ${fWon(c.instant)} (테더 호가 차 ${fFix(c.Ua - c.Ub, 1)}원${c.rt ? ` + 선물 호가 차 ${fFix(c.Fa - c.Fb, 2)}원` : ''} + 수수료)`);
    set('#tfFee', fWon(-c.fee));
    set('#tfFeeS', `테더 ${(c.fd * 100).toFixed(3)}% ×2 = ${fWon(c.feeU, false)} · 선물 ${(c.ff * 100).toFixed(4)}% ×2 = ${fWon(c.feeF, false)}`);
    set('#tfBe', `${long ? '+' : '−'}${c.be.toFixed(2)}원`);
    set('#tfBeS', `괴리가 진입 때보다 ${c.be.toFixed(2)}원 넘게 ${long ? '벌어져야' : '좁혀져야'} 이익`);
    const dS = c.side * c.delta;
    set('#tfResL', `괴리 ${fSigned(c.s0, 2)} → ${fSigned(c.s0 + dS, 2)}원 이 되면`);
    const pr = c.pnlAt(dS);
    set('#tfRes', fWon(pr), 'v num ' + sgn(pr, 0));
    set('#tfResS', `수수료 뺀 손익 · 1원 움직일 때마다 ${fWon(c.q, false)}`);
    const steps = [-5, -3, -2, -1, 0, 1, 2, 3, 5];
    $('#tfSens').innerHTML = `<thead><tr><th class="l">정리할 때 괴리</th>${steps.map((d) => `<th>${fSigned(c.s0 + d, 1)}<div class="muted" style="font-weight:500">${d === 0 ? '그대로' : fSigned(d, 0) + '원'}</div></th>`).join('')}</tr></thead>
      <tbody><tr><td class="l">손익 (수수료 포함)</td>${steps.map((d) => { const v = c.pnlAt(d); return `<td class="${sgn(v, 0)}"><b>${fWon(v)}</b></td>`; }).join('')}</tr></tbody>`;
  }

  // ════════════════════ 포지션 ════════════════════
  function posCard(x) {
    const p = x.p, l = x.live || {};
    const acts = `<span class="acts"><button class="link" data-edit="${esc(p.id)}">수정</button><button class="link danger" data-del="${esc(p.id)}">삭제</button></span>`;
    if (p.kind === 'tf') {
      const head = `<div class="pcard-h"><b>테더 + 달러선물</b><span class="pill ghost">${p.side === 'short' ? '테더 매도 · 선물 매수' : '테더 매수 · 선물 매도'}</span><span class="pill ghost">${EX[p.dom] || ''}</span>${acts}</div>`;
      if (!l.ok) return `<div class="card pcard">${head}<div class="muted">${esc(l.err || '계산 불가')}</div></div>`;
      const tgt = Number(p.target_won) || 0;
      const prog = tgt > 0 ? Math.max(0, Math.min(1, l.total / tgt)) : null;
      return `<div class="card pcard">${head}
        <div class="pnl num ${sgn(l.total, 0)}">${fWon(l.total)}<small>${fPctU(l.ret, 3)} · ${l.days.toFixed(1)}일</small></div>
        ${prog != null ? `<div class="prog"><i style="width:${(prog * 100).toFixed(0)}%"></i></div><div class="prog-l"><span>목표 ${fWon(tgt)}</span><span>${(prog * 100).toFixed(0)}%</span></div>` : ''}
        <div class="pm">
          <div>테더 손익<b class="${sgn(l.usdt_pnl, 0)}">${fWon(l.usdt_pnl)}</b></div>
          <div>선물 손익<b class="${sgn(l.fut_pnl, 0)}">${fWon(l.fut_pnl)}</b></div>
          <div>수수료<b>${fWon(-l.fee)}</b></div>
          <div>진입 괴리<b>${l.spread0 != null ? fSigned(l.spread0, 2, '원') : '—'}</b></div>
          <div>지금 괴리<b>${fSigned(l.spread, 2, '원')}</b></div>
          <div>헷지 비율<b>${l.hedge != null ? (l.hedge * 100).toFixed(0) + '%' : '—'}</b></div>
        </div>
        <p class="note" style="margin-top:0">테더 ${fNum(Number(p.q), 2)} USDT @ ${fFix(Number(p.u0), 1)} · 선물 ${p.n || 0}계약 @ ${fFix(Number(p.f0), 1)} · 선물은 ${l.Fsrc === 'rt' ? `실시간 ${p.side === 'short' ? '매수호가' : '매도호가'}` : l.Fsrc === 'est' ? '추정가' : l.Fsrc === 'delayed' ? '20분 지연가' : '마지막 체결가'} ${fFix(l.F, 2)} 기준</p></div>`;
    }
    const head = `<div class="pcard-h"><b>${esc(p.coin)}</b><span class="pill ghost">${EX[p.dom]} × ${EX[p.ovs]}</span>${p.memo ? `<span class="muted">${esc(p.memo)}</span>` : ''}${acts}</div>`;
    if (!l.ok) return `<div class="card pcard" data-coin="${esc(p.coin)}">${head}<div class="muted">${esc(l.err || '계산 불가')}</div></div>`;
    const g = l.tv_gain, tg = (l.target ?? 0.5) / 100;
    const prog = Math.max(0, Math.min(1, g / (tg || 1)));
    const liq = l.liq_buf == null ? '—' : `<span style="${l.liq_buf < 0.1 ? 'color:var(--danger)' : l.liq_buf < 0.15 ? 'color:var(--warn)' : ''}">${(l.liq_buf * 100).toFixed(1)}%</span>`;
    const warn = (Math.abs(1 - l.hedge) > 0.02 ? ' <span class="bd warn" data-tip="숏 수량과 국내 수량이 2% 넘게 다릅니다">헷지≠</span>' : '') + (l.warn ? ' <span class="bd danger">유의</span>' : '') + (l.dep === false || l.wd === false ? ' <span class="bd danger">입출금</span>' : '');
    const tip = [`국내 손익 ${fWon(l.dom_pnl)}`, `해외 숏 ${fNum(l.short_usdt, 2)} USDT (${fWon(l.short_usdt * l.U)})`, `누적 펀딩 ${fNum(l.fund_usdt, 2)} USDT (${l.fund_n}회)`, `담보 환차 ${fWon(l.coll_fx)}`, `본전 탈출 테더값 ${l.be_T.toFixed(2)}`, `목표 탈출 테더값 ${l.target_T.toFixed(2)}`, l.liq ? `숏 청산가 약 ${fUSD(l.liq)} USDT (현재 ${fUSD(l.mark)})` : '청산가: 담보·레버리지 입력 시 계산'].join('\n');
    return `<div class="card pcard click" data-coin="${esc(p.coin)}">${head}
      <div class="pnl num ${sgn(l.total, 0)}" data-tip="${esc(tip)}">${fWon(l.total)}<small>${fPctU(l.ret)} · ${l.days.toFixed(1)}일${warn}</small></div>
      <div class="prog"><i style="width:${(prog * 100).toFixed(0)}%;${g >= tg ? 'background:var(--good)' : ''}"></i></div>
      <div class="prog-l"><span>테더값 수익 <b class="${sgn(g)}">${fPctU(g)}</b></span><span>목표 +${(tg * 100).toFixed(2)}%</span></div>
      <div class="pm">
        <div>진입 테더값<b>${l.Te.toFixed(2)}</b></div>
        <div>지금 탈출 테더값<b>${l.Tx.toFixed(2)}</b></div>
        <div>탈출 김프<b class="${sgn(l.kx)}">${fPctU(l.kx)}</b></div>
        <div>누적 펀딩<b class="${sgn(l.fund_usdt, 0)}">${fNum(l.fund_usdt, 2)} USDT</b></div>
        <div>펀딩 / 하루<b class="${sgn(l.fday, 0)}">${fPctU(l.fday, 3)}</b></div>
        <div>청산 여유<b>${liq}</b></div>
      </div></div>`;
  }
  function renderPositions(force) {
    if (S.posHover && !force) return;
    const tot = S.posLive.reduce((a, x) => a + (x.live && x.live.ok ? x.live.total : 0), 0);
    $('#posSum').innerHTML = S.posLive.length ? `총 평가 <b class="${sgn(tot, 0)}">${fWon(tot)}</b> · ${S.posLive.length}개` : '';
    $('#posGrid').innerHTML = S.posLive.length ? S.posLive.map(posCard).join('') :
      `<div class="card pos-empty"><div class="empty" style="padding:30px 10px">
        <div style="font-size:16px;font-weight:800;color:var(--text);margin-bottom:6px">기록된 포지션이 없습니다</div>
        진입한 내용을 적어 두면 지금 정리할 때 손익·누적 펀딩·청산 여유를 계속 계산하고, 목표에 닿으면 알려 줍니다.<br>
        <b>코인 김프</b>: 국내 현물 매수 + 해외 선물 숏 · <b>테더·달러선물</b>: 테더 매수 + 달러선물 매도 (또는 반대)</div></div>`;
  }
  async function deletePos(id) {
    const x = S.posLive.find((q) => q.p.id === id);
    if (!x) return;
    const name = x.p.kind === 'tf' ? '테더 + 달러선물' : x.p.coin;
    if (!confirm(`${name} 포지션 기록을 삭제할까요? (거래소 주문과는 무관하며 기록만 지웁니다)`)) return;
    await api('/api/positions/delete', { id });
    toast({ level: 'ok', title: '포지션 기록 삭제됨', ttl: 2000 });
  }
  function bindPosContainer(el) {
    el.addEventListener('mouseenter', () => { S.posHover = true; });
    el.addEventListener('mouseleave', () => { S.posHover = false; });
    el.addEventListener('click', (e) => {
      const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
      if (ed) { e.stopPropagation(); const x = S.posLive.find((q) => q.p.id === ed.dataset.edit); if (x) (x.p.kind === 'tf' ? openTfForm : openPositionForm)(x.p); return; }
      if (del) { e.stopPropagation(); deletePos(del.dataset.del); return; }
      const card = e.target.closest('.pcard[data-coin]');
      if (card) selectCoin(card.dataset.coin);
    });
  }

  const localDT = (ms) => { const d = new Date(ms || Date.now()); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  const exOpt = (list, sel) => list.map((k) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${EX[k]}</option>`).join('');
  const numOf = (id) => parseNum($(id).value);

  function openPositionForm(p = {}) {
    const isNew = !p.id;
    const v = (k, d = '') => (p[k] ?? d);
    openModal(isNew ? '코인 김프 포지션 기록' : '포지션 수정', `
      <div class="form">
        <div class="fld-h">기본</div>
        <label class="fld"><span>코인</span><input class="inp" id="pCoin" value="${esc(v('coin', prefs.sel || ''))}"></label>
        <label class="fld"><span>국내 거래소</span><select class="inp" id="pDom">${exOpt(['upbit', 'bithumb'], v('dom', prefs.dom))}</select></label>
        <label class="fld"><span>해외 거래소</span><select class="inp" id="pOvs">${exOpt(['binance', 'bybit', 'okx'], v('ovs', prefs.ovs))}</select></label>
        <div class="fld-h">국내 현물 매수</div>
        <label class="fld"><span>수량 (코인 개수)</span><input class="inp r num" id="pQd" value="${v('qd')}"></label>
        <label class="fld"><span>평균 매수가 (원)</span><input class="inp r num" id="pPd" value="${v('pd')}"></label>
        <label class="fld"><span>진입 때 USDT 원화가 <small>김프 계산용</small></span><input class="inp r num" id="pU0" value="${v('u0', S.snap?.U ? S.snap.U.toFixed(2) : '')}"></label>
        <div class="fld-h">해외 선물 숏</div>
        <label class="fld"><span>숏 수량 (코인 개수) <small>1000PEPE면 PEPE 개수로</small></span><input class="inp r num" id="pQs" value="${v('qs')}"></label>
        <label class="fld"><span>평균 숏 가격 (USDT, 코인 1개)</span><input class="inp r num" id="pPs" value="${v('ps')}"></label>
        <label class="fld"><span>진입 시각</span><input class="inp" type="datetime-local" id="pOpened" value="${localDT(p.opened)}"></label>
        <label class="fld"><span>해외 담보 (USDT) <small>선택</small></span><input class="inp r num" id="pMargin" value="${v('margin')}"></label>
        <label class="fld"><span>레버리지 (배) <small>담보 없을 때</small></span><input class="inp r num" id="pLev" value="${v('lev')}"></label>
        <label class="fld"><span>유지증거금률 % <small>비우면 기본값</small></span><input class="inp r num" id="pMmr" value="${v('mmr')}"></label>
        <div class="fld-h">목표·알림</div>
        <label class="fld"><span>목표 수익 % <small>진입 테더값 대비</small></span><input class="inp r num" id="pTarget" value="${v('target', S.settings?.target_pct ?? 0.5)}"></label>
        <label class="fld"><span>손절 % <small>선택, 예: −1</small></span><input class="inp r num" id="pStop" value="${v('stop')}"></label>
        <label class="fld"><span>받은 펀딩 USDT <small>비우면 자동 추정</small></span><input class="inp r num" id="pFund" value="${v('funding_manual')}"></label>
        <label class="fld full"><span>메모</span><input class="inp" id="pMemo" value="${esc(v('memo'))}"></label>
      </div>
      <p class="note">이 기록은 이 PC의 data 폴더에만 저장되며 거래소 주문과는 무관합니다. 손익은 국내 매수호가·해외 매도호가로 지금 정리한다고 가정해 계산합니다.</p>`,
    [{ t: '취소' }, { t: isNew ? '기록' : '저장', primary: true, fn: async () => {
      const body = {
        id: p.id, coin: $('#pCoin').value.trim().toUpperCase(), dom: $('#pDom').value, ovs: $('#pOvs').value,
        qd: numOf('#pQd'), pd: numOf('#pPd'), u0: numOf('#pU0'), qs: numOf('#pQs'), ps: numOf('#pPs'),
        opened: new Date($('#pOpened').value).getTime() || Date.now(), margin: numOf('#pMargin'), lev: numOf('#pLev'), mmr: numOf('#pMmr'),
        target: numOf('#pTarget'), stop: numOf('#pStop'), funding_manual: numOf('#pFund'), memo: $('#pMemo').value.trim(),
      };
      if (!body.coin || !body.qd || !body.pd || !body.qs || !body.ps) { toast({ level: 'warn', title: '코인·수량·평단을 입력하세요', ttl: 3000 }); return false; }
      await api('/api/positions', body);
      toast({ level: 'ok', title: isNew ? '포지션 기록됨' : '포지션 저장됨', ttl: 2000 });
      closeDrawer(); location.hash = '#/pos';
    } }], 'wide');
  }
  function openTfForm(p = {}) {
    const isNew = !p.id;
    const v = (k, d = '') => (p[k] ?? d);
    openModal(isNew ? '테더 + 달러선물 포지션 기록' : '테더 + 달러선물 수정', `
      <div class="form">
        <div class="fld-h">방향</div>
        <label class="fld"><span>방향</span><select class="inp" id="tSide"><option value="long" ${v('side', 'long') !== 'short' ? 'selected' : ''}>테더 매수 + 달러선물 매도</option><option value="short" ${v('side') === 'short' ? 'selected' : ''}>테더 매도 + 달러선물 매수</option></select></label>
        <label class="fld"><span>테더 거래소</span><select class="inp" id="tDom">${exOpt(['upbit', 'bithumb'], v('dom', 'upbit'))}</select></label>
        <label class="fld"><span>진입 시각</span><input class="inp" type="datetime-local" id="tOpened" value="${localDT(p.opened)}"></label>
        <div class="fld-h">테더 (USDT)</div>
        <label class="fld"><span>수량 (USDT)</span><input class="inp r num" id="tQ" value="${v('q')}"></label>
        <label class="fld"><span>평균 체결가 (원)</span><input class="inp r num" id="tU0" value="${v('u0')}"></label>
        <span></span>
        <div class="fld-h">KRX 미국달러선물</div>
        <label class="fld"><span>계약 수 <small>1계약 = 1만 달러</small></span><input class="inp r num" id="tN" value="${v('n')}"></label>
        <label class="fld"><span>평균 체결가 (원)</span><input class="inp r num" id="tF0" value="${v('f0')}"></label>
        <span></span>
        <div class="fld-h">알림 <small class="muted">— 총 손익(수수료 포함)이 닿으면 알려 줍니다</small></div>
        <label class="fld"><span>목표 손익 (원) <small>선택</small></span><input class="inp r num" id="tTgt" value="${v('target_won')}"></label>
        <label class="fld"><span>손절 손익 (원) <small>선택, 예: 50000</small></span><input class="inp r num" id="tStop" value="${v('stop_won')}"></label>
        <label class="fld"><span>메모</span><input class="inp" id="tMemo" value="${esc(v('memo'))}"></label>
      </div>
      <p class="note">선물 손익은 무료 공개 시세(20분 지연)로 만든 추정가 기준입니다. 정확한 값은 증권사 HTS·MTS에서 확인하세요.</p>`,
    [{ t: '취소' }, { t: isNew ? '기록' : '저장', primary: true, fn: async () => {
      const body = {
        id: p.id, kind: 'tf', side: $('#tSide').value, dom: $('#tDom').value, q: numOf('#tQ'), u0: numOf('#tU0'),
        n: numOf('#tN'), f0: numOf('#tF0'), opened: new Date($('#tOpened').value).getTime() || Date.now(),
        target_won: numOf('#tTgt'), stop_won: numOf('#tStop'), memo: $('#tMemo').value.trim(),
      };
      if (!body.q || !body.u0) { toast({ level: 'warn', title: '테더 수량과 체결가를 입력하세요', ttl: 3000 }); return false; }
      await api('/api/positions', body);
      toast({ level: 'ok', title: isNew ? '포지션 기록됨' : '포지션 저장됨', ttl: 2000 });
      location.hash = '#/pos';
    } }], 'wide');
  }

  // ════════════════════ 알림 ════════════════════
  async function loadEvents() { try { const d = await api('/api/alerts'); S.events = d.events || []; } catch (e) { /* noop */ } }
  function renderLog() {
    const el = $('#logPane');
    const ev = S.events.slice().reverse();
    if (!ev.length) { el.innerHTML = '<div class="empty">아직 울린 알림이 없습니다.<br>왼쪽에서 조건을 추가하세요.</div>'; return; }
    const LV = { entry: ['entry', '진입'], exit: ['exit', '탈출'], warn: ['warn', '경고'], danger: ['danger', '위험'], info: ['info', '정보'] };
    el.innerHTML = `<div class="tscroll" style="max-height:640px"><table class="t"><tbody>
      ${ev.map((e) => `<tr class="${e.coin ? 'click' : ''}" data-coin="${esc(e.coin || '')}"><td class="l muted" style="width:1%">${fDT(e.ts)}</td><td class="l" style="width:1%"><span class="bd ${(LV[e.level] || LV.info)[0]}">${(LV[e.level] || LV.info)[1]}</span></td><td class="l" style="white-space:normal"><b>${esc(e.title)}</b><div class="muted" style="font-size:12px">${esc(e.body)}</div></td></tr>`).join('')}</tbody></table></div>`;
    $$('tr[data-coin]', el).forEach((tr) => tr.dataset.coin && (tr.onclick = () => selectCoin(tr.dataset.coin)));
    const maxId = Math.max(...S.events.map((e) => e.id || 0));
    if (S.snap && S.snap.unread) api('/api/alerts/read', { upto: maxId }).catch(() => {});
  }
  const METRIC = { kin: '진입김프 %', kout: '탈출김프 %', klast: '체결김프 %', kfx: '환율김프 %', tv: '탈출 테더값 (원)' };
  function renderRules() {
    const el = $('#rulesPane');
    const a = S.settings?.alerts || {};
    const rules = a.rules || [];
    const tg = S.settings?.telegram || {};
    const notifState = !('Notification' in window) ? '이 브라우저는 미지원' : !window.isSecureContext ? '휴대폰(내부 IP 접속)은 시스템 알림 불가 → 텔레그램 권장' : Notification.permission === 'granted' ? '허용됨' : Notification.permission === 'denied' ? '차단됨 (주소창 왼쪽 자물쇠에서 허용)' : '아직 묻지 않음';
    el.innerHTML = `
      <div style="display:flex;flex-wrap:wrap;gap:10px 18px;align-items:center;margin-bottom:16px">
        <label class="check"><input type="checkbox" id="aOn" ${a.enabled !== false ? 'checked' : ''}>알림 사용</label>
        <label class="check" data-tip="포지션 목표 도달·손절·청산 여유 10% 미만·펀딩 마이너스·유의/입출금 중단 · 테더+선물 목표/손절 손익"><input type="checkbox" id="aPos" ${a.position !== false ? 'checked' : ''}>포지션 자동 감시</label>
        <label class="check" data-tip="테더 1시간 0.5% 이상 변동, 거래소 데이터 30초 이상 끊김"><input type="checkbox" id="aSys" ${a.system !== false ? 'checked' : ''}>시스템 경고</label>
        <label class="check"><input type="checkbox" id="aLo" ${a.btc_pct_low ? 'checked' : ''}>BTC 환율김프 1년 하위 <input class="inp r num" id="aLoV" style="width:54px;height:28px" value="${a.btc_pct_low || 20}">% 이하</label>
        <label class="check"><input type="checkbox" id="aHi" ${a.btc_pct_high ? 'checked' : ''}>상위 <input class="inp r num" id="aHiV" style="width:54px;height:28px" value="${a.btc_pct_high ? 100 - a.btc_pct_high : 20}">% 이상</label>
      </div>
      <div class="form rule-form">
        <label class="fld"><span>코인</span><input class="inp" id="rCoin" value="${esc(prefs.sel || 'BTC')}"></label>
        <label class="fld"><span>국내</span><select class="inp" id="rDom">${exOpt(['upbit', 'bithumb'], prefs.dom)}</select></label>
        <label class="fld"><span>해외</span><select class="inp" id="rOvs">${exOpt(['binance', 'bybit', 'okx'], prefs.ovs)}</select></label>
        <label class="fld"><span>지표 (테더 기준)</span><select class="inp" id="rMetric">${Object.entries(METRIC).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
        <label class="fld"><span>조건</span><select class="inp" id="rOp"><option value="le">이하</option><option value="ge">이상</option></select></label>
        <label class="fld"><span>값</span><input class="inp r num" id="rValue" placeholder="-0.3"></label>
        <label class="fld rf-note"><span>메모</span><input class="inp" id="rNote"></label>
        <button class="btn ink" id="rAdd">추가</button>
      </div>
      ${rules.length ? `<div class="tscroll"><table class="t"><thead><tr><th class="l">사용</th><th class="l">코인</th><th class="l">쌍</th><th class="l">조건</th><th class="l">메모</th><th></th></tr></thead><tbody>
        ${rules.map((r, i) => `<tr><td class="l"><input type="checkbox" data-ron="${i}" ${r.enabled !== false ? 'checked' : ''}></td><td class="l"><b>${esc(r.coin)}</b></td><td class="l">${EX[r.dom]} × ${EX[r.ovs]}</td>
          <td class="l">${METRIC[r.metric] || r.metric} ${r.op === 'ge' ? '≥' : '≤'} ${esc(r.value)}</td><td class="l muted">${esc(r.note || '')}</td><td><button class="link danger" data-rdel="${i}">삭제</button></td></tr>`).join('')}</tbody></table></div>` :
        '<p class="note">예) BTC 진입김프 ≤ −0.3% · XRP 탈출 테더값 ≥ 1,370원. 조건이 3초 연속 맞으면 울리고, 기준선 반대로 0.2%p 넘어가야 다시 울립니다.</p>'}
      <p class="note" style="margin-top:16px;line-height:1.8">
        소리: <b>${prefs.sound ? '켜짐' : '꺼짐'}</b> <button class="link" id="rSound">${prefs.sound ? '테스트' : '소리 켜기'}</button> ·
        브라우저 알림: <b>${notifState}</b> ${'Notification' in window && window.isSecureContext && Notification.permission === 'default' ? '<button class="link" id="rNotif">허용하기</button>' : ''} ·
        텔레그램: <b>${tg.enabled && tg.has_token ? '사용 중' : '꺼짐'}</b> <button class="link" id="rTg">설정</button>
        <br>알림은 서버(이 PC)에서 판정하므로 브라우저를 닫아도 텔레그램으로 받을 수 있습니다.</p>`;
    const saveA = (patch) => saveSettings({ alerts: patch }, '알림 설정 저장됨').then(renderRules);
    $('#aOn').onchange = (e) => saveA({ enabled: e.target.checked });
    $('#aPos').onchange = (e) => saveA({ position: e.target.checked });
    $('#aSys').onchange = (e) => saveA({ system: e.target.checked });
    const pctSave = () => saveA({ btc_pct_low: $('#aLo').checked ? Number($('#aLoV').value) || 20 : 0, btc_pct_high: $('#aHi').checked ? 100 - (Number($('#aHiV').value) || 20) : 0 });
    ['#aLo', '#aHi', '#aLoV', '#aHiV'].forEach((id) => ($(id).onchange = pctSave));
    const reload = () => api('/api/settings').then((s) => { S.settings = s; renderRules(); });
    $('#rAdd').onclick = () => {
      const val = parseNum($('#rValue').value);
      const coin = $('#rCoin').value.trim().toUpperCase();
      if (!coin || val == null || !isFinite(val)) { toast({ level: 'warn', title: '코인과 값을 입력하세요', ttl: 2500 }); return; }
      const nr = { id: Math.random().toString(36).slice(2, 10), enabled: true, coin, dom: $('#rDom').value, ovs: $('#rOvs').value, metric: $('#rMetric').value, op: $('#rOp').value, value: val, note: $('#rNote').value.trim() };
      api('/api/alerts/rules', { rules: [...rules, nr] }).then(reload).then(() => { toast({ level: 'ok', title: '알림 규칙 추가됨', ttl: 2000 }); ensureNotifyPermission(); });
    };
    $$('[data-rdel]', el).forEach((b) => (b.onclick = () => api('/api/alerts/rules', { rules: rules.filter((_, i) => i !== Number(b.dataset.rdel)) }).then(reload)));
    $$('[data-ron]', el).forEach((b) => (b.onchange = () => api('/api/alerts/rules', { rules: rules.map((r, i) => (i === Number(b.dataset.ron) ? { ...r, enabled: b.checked } : r)) }).then(() => api('/api/settings')).then((s) => { S.settings = s; })));
    $('#rSound').onclick = () => { prefs.sound = true; savePrefs(); updateSoundBtn(); beep('entry'); renderRules(); };
    const rn = $('#rNotif'); if (rn) rn.onclick = () => Notification.requestPermission().then(renderRules);
    $('#rTg').onclick = () => openSettings('telegram');
  }
  function ensureNotifyPermission() {
    if ('Notification' in window && window.isSecureContext && Notification.permission === 'default') Notification.requestPermission();
    if (!prefs.sound) { prefs.sound = true; savePrefs(); updateSoundBtn(); }
  }

  // ════════════════════ 모달 ════════════════════
  function openModal(title, html, buttons = [{ t: '닫기' }], size = '') {
    const m = $('#modal');
    m.className = 'modal ' + size;
    m.innerHTML = `<div class="m-h">${esc(title)}<button class="ib sm" data-close><svg viewBox="0 0 24 24"><path d="M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z"/></svg></button></div>
      <div class="m-b">${html}</div><div class="m-f">${buttons.map((b, i) => `<button class="btn ${b.primary ? 'ink' : ''}" data-b="${i}">${esc(b.t)}</button>`).join('')}</div>`;
    $('#modalBack').hidden = false;
    const close = () => { $('#modalBack').hidden = true; m.innerHTML = ''; };
    $$('[data-close]', m).forEach((b) => (b.onclick = close));
    $$('[data-b]', m).forEach((b) => (b.onclick = async () => {
      const bt = buttons[Number(b.dataset.b)];
      if (bt.fn) { try { const r = await bt.fn(); if (r === false) return; } catch (e) { toast({ level: 'danger', title: '실패', body: e.message, ttl: 5000 }); return; } }
      close();
    }));
    const first = m.querySelector('input,select');
    if (first && !isMobile()) first.focus();
    return m;
  }
  function openSettings(focus) {
    const s = S.settings || {}, f = s.fees || {}, a = s.alerts || {}, tg = s.telegram || {}, ks = s.kis || {};
    const lan = (S.info && S.info.lan) || [];
    const aliasTxt = Object.entries(s.alias || {}).map(([k, v]) => `${k}=${v}`).join('\n');
    openModal('설정', `
      <div class="form">
        <div class="fld-h">거래 수수료 (테이커, %) <small class="muted">— 등급·쿠폰에 맞게 고치세요</small></div>
        ${['upbit', 'bithumb', 'binance', 'bybit', 'okx', 'krxfut'].map((k) => `<label class="fld"><span>${EX[k]}${k === 'krxfut' ? ' <small>약정금액 대비</small>' : ''}</span><input class="inp r num" data-fee="${k}" value="${f[k] ?? (k === 'krxfut' ? 0.003 : '')}"></label>`).join('')}
        <div class="fld-h">매매 기본값</div>
        <label class="fld"><span>기본 진입금액 (원)</span><input class="inp r num" id="sAmount" value="${(s.amount || 10000000).toLocaleString('ko-KR')}"></label>
        <label class="fld"><span>탈출 목표 % <small>진입 테더값 대비</small></span><input class="inp r num" id="sTarget" value="${s.target_pct ?? 0.5}"></label>
        <label class="fld"><span>진입 표시선 % <small>진입김프 ≤ 이 값이면 초록</small></span><input class="inp r num" id="sEntry" value="${s.entry_mark ?? -0.3}"></label>
        <label class="fld"><span>기본 국내 거래소 <small>알림·기록 기준</small></span><select class="inp" id="sDom">${exOpt(['upbit', 'bithumb'], s.default_pair?.dom)}</select></label>
        <label class="fld"><span>기본 해외 거래소</span><select class="inp" id="sOvs">${exOpt(['binance', 'bybit', 'okx'], s.default_pair?.ovs)}</select></label>
        <span></span>
        <div class="fld-h">알림 세부</div>
        <label class="fld"><span>같은 알림 최소 간격 (초)</span><input class="inp r num" id="sCool" value="${a.cooldown ?? 300}"></label>
        <label class="fld"><span>다시 울릴 때까지 되돌림 (%p)</span><input class="inp r num" id="sHys" value="${a.hysteresis ?? 0.2}"></label>
        <label class="fld"><span>연속 확인 (초)</span><input class="inp r num" id="sConf" value="${a.confirm ?? 3}"></label>
        <div class="fld-h" id="tgSec">텔레그램 알림 <small class="muted">— 휴대폰으로 받기 (브라우저를 닫아도 동작)</small></div>
        <label class="fld"><span>사용</span><select class="inp" id="sTgOn"><option value="0">끄기</option><option value="1" ${tg.enabled ? 'selected' : ''}>켜기</option></select></label>
        <label class="fld"><span>봇 토큰</span><input class="inp" id="sTgTok" value="${esc(tg.token || '')}" placeholder="123456:ABC-..." autocomplete="off"></label>
        <label class="fld"><span>chat id</span><input class="inp" id="sTgChat" value="${esc(tg.chat_id || '')}" placeholder="숫자"></label>
        <div class="fld full"><ol class="steps">
          <li>텔레그램에서 <b>@BotFather</b> → <b>/newbot</b> 으로 봇을 만들고 토큰을 복사합니다.</li>
          <li>만든 봇에게 아무 메시지나 보낸 뒤, 브라우저로 <span class="kbd">https://api.telegram.org/bot토큰/getUpdates</span> 를 열어 <b>chat.id</b> 숫자를 찾습니다.</li>
          <li>위 칸에 넣고 <b>테스트 전송</b>.</li></ol>
          <div class="btn-row"><button class="btn sm" id="sTgTest">테스트 전송</button></div></div>
        <div class="fld-h" id="kisSec">실시간 달러선물 <small class="muted">— 한국투자증권 Open API (시세만 받음, 주문·계좌 조회 안 함)</small></div>
        <label class="fld"><span>사용</span><select class="inp" id="sKisOn"><option value="0">끄기 (20분 지연 시세)</option><option value="1" ${ks.enabled ? 'selected' : ''}>켜기 (실시간)</option></select></label>
        <label class="fld"><span>앱 키 (App Key)</span><input class="inp" type="password" id="sKisKey" value="${esc(ks.appkey || '')}" placeholder="PS로 시작하는 36자리" autocomplete="off" spellcheck="false"></label>
        <label class="fld"><span>앱 시크릿 (App Secret)</span><input class="inp" type="password" id="sKisSec" value="${esc(ks.appsecret || '')}" placeholder="긴 문자열" autocomplete="off" spellcheck="false"></label>
        <label class="fld"><span>서버</span><select class="inp" id="sKisEnv"><option value="real">실전투자 앱 키</option><option value="mock" ${ks.env === 'mock' ? 'selected' : ''}>모의투자 앱 키</option></select></label>
        <label class="fld"><span>야간 시세 <small>KRX 야간시장</small></span><select class="inp" id="sKisNight"><option value="1">받기</option><option value="0" ${ks.night === false ? 'selected' : ''}>받지 않기</option></select></label>
        <label class="fld"><span>종목코드 <small>비우면 근월물 자동</small></span><input class="inp" id="sKisCode" value="${esc(ks.code || '')}" placeholder="자동 (예: A75612)" autocomplete="off"></label>
        <div class="fld full">
          <div class="kis-stat" id="kisStat"><i></i><span>—</span></div>
          <ol class="steps">
            <li>한국투자증권 계좌(국내 선물옵션 거래 가능)로 <b>KIS Developers</b>(apiportal.koreainvestment.com)에서 Open API를 신청하면 <b>앱 키·앱 시크릿</b>이 나옵니다.</li>
            <li>위 칸에 붙여 넣고 사용을 <b>켜기</b>로 바꾼 뒤 <b>저장</b>.</li>
            <li>위 상태가 <b>실시간 수신 중</b>이면 끝. 장이 쉬는 시간엔 "체결 기다리는 중"으로 보이고, 그동안은 20분 지연 시세를 씁니다.</li></ol>
          <div class="note" style="margin:6px 0 0">키는 이 PC의 data 폴더에만 저장되고 한국투자증권 외에는 보내지 않습니다. 한국투자증권은 앱 키 하나당 실시간 연결을 1개만 허용하므로, 같은 키를 쓰는 다른 프로그램과 동시에 쓰면 연결이 끊길 수 있습니다.</div>
          <div class="btn-row"><button class="btn sm" id="sKisRe">저장하고 다시 연결</button></div></div>
        <div class="fld-h">코인 매핑 <small class="muted">— 국내·해외 티커가 다르거나 다른 코인일 때</small></div>
        <label class="fld"><span>표에서 뺄 코인 <small>쉼표로 구분</small></span><textarea class="inp" id="sExclude">${esc((s.exclude || []).join(', '))}</textarea></label>
        <label class="fld" style="grid-column:span 2"><span>별칭 <small>국내=해외, 한 줄에 하나</small></span><textarea class="inp" id="sAlias">${esc(aliasTxt)}</textarea></label>
        <div class="fld-h">접속 정보</div>
        <div class="fld full"><span>이 PC: <b>http://localhost:${S.info?.port || location.port}</b> · 휴대폰(같은 와이파이): ${lan.map((u) => `<b>${esc(u)}</b>`).join(' / ') || '—'}<br>데이터 폴더: <span class="muted">${esc(S.info?.data_dir || '')}</span> · 버전 ${esc(S.info?.version || '')}</span></div>
      </div>`,
    [{ t: '취소' }, { t: '저장', primary: true, fn: async () => {
      const num = (id, d) => { const v = parseNum($(id).value); return v != null && isFinite(v) ? v : d; };
      const feesP = {};
      $$('[data-fee]').forEach((i) => (feesP[i.dataset.fee] = num(`[data-fee="${i.dataset.fee}"]`, i.dataset.fee === 'krxfut' ? 0.003 : 0.05)));
      const alias = {};
      $('#sAlias').value.split('\n').map((l) => l.trim()).filter(Boolean).forEach((l) => { const [k, v] = l.split('=').map((x) => x.trim().toUpperCase()); if (k && v) alias[k] = v; });
      await saveSettings({
        fees: feesP, amount: num('#sAmount', 1e7), target_pct: num('#sTarget', 0.5), entry_mark: num('#sEntry', -0.3),
        default_pair: { dom: $('#sDom').value, ovs: $('#sOvs').value },
        alerts: { cooldown: num('#sCool', 300), hysteresis: num('#sHys', 0.2), confirm: Math.max(1, Math.round(num('#sConf', 3))) },
        telegram: { enabled: $('#sTgOn').value === '1', token: $('#sTgTok').value.trim(), chat_id: $('#sTgChat').value.trim() },
        kis: kisPatch(),
        exclude: $('#sExclude').value.split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter(Boolean), alias,
      }, '설정 저장됨');
      if (S.drawerOpen) renderDetail();
      if (S.route === 'fx') renderTfCalc(false);
    } }], 'wide');
    $('#sTgTest').onclick = async () => {
      await saveSettings({ telegram: { enabled: $('#sTgOn').value === '1', token: $('#sTgTok').value.trim(), chat_id: $('#sTgChat').value.trim() } }, null);
      const r = await api('/api/alerts/test', {});
      toast({ level: r.ok ? 'ok' : 'danger', title: r.ok ? '텔레그램 테스트 전송 성공' : '텔레그램 전송 실패', body: r.error || '', ttl: 5000 });
    };
    $('#sKisRe').onclick = async () => {
      await saveSettings({ kis: kisPatch(), kis_reconnect: true }, '저장 · 다시 연결 중');
      renderKisStat();
    };
    renderKisStat();
    if (focus === 'telegram') setTimeout(() => $('#tgSec').scrollIntoView({ block: 'start' }), 30);
    if (focus === 'kis') setTimeout(() => $('#kisSec').scrollIntoView({ block: 'start' }), 30);
  }
  function kisPatch() {
    return { enabled: $('#sKisOn').value === '1', appkey: $('#sKisKey').value.trim(), appsecret: $('#sKisSec').value.trim(),
      env: $('#sKisEnv').value, night: $('#sKisNight').value === '1', code: $('#sKisCode').value.trim().toUpperCase() };
  }
  // 설정 창이 열려 있으면 실시간 연결 상태를 계속 보여줌
  function renderKisStat() {
    const el = $('#kisStat');
    if (!el) return;
    const k = (S.snap && S.snap.fut && S.snap.fut.kis) || {};
    const st = !k.enabled ? '' : k.state === 'ok' ? 'ok' : k.state === 'connecting' ? 'slow' : 'bad';
    el.className = 'kis-stat ' + st;
    const extra = k.enabled && k.code ? ` · 종목 ${k.code}${k.night_code ? ' / 야간 ' + k.night_code : ''}` : '';
    const subs = k.subs && Object.keys(k.subs).length ? ' · ' + Object.entries(k.subs).map(([t, v]) => `${t.startsWith('H0M') ? '야간' : '주간'}${t.endsWith('ASP0') ? '호가' : '체결'} ${v}`).join(', ') : '';
    el.querySelector('span').textContent = !k.enabled ? '꺼짐 — 달러선물은 20분 지연 시세를 씁니다' : `${k.msg || '대기'}${extra}${k.state === 'ok' ? subs : ''}`;
  }
  function openPhone() {
    const lan = (S.info && S.info.lan) || [];
    openModal('휴대폰으로 보기', `
      <div>같은 와이파이에 연결된 휴대폰 브라우저에서 아래 주소를 여세요.</div>
      ${lan.length ? lan.map((u, i) => `<div class="addr num">${esc(u)}${i === 0 ? '' : ' <small class="muted">(첫 주소가 안 될 때)</small>'}</div>`).join('') : '<div class="alert-box warn">내부 IP를 찾지 못했습니다. 이 PC가 네트워크에 연결돼 있는지 확인하세요.</div>'}
      <ol class="steps">
        <li>처음 실행할 때 뜨는 <b>Windows 방화벽</b> 창에서 <b>개인 네트워크 허용</b>을 눌러야 휴대폰에서 열립니다.</li>
        <li>주소가 여러 개면 보통 <b>192.168.</b> 으로 시작하는 것이 공유기 주소입니다.</li>
        <li>휴대폰에서 <b>홈 화면에 추가</b>하면 앱처럼 쓸 수 있습니다.</li>
        <li>휴대폰은 보안 연결이 아니라서 시스템 알림 대신 화면 알림·진동이 나옵니다. 밖에서도 받으려면 설정 → <b>텔레그램 알림</b>을 켜세요.</li>
      </ol>`);
  }
  function openHelp() {
    const keys = [['H', '대시보드'], ['C', '코인 김프'], ['X', '환율·테더'], ['O', '내 포지션'], ['A', '알림'], ['/', '코인 검색'], ['Esc', '닫기 · 검색 지우기'], ['↑ ↓ / J K', '코인 표에서 위·아래'],
      ['Enter', '진입금액 입력'], ['F', '즐겨찾기'], ['T', '테더/환율 기준 전환'], ['1 2', '국내 거래소'], ['Q W E', '해외 거래소'], ['P', '포지션 기록'], ['M', '소리 켜기/끄기'], ['?', '이 도움말']];
    openModal('단축키', `<dl class="kv" style="grid-template-columns:150px 1fr">${keys.map(([k, t]) => `<dt>${k.split(' ').map((x) => `<span class="kbd">${esc(x)}</span>`).join('')}</dt><dd style="text-align:left">${t}</dd>`).join('')}</dl>`);
  }

  // ════════════════════ 화면 전환 ════════════════════
  const ROUTES = ['home', 'coins', 'fx', 'pos', 'alerts'];
  function route() {
    const h = location.hash.replace(/^#\/?/, '').split('/')[0] || 'home';
    const r = ROUTES.includes(h) ? h : 'home';
    const changed = r !== S.route;
    S.route = r;
    $$('.view').forEach((v) => v.classList.toggle('on', v.dataset.view === r));
    $$('#nav a, #mnav a').forEach((a) => a.classList.toggle('on', a.dataset.r === r));
    if (changed) window.scrollTo(0, 0);
    if (r === 'home') { renderHomeChart(false); renderHomeLive(true); fetchBtcDepth(); }
    else if (r === 'coins') { S.colKey = ''; if (S.snap) resort(); scheduleRender(true); }
    else if (r === 'fx') { renderFxStats(); renderTfCalc(true); loadFx(false); }
    else if (r === 'pos') renderPositions(true);
    else if (r === 'alerts') { renderRules(); renderLog(); }
  }
  function setPair(dom, ovs) {
    if (dom) prefs.dom = dom;
    if (ovs) prefs.ovs = ovs;
    savePrefs();
    $$('#segDom button').forEach((b) => b.classList.toggle('on', b.dataset.v === prefs.dom));
    $$('#segOvs button').forEach((b) => b.classList.toggle('on', b.dataset.v === prefs.ovs));
    S.prev.clear(); S.rows = []; S.byCoin = new Map(); S.view = []; S.btcDepth = null;
    scheduleRender(true);
    connect();
    if (S.drawerOpen) setTimeout(renderDetail, 400);
    if (S.route === 'home') { renderHomeChart(false); setTimeout(fetchBtcDepth, 400); }
  }
  function setBasis(b) {
    prefs.basis = b; savePrefs();
    $$('#segBasis button').forEach((x) => x.classList.toggle('on', x.dataset.v === b));
    if (S.snap) { buildRows(S.snap); resort(); }
    S.prev.clear();
    scheduleRender(true);
    if (S.depth) renderSim();
    if (S.intra) drawIntraday();
    if (S.route === 'home') renderLists();
  }
  function toggleFav(c) {
    const f = favs();
    f.has(c) ? f.delete(c) : f.add(c);
    saveSettings({ favorites: [...f] }, null).then(() => { if (c === prefs.sel) { const st = $('#dStar'); if (st) { st.classList.toggle('on', f.has(c)); st.textContent = f.has(c) ? '★' : '☆'; } } });
  }
  const ICON_MOON = 'M20.5 14.4A8.5 8.5 0 0 1 9.6 3.5a8.5 8.5 0 1 0 10.9 10.9Z';
  const ICON_SUN = 'M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Zm-1-5h2v3h-2V2Zm0 17h2v3h-2v-3ZM2 11h3v2H2v-2Zm17 0h3v2h-3v-2ZM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4-2.1-2.1Zm12.1 12.1 1.4-1.4 2.1 2.1-1.4 1.4-2.1-2.1ZM4.2 18.4l2.1-2.1 1.4 1.4-2.1 2.1-1.4-1.4ZM16.3 6.3l2.1-2.1 1.4 1.4-2.1 2.1-1.4-1.4Z';
  function applyTheme() {
    document.documentElement.dataset.theme = prefs.theme;
    $('meta[name="theme-color"]').content = prefs.theme === 'dark' ? '#13110D' : '#F6F1E7';
    $('#themeIcon').setAttribute('d', prefs.theme === 'dark' ? ICON_SUN : ICON_MOON);
    if (S.route === 'home') renderHomeChart(false);
    if (S.route === 'fx') drawFx();
    if (S.intra) drawIntraday();
  }
  function updateSoundBtn() {
    $('#btnSound').classList.toggle('on', prefs.sound);
    $('#btnSound').dataset.tip = prefs.sound ? '알림 소리 켜짐 (M)' : '알림 소리 꺼짐 (M)';
    $('#soundIcon').setAttribute('d', prefs.sound ? 'M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4Z' : 'M3 9v6h4l5 5V4L7 9H3Zm13.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4-2.7-2.7Z');
  }

  // ════════════════════ 이벤트 연결 ════════════════════
  function bind() {
    window.addEventListener('hashchange', route);
    $$('#segDom button').forEach((b) => (b.onclick = () => setPair(b.dataset.v, null)));
    $$('#segOvs button').forEach((b) => (b.onclick = () => setPair(null, b.dataset.v)));
    $$('#segBasis button').forEach((b) => (b.onclick = () => setBasis(b.dataset.v)));
    $$('#hcRange button').forEach((b) => (b.onclick = () => { prefs.hcRange = b.dataset.v; savePrefs(); renderHomeChart(false); }));
    $$('#hcBasis button').forEach((b) => (b.onclick = () => { prefs.hcBasis = b.dataset.v; savePrefs(); renderHomeChart(false); renderNow(); }));
    $$('#fxRange button').forEach((b) => (b.onclick = () => { prefs.fxRange = b.dataset.v; savePrefs(); loadFx(false); }));
    $$('.chips .chip').forEach((b) => {
      b.classList.toggle('on', !!prefs[b.dataset.f]);
      b.onclick = () => { prefs[b.dataset.f] = !prefs[b.dataset.f]; savePrefs(); b.classList.toggle('on', prefs[b.dataset.f]); resort(); scheduleRender(true); };
    });
    $('#minVol').value = String(Math.round(Number(prefs.minVol) || 0));
    if ($('#minVol').selectedIndex < 0) { $('#minVol').value = '0'; prefs.minVol = 0; }
    $('#minVol').onchange = (e) => { prefs.minVol = Number(e.target.value); savePrefs(); resort(); scheduleRender(true); };
    $('#search').oninput = () => { resort(); $('#tbl').scrollTop = 0; scheduleRender(true); };
    $('#thead').onclick = (e) => {
      const th = e.target.closest('.th');
      if (!th) return;
      const c = COLS.find((x) => x.k === th.dataset.k);
      if (!c || c.nosort) return;
      if (prefs.sortKey === c.k) { if (prefs.sortDir === -1) prefs.sortDir = 1; else { prefs.sortKey = 'dv'; prefs.sortDir = -1; } }
      else { prefs.sortKey = c.k; prefs.sortDir = c.k === 's' ? 1 : (c.k === 'kin' || c.k === 'gap' ? 1 : -1); }
      savePrefs(); resort(); S.colKey = ''; scheduleRender(true);
    };
    const tbl = $('#tbl');
    tbl.addEventListener('scroll', () => scheduleRender());
    tbl.addEventListener('mouseenter', () => { S.hover = true; });
    tbl.addEventListener('mouseleave', () => { S.hover = false; });
    $('#rows').addEventListener('click', (e) => {
      const row = e.target.closest('.row');
      if (!row) return;
      if (e.target.closest('.c-fav')) { toggleFav(row.dataset.coin); return; }
      selectCoin(row.dataset.coin);
    });
    ['#hlLow', '#hlHigh', '#hlFund'].forEach((id) => $(id).addEventListener('click', (e) => { const r = e.target.closest('[data-coin]'); if (r) selectCoin(r.dataset.coin); }));
    document.addEventListener('click', (e) => { if (e.target.closest('[data-open-kis]')) { e.preventDefault(); openSettings('kis'); } });
    bindPosContainer($('#posGrid'));
    bindPosContainer($('#hPos'));
    $('#hqOpen').onclick = () => selectCoin('BTC');
    $('#btnAddPos').onclick = () => openPositionForm(S.drawerOpen ? simToPosition() : {});
    $('#btnAddTf').onclick = () => openTfForm({ side: prefs.tfSide, dom: prefs.tfDom });
    $('#drawerBack').onclick = closeDrawer;
    $('#btnSettings').onclick = () => openSettings();
    $('#btnPhone').onclick = openPhone;
    $('#btnTheme').onclick = () => { prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark'; savePrefs(); applyTheme(); };
    $('#btnSound').onclick = () => { prefs.sound = !prefs.sound; savePrefs(); updateSoundBtn(); if (prefs.sound) beep('entry'); };
    $('#modalBack').addEventListener('mousedown', (e) => { if (e.target.id === 'modalBack') $('#modalBack').hidden = true; });
    window.addEventListener('resize', () => { S.colKey = ''; scheduleRender(true); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { fetchDepth(); fetchBtcDepth(); scheduleRender(true); } });

    const tip = $('#tooltip');
    document.addEventListener('mouseover', (e) => {
      const t = e.target.closest('[data-tip]');
      if (!t) { tip.hidden = true; return; }
      tip.textContent = t.dataset.tip;
      tip.hidden = false;
      const r = t.getBoundingClientRect();
      const w = tip.offsetWidth, h = tip.offsetHeight;
      const x = Math.min(window.innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2));
      let y = r.bottom + 6;
      if (y + h > window.innerHeight - 8) y = r.top - h - 6;
      tip.style.left = x + 'px'; tip.style.top = y + 'px';
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (e.key === 'Escape') {
        if (!$('#modalBack').hidden) { $('#modalBack').hidden = true; return; }
        if (typing) { e.target.blur(); if (e.target.id === 'search') { e.target.value = ''; resort(); scheduleRender(true); } return; }
        closeDrawer();
        return;
      }
      if (typing || e.ctrlKey || e.metaKey || e.altKey || !$('#modalBack').hidden) return;
      const k = e.key.toLowerCase();
      const go = (h) => { location.hash = h; };
      if (e.key === '/') { e.preventDefault(); go('#/coins'); setTimeout(() => { $('#search').focus(); $('#search').select(); }, 30); }
      else if (k === 'h') go('#/'); else if (k === 'c') go('#/coins'); else if (k === 'x') go('#/fx'); else if (k === 'o') go('#/pos'); else if (k === 'a') go('#/alerts');
      else if (S.route === 'coins' && (k === 'arrowdown' || k === 'j' || k === 'arrowup' || k === 'k')) {
        e.preventDefault();
        const i = S.view.indexOf(prefs.sel);
        const ni = Math.max(0, Math.min(S.view.length - 1, i + (k === 'arrowdown' || k === 'j' ? 1 : -1)));
        if (S.view[ni]) {
          selectCoin(S.view[ni]);
          const rh = rowH(), y = ni * rh;
          if (y < tbl.scrollTop) tbl.scrollTop = y;
          else if (y + rh * 2 + 40 > tbl.scrollTop + tbl.clientHeight) tbl.scrollTop = y + rh * 2 + 40 - tbl.clientHeight;
        }
      } else if (k === 'enter') { const a = $('#amt'); if (a && S.drawerOpen) { e.preventDefault(); a.focus(); a.select(); } }
      else if (k === 'f') { if (prefs.sel) toggleFav(prefs.sel); }
      else if (k === 't') setBasis(prefs.basis === 'tether' ? 'fx' : 'tether');
      else if (k === '1') setPair('upbit', null);
      else if (k === '2') setPair('bithumb', null);
      else if (k === 'q') setPair(null, 'binance');
      else if (k === 'w') setPair(null, 'bybit');
      else if (k === 'e') setPair(null, 'okx');
      else if (k === 'p') openPositionForm(S.drawerOpen ? simToPosition() : {});
      else if (k === 'm') { prefs.sound = !prefs.sound; savePrefs(); updateSoundBtn(); toast({ level: 'info', title: prefs.sound ? '소리 켜짐' : '소리 꺼짐', ttl: 1500 }); }
      else if (e.key === '?') openHelp();
    });
  }

  // ════════════════════ 주기 작업 ════════════════════
  function tick() {
    const now = Date.now();
    $('#clock').textContent = fTime(now);
    const gap = S.lastMsg ? now - S.lastMsg : null;
    const bn = $('#bnDisc');
    if (S.lastMsg && gap > 10000) {
      bn.hidden = false; bn.className = 'banner danger';
      bn.textContent = `서버 연결 끊김 · 재연결 중 · 마지막 수신 ${fTime(S.lastMsg)} — 대시보드 창(검은 창)이 켜져 있는지 확인하세요`;
      S.disconnectedAt = S.disconnectedAt || now;
    } else if (S.disconnectedAt && gap != null && gap < 3000) {
      S.disconnectedAt = 0;
      bn.className = 'banner success'; bn.textContent = '재연결됨'; bn.hidden = false;
      setTimeout(() => { if (!S.disconnectedAt) bn.hidden = true; }, 2000);
    }
    if (S.route === 'coins' && S.cols.some((c) => c.k === 'nf')) scheduleRender();
  }

  async function init() {
    applyTheme();
    updateSoundBtn();
    try { [S.settings, S.info] = await Promise.all([api('/api/settings'), api('/api/info')]); } catch (e) { toast({ level: 'danger', title: '서버에 연결할 수 없습니다', body: e.message, ttl: 0 }); }
    const dp = (S.settings && S.settings.default_pair) || { dom: 'upbit', ovs: 'binance' };
    prefs.dom = prefs.dom || dp.dom;
    prefs.ovs = prefs.ovs || dp.ovs;
    if (prefs.amount == null && S.settings) prefs.amount = S.settings.amount;
    $$('#segBasis button').forEach((x) => x.classList.toggle('on', x.dataset.v === prefs.basis));
    bind();
    computeCols();
    $('#rows').innerHTML = Array.from({ length: 12 }, () => `<div class="row" style="pointer-events:none">${S.cols.map(() => '<div class="c"><div class="skel"></div></div>').join('')}</div>`).join('');
    setPair(prefs.dom, prefs.ovs);
    route();
    loadEvents();
    loadHistory();
    tick();
    setInterval(tick, 1000);
    setInterval(() => { if (!document.hidden && S.drawerOpen) fetchDepth(); }, 2000);
    setInterval(fetchBtcDepth, 3000);
    setInterval(() => { if (!document.hidden && S.drawerOpen) fetchCompare(); }, 5000);
    setInterval(() => {
      if (document.hidden) return;
      if (S.drawerOpen) fetchIntraday();
      if (S.route === 'home' && (prefs.hcRange === '1d' || prefs.hcRange === '30d')) renderHomeChart(true);
      if (S.route === 'fx' && ['1d', '7d', '30d'].includes(prefs.fxRange)) loadFx(true);
    }, 60000);
    setInterval(loadHistory, 3600000);
  }

  init();
})();
