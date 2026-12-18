/* 토마곰 김프 대시보드 — 공용 도구 (표기·API·캔버스 차트) */
'use strict';
window.TG = (() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const EX = { upbit: '업비트', bithumb: '빗썸', binance: '바이낸스', bybit: '바이비트', okx: 'OKX', fx: '환율', krxfut: 'KRX 달러선물' };
  const EXS = { upbit: '업', bithumb: '빗', binance: '바', bybit: '비', okx: 'O', fx: '환' };
  const MINUS = '−';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ok = (v) => v != null && isFinite(v);

  // ── 숫자 표기 ──
  function decKRW(a) {
    a = Math.abs(a);
    if (a >= 1000) return 0; if (a >= 100) return 1; if (a >= 10) return 2; if (a >= 1) return 3;
    if (a === 0) return 0;
    return Math.min(8, Math.max(4, -Math.floor(Math.log10(a)) + 3));
  }
  function fKRW(p, ref) {
    if (!ok(p)) return '—';
    const d = decKRW(ref ?? p);
    return p.toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  const fFix = (p, d = 2) => (ok(p) ? p.toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
  function fUSD(p) {
    if (!ok(p)) return '—';
    const a = Math.abs(p);
    const d = a >= 1000 ? 1 : a >= 1 ? 4 : Math.min(10, Math.max(4, -Math.floor(Math.log10(a)) + 4));
    return p.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fPct(x, d = 2, sign = true) {
    if (!ok(x)) return '—';
    const v = x * 100;
    const s = Math.abs(v).toFixed(d);
    if (Number(s) === 0) return s;
    return (v < 0 ? MINUS : sign ? '+' : '') + s;
  }
  const fPctU = (x, d = 2) => (ok(x) ? fPct(x, d) + '%' : '—');
  function fSigned(v, d = 2, unit = '') {
    if (!ok(v)) return '—';
    const s = Math.abs(v).toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
    return (v < 0 ? MINUS : v > 0 ? '+' : '') + s + unit;
  }
  function fWon(v, sign = true) {
    if (!ok(v)) return '—';
    const s = Math.round(Math.abs(v)).toLocaleString('ko-KR');
    return (v < 0 ? MINUS : sign && v > 0 ? '+' : '') + s + '원';
  }
  function fMan(v) {   // 1,000만원 / 1.2억원
    if (!ok(v)) return '—';
    if (v >= 1e8) return (v / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '억원';
    if (v >= 1e4) return Math.round(v / 1e4).toLocaleString('ko-KR') + '만원';
    return Math.round(v).toLocaleString('ko-KR') + '원';
  }
  function fVol(v) {
    if (!ok(v)) return '—';
    if (v >= 1e12) return (v / 1e12).toFixed(1) + '조';
    if (v >= 1e9) return Math.round(v / 1e8).toLocaleString('ko-KR') + '억';
    if (v >= 1e7) return (v / 1e8).toFixed(1) + '억';
    return '<0.1억';
  }
  const fUsdVol = (v) => (v == null ? '—' : v >= 1e9 ? '$' + (v / 1e9).toFixed(1) + 'B' : '$' + (v / 1e6).toFixed(1) + 'M');
  const fNum = (v, d = 4) => (ok(v) ? v.toLocaleString('ko-KR', { maximumFractionDigits: d }) : '—');
  function fCountdown(ms) {
    if (!ok(ms)) return '—';
    if (ms < 0) ms = 0;
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
  }
  const fTime = (ms, sec = true) => new Date(ms).toLocaleTimeString('ko-KR', { hour12: false, hour: '2-digit', minute: '2-digit', second: sec ? '2-digit' : undefined });
  const fDT = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${fTime(ms, false)}`; };
  const fDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };
  const sgn = (x, eps = 0.00005) => (x == null ? 'flat' : x > eps ? 'up' : x < -eps ? 'down' : 'flat');
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const parseNum = (s) => { const t = String(s ?? '').replace(/[,\s원%]/g, '').replace(MINUS, '-'); return t === '' ? null : Number(t); };

  // ── 통계 ──
  const mean = (a) => { const v = a.filter(ok); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null; };
  function quant(sorted, p) { if (!sorted.length) return null; const i = (sorted.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); }
  function movAvg(a, n) {
    const out = new Array(a.length).fill(null);
    let sum = 0, cnt = 0;
    for (let i = 0; i < a.length; i++) {
      if (ok(a[i])) { sum += a[i]; cnt++; }
      const j = i - n;
      if (j >= 0 && ok(a[j])) { sum -= a[j]; cnt--; }
      if (i >= n - 1 && cnt > n / 2) out[i] = sum / cnt;
    }
    return out;
  }
  function bisect(xs, t) {   // 정렬된 xs에서 t와 가장 가까운 인덱스
    let lo = 0, hi = xs.length - 1;
    if (hi < 0) return -1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] < t) lo = m; else hi = m; }
    return Math.abs(xs[lo] - t) <= Math.abs(xs[hi] - t) ? lo : hi;
  }
  /** a 시각마다 b 시리즈의 가장 가까운 값 (maxGap ms 안) */
  function alignTo(ta, tb, vb, maxGap) {
    return ta.map((t) => { const i = bisect(tb, t); return i >= 0 && Math.abs(tb[i] - t) <= maxGap ? vb[i] : null; });
  }

  function stepDec(x) { for (let d = 0; d < 5; d++) { const m = x * 10 ** d; if (Math.abs(m - Math.round(m)) < 1e-6) return d; } return 4; }
  function niceTicks(y0, y1, n) {
    const raw = (y1 - y0) / n, mag = 10 ** Math.floor(Math.log10(raw)), norm = raw / mag;
    const step = (norm < 1.5 ? 1 : norm < 2.25 ? 2 : norm < 3.5 ? 2.5 : norm < 7.5 ? 5 : 10) * mag;
    const out = [];
    for (let v = Math.ceil(y0 / step) * step; v <= y1 + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    return { ticks: out, step };
  }
  const axisPct = (v, st) => fPct(v, stepDec(st * 100)) + '%';
  const axisNum = (v, st) => fFix(v, stepDec(st));

  // ── API ──
  async function api(path, body) {
    const opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tomagom': '1' }, body: JSON.stringify(body) };
    const r = await fetch(path, opt);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }

  // ── 캔버스 라인 차트 ──
  // cfg: {series:[{x,y,color,w,alpha,dash,name,fill,hideTip}], bands:[{y0,y1,color}], hlines:[{y,color,dash,label}],
  //       yfmt, xfmt?, tipx?, empty, mini, endLabel, yPad}
  function autoX(span) {
    if (span <= 2.2 * 86400e3) return (t) => fTime(t, false);
    if (span <= 120 * 86400e3) return (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()}`; };
    return (t) => { const d = new Date(t); return `${String(d.getFullYear()).slice(2)}.${String(d.getMonth() + 1).padStart(2, '0')}`; };
  }
  function autoTip(span, daily) {
    if (daily) return fDay;
    return span <= 2.2 * 86400e3 ? (t) => fDT(t) : (t) => `${fDay(t)} ${fTime(t, false)}`;
  }
  function lineChart(box, cfg) {
    let cv = box.querySelector('canvas');
    if (!cv) {
      box.innerHTML = '<canvas style="position:absolute;inset:0;width:100%;height:100%;display:block"></canvas>';
      cv = box.querySelector('canvas');
      if (getComputedStyle(box).position === 'static') box.style.position = 'relative';
    }
    box.querySelectorAll('.ch-empty,.ch-tip').forEach((e) => e.remove());
    box._cfg = cfg;
    const all = cfg.series.flatMap((s) => s.y.filter(ok));
    if (!all.length) {
      if (!cfg.mini) box.insertAdjacentHTML('beforeend', `<div class="ch-empty">${esc(cfg.empty || '데이터 없음')}</div>`);
      const c = cv.getContext('2d'); c.clearRect(0, 0, cv.width, cv.height); box._draw = null; return;
    }
    const xsAll = cfg.series.flatMap((s) => s.x.filter((_, i) => ok(s.y[i])));
    const x0 = Math.min(...xsAll), x1 = Math.max(...xsAll);
    const xfmt = cfg.xfmt || autoX(x1 - x0);
    const tipx = cfg.tipx || autoTip(x1 - x0, cfg.daily);
    const draw = (hoverX) => {
      const dpr = window.devicePixelRatio || 1;
      const W = box.clientWidth, H = box.clientHeight;
      if (!W || !H) return;
      cv.width = W * dpr; cv.height = H * dpr;
      const c = cv.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, W, H);
      const mini = !!cfg.mini;
      const pad = mini ? { l: 2, r: 4, t: 4, b: 4 } : { l: 58, r: cfg.endLabel ? 62 : 14, t: 12, b: 26 };
      let y0 = Math.min(...all), y1 = Math.max(...all);
      for (const h of cfg.hlines || []) if (!h.soft || (h.y > y0 - (y1 - y0) && h.y < y1 + (y1 - y0))) { y0 = Math.min(y0, h.y); y1 = Math.max(y1, h.y); }
      for (const b of cfg.bands || []) { y0 = Math.min(y0, b.y0); y1 = Math.max(y1, b.y1); }
      const span = (y1 - y0) || Math.abs(y1) * 0.01 || 0.001;
      y0 -= span * (cfg.yPad ?? 0.1); y1 += span * (cfg.yPad ?? 0.1);
      const X = (t) => pad.l + ((t - x0) / ((x1 - x0) || 1)) * (W - pad.l - pad.r);
      const Y = (v) => pad.t + (1 - (v - y0) / (y1 - y0)) * (H - pad.t - pad.b);
      const font = cssVar('--font');
      c.font = `11.5px ${font}`;
      if (!mini) {
        c.textBaseline = 'middle';
        const nt = niceTicks(y0, y1, H < 180 ? 3 : 5);
        const yax = cfg.yaxis || ((v) => cfg.yfmt(v));
        for (const v of nt.ticks) {
          const y = Math.round(Y(v)) + 0.5;
          c.strokeStyle = cssVar('--ch-grid'); c.lineWidth = 1; c.setLineDash([]);
          c.beginPath(); c.moveTo(pad.l, y); c.lineTo(W - pad.r, y); c.stroke();
          c.fillStyle = cssVar('--ch-axis'); c.textAlign = 'right';
          c.fillText(yax(v, nt.step), pad.l - 8, y);
        }
        c.textAlign = 'center'; c.textBaseline = 'top';
        const nx = W < 500 ? 3 : 5;
        for (let i = 0; i <= nx; i++) {
          const t = x0 + ((x1 - x0) * i) / nx;
          c.fillStyle = cssVar('--ch-axis');
          c.fillText(xfmt(t), Math.min(Math.max(X(t), pad.l + 22), W - pad.r - 22), H - pad.b + 8);
        }
      }
      for (const b of cfg.bands || []) {
        c.fillStyle = b.color || cssVar('--ch-band');
        const ya = Y(b.y1), yb = Y(b.y0);
        c.fillRect(pad.l, ya, W - pad.l - pad.r, yb - ya);
        if (b.edge) {
          c.strokeStyle = b.edge; c.lineWidth = 1; c.setLineDash([]);
          c.beginPath(); c.moveTo(pad.l, ya); c.lineTo(W - pad.r, ya); c.moveTo(pad.l, yb); c.lineTo(W - pad.r, yb); c.stroke();
        }
      }
      for (const h of cfg.hlines || []) {
        if (h.y < y0 || h.y > y1) continue;
        c.strokeStyle = h.color || cssVar('--ch-zero'); c.lineWidth = h.w || 1; c.setLineDash(h.dash || [4, 4]);
        c.beginPath(); c.moveTo(pad.l, Math.round(Y(h.y)) + 0.5); c.lineTo(W - pad.r, Math.round(Y(h.y)) + 0.5); c.stroke();
        if (h.label && !mini) { c.setLineDash([]); c.fillStyle = h.color; c.textAlign = 'left'; c.textBaseline = 'bottom'; c.fillText(h.label, pad.l + 6, Y(h.y) - 3); }
      }
      c.setLineDash([]);
      for (const s of cfg.series) {
        const pts = [];
        for (let i = 0; i < s.x.length; i++) if (ok(s.y[i])) pts.push([X(s.x[i]), Y(s.y[i]), i]);
        if (!pts.length) continue;
        if (s.fill) {   // 선 아래 옅은 면
          const g = c.createLinearGradient(0, pad.t, 0, H - pad.b);
          g.addColorStop(0, s.fill); g.addColorStop(1, 'rgba(0,0,0,0)');
          c.fillStyle = g;
          c.beginPath(); c.moveTo(pts[0][0], H - pad.b);
          let prev = -1;
          for (const [x, y, i] of pts) { if (prev >= 0 && i - prev > 1 && s.gaps) { c.lineTo(X(s.x[prev]), H - pad.b); c.lineTo(x, H - pad.b); } c.lineTo(x, y); prev = i; }
          c.lineTo(pts[pts.length - 1][0], H - pad.b); c.closePath(); c.fill();
        }
        c.strokeStyle = s.color; c.lineWidth = s.w || 1.6; c.setLineDash(s.dash || []); c.lineJoin = 'round';
        c.globalAlpha = s.alpha ?? 1;
        c.beginPath();
        let pen = false, prev = -1;
        for (const [x, y, i] of pts) {
          if (pen && s.gaps && i - prev > 1) pen = false;
          if (!pen) { c.moveTo(x, y); pen = true; } else c.lineTo(x, y);
          prev = i;
        }
        c.stroke();
        c.globalAlpha = 1;
      }
      c.setLineDash([]);
      // 현재값 점 + 오른쪽 라벨
      const main = cfg.series.find((s) => s.main) || cfg.series[cfg.series.length - 1];
      let li = main.y.length - 1; while (li >= 0 && !ok(main.y[li])) li--;
      if (li >= 0 && !cfg.noDot) {
        const px = X(main.x[li]), py = Y(main.y[li]);
        c.fillStyle = main.color; c.strokeStyle = cssVar('--card'); c.lineWidth = 2;
        c.beginPath(); c.arc(px, py, mini ? 2.5 : 4.5, 0, Math.PI * 2); c.fill(); if (!mini) c.stroke();
        if (cfg.endLabel && !mini) {
          const txt = cfg.yfmt(main.y[li]);
          c.font = `700 11.5px ${font}`;
          const tw = c.measureText(txt).width + 12, lx = W - pad.r + 6, ly = Math.min(Math.max(py, pad.t + 9), H - pad.b - 9);
          c.fillStyle = main.color; roundRect(c, lx, ly - 10, tw, 20, 6); c.fill();
          c.fillStyle = cssVar('--card'); c.textAlign = 'left'; c.textBaseline = 'middle'; c.fillText(txt, lx + 6, ly + 0.5);
          c.font = `11.5px ${font}`;
        }
      }
      // 마우스 십자선 + 툴팁
      let tip = box.querySelector('.ch-tip');
      if (!mini && hoverX != null && hoverX >= pad.l && hoverX <= W - pad.r) {
        const t = x0 + ((hoverX - pad.l) / (W - pad.l - pad.r)) * (x1 - x0);
        const mi = bisect(main.x, t);
        const tx = mi >= 0 ? main.x[mi] : t;
        const hx = X(tx);
        c.strokeStyle = cssVar('--ch-axis'); c.setLineDash([3, 3]); c.lineWidth = 1;
        c.beginPath(); c.moveTo(hx, pad.t); c.lineTo(hx, H - pad.b); c.stroke(); c.setLineDash([]);
        const lines = [];
        for (const s of cfg.series) {
          if (s.hideTip) continue;
          const bi = bisect(s.x, tx);
          if (bi < 0 || !ok(s.y[bi]) || Math.abs(s.x[bi] - tx) > (cfg.tipGap || Infinity)) continue;
          lines.push(`<div class="r"><span><i style="background:${s.color}"></i>${esc(s.name || '')}</span><b>${(s.fmt || cfg.yfmt)(s.y[bi])}</b></div>`);
          c.fillStyle = s.color; c.beginPath(); c.arc(X(s.x[bi]), Y(s.y[bi]), 3.5, 0, Math.PI * 2); c.fill();
        }
        if (cfg.tipExtra) { const ex = cfg.tipExtra(mi); if (ex) lines.push(ex); }
        if (!tip) { tip = document.createElement('div'); tip.className = 'ch-tip'; box.appendChild(tip); }
        tip.innerHTML = `<div class="t">${esc(tipx(tx))}</div>${lines.join('')}`;
        const tw = tip.offsetWidth;
        const left = hx + 14 + tw > W ? hx - 14 - tw : hx + 14;
        tip.style.left = Math.max(4, left) + 'px'; tip.style.top = '10px';
      } else if (tip) tip.remove();
    };
    box._draw = draw;
    draw(null);
    if (!box._bound) {
      box._bound = true;
      const mv = (cx) => { const r = box.getBoundingClientRect(); box._draw && box._draw(cx - r.left); };
      box.addEventListener('mousemove', (e) => mv(e.clientX));
      box.addEventListener('touchmove', (e) => { if (e.touches[0]) mv(e.touches[0].clientX); }, { passive: true });
      box.addEventListener('mouseleave', () => box._draw && box._draw(null));
      box.addEventListener('touchend', () => setTimeout(() => box._draw && box._draw(null), 1500));
      if (window.ResizeObserver) new ResizeObserver(() => box._draw && box._draw(null)).observe(box);
    }
  }
  function roundRect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h); c.lineTo(x + r, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - r); c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
  }
  const legend = (items) => items.map(([color, name, kind]) => `<span><i class="${kind || ''}" style="background:${color}"></i>${esc(name)}</span>`).join('');

  return { $, $$, EX, EXS, MINUS, esc, ok, fKRW, fFix, fUSD, fPct, fPctU, fSigned, fWon, fMan, fVol, fUsdVol, fNum, fCountdown, fTime, fDT, fDay, sgn, axisPct, axisNum, cssVar, parseNum, mean, quant, movAvg, bisect, alignTo, api, lineChart, legend };
})();
