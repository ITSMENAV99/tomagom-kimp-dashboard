"""김프 계산·이력·포지션 손익.

용어
- T (테더값) = 국내 원화가 ÷ 해외 USDT가 (원/USDT). 김프매매 손익은 T 의 변화로 정해진다.
- U = 국내 거래소 USDT 호가 중간값, FX = 원/달러 환율
- 테더 김프 K_t = T/U − 1, 환율 김프 K_fx = T/FX − 1, 테더 프리미엄 P_u = U/FX − 1
- 진입 김프 = 국내 매도1호가 ÷ (해외 매수1호가 × 기준) − 1 (국내 매수 + 해외 숏)
- 탈출 김프 = 국내 매수1호가 ÷ (해외 매도1호가 × 기준) − 1 (국내 매도 + 숏 청산)
"""
import datetime as dt
import logging
import statistics
import threading
import time
import urllib.parse

from feeds import HTTP, STABLES, HttpError, fnum

log = logging.getLogger("analytics")
DAY = 86_400_000

_cache, _clock = {}, threading.Lock()


_klocks = {}


def cached(key, ttl, fn):
    """키별 잠금: 같은 데이터를 여러 화면이 동시에 요청해도 거래소에는 한 번만 묻는다."""
    with _clock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
        lk = _klocks.setdefault(key, threading.Lock())
    with lk:
        with _clock:
            hit = _cache.get(key)
            if hit and time.time() - hit[0] < ttl:
                return hit[1]
        val = fn()
        with _clock:
            _cache[key] = (time.time(), val)
    return val


def get_retry(url, tries=4):
    """요청 제한(429·418) 이면 잠깐 쉬었다가 다시 시도."""
    for i in range(tries):
        try:
            return HTTP.get_json(url)
        except HttpError as e:
            if e.status not in (418, 429) or i == tries - 1:
                raise
            time.sleep(0.6 * (i + 1))


def mid(q):
    if not q:
        return None
    b, a = q.get("b"), q.get("a")
    if b and a:
        return (b + a) / 2
    return q.get("p")


def ratio(a, b):
    return a / b - 1 if a and b else None


# ───────────────────────── 실시간 스냅샷 ─────────────────────────

ROW_COLS = ["s", "n", "dp", "db", "da", "dv", "dc", "warn", "cau", "dep", "wd",
            "op", "ob", "oa", "ov", "fr", "nf", "fi", "m", "sym", "kt", "flags"]


def fut_now(feeds):
    """달러선물 지금 값 하나로 모으기.
    F = 실시간(한국투자증권) → 추정(현물 + 베이시스) → 20분 지연가 → 마지막 체결가 순서.
    Fsrc: rt / est / delayed / close"""
    fx = feeds["fx"]
    fut = dict(fx.quotes.get("FUT") or {})
    kis = getattr(fx, "kis", None)
    fut["kis"] = kis.status() if kis else {"enabled": False, "state": "off"}
    rt = kis.live_quote() if kis else None
    spot = (fx.quotes.get("USD") or {}).get("p")
    if rt:
        fut.update(rt=rt, F=rt["p"], Fsrc="rt", bid=rt.get("bid"), ask=rt.get("ask"))
        if spot:
            fut["basis_rt"] = round(rt["p"] - spot, 2)
    elif fut.get("live") and fut.get("est"):
        fut.update(F=fut["est"], Fsrc="est")
    elif fut.get("f1"):
        fut.update(F=fut["f1"], Fsrc="delayed" if fut.get("live") else "close")
    return fut


def build_snapshot(feeds, dom, ovs, settings):
    D, O = feeds[dom].quotes, feeds[ovs].quotes
    other_dom = "bithumb" if dom == "upbit" else "upbit"
    D2 = feeds[other_dom].quotes
    alias = settings.get("alias") or {}
    exclude = set(settings.get("exclude") or [])
    U = mid(D.get("USDT"))
    U2 = mid(D2.get("USDT"))
    fxq = feeds["fx"].quotes.get("USD") or {}
    rows, kts = [], []
    for coin, d in D.items():
        if coin in STABLES or coin in exclude:
            continue
        o = O.get(alias.get(coin, coin))
        kt = None
        flags = []
        if o and d.get("p") and o.get("p") and U:
            kt = d["p"] / (o["p"] * U) - 1
            if abs(kt) > 0.5:
                flags.append("bad")      # 50% 넘게 차이 → 다른 코인으로 보고 김프 숨김
            elif abs(kt) > 0.10:
                flags.append("map")      # 10% 넘게 차이 → 매핑 확인 필요
            else:
                kts.append(kt)
            # 업비트·빗썸 같은 코인 김프 괴리 (입출금 막힘 의심 단서)
            d2 = D2.get(coin)
            if d2 and d2.get("p") and U2 and abs(kt) <= 0.5:
                kt2 = d2["p"] / (o["p"] * U2) - 1
                if abs(kt - kt2) >= 0.02:
                    flags.append("div")
        rows.append([coin, d.get("n"), d.get("p"), d.get("b"), d.get("a"), round(d.get("v") or 0),
                     round(d.get("c") or 0, 5), d.get("warn"), d.get("caution") or None, d.get("dep"), d.get("wd"),
                     o.get("p") if o else None, o.get("b") if o else None, o.get("a") if o else None,
                     round(o.get("v") or 0) if o else None, o.get("fr") if o else None,
                     o.get("nf") if o else None, o.get("fi") if o else None, o.get("m") if o else None,
                     o.get("sym") if o else None, round(kt, 6) if kt is not None else None, flags or None])
    med = statistics.median(kts) if len(kts) >= 5 else 0.0
    for r in rows:   # 전체 중앙값보다 3%p 이상 높으면 입출금 막힘 의심
        kt = r[20]
        if kt is not None and (r[21] is None or "bad" not in r[21]) and kt - med >= 0.03:
            r[21] = (r[21] or []) + ["sus"]
    usdt = {}
    for k in ("upbit", "bithumb"):
        q = feeds[k].quotes.get("USDT") or {}
        usdt[k] = {"p": q.get("p"), "b": q.get("b"), "a": q.get("a"), "mid": mid(q)}
    return {"t": int(time.time() * 1000), "dom": dom, "ovs": ovs, "cols": ROW_COLS, "rows": rows,
            "usdt": usdt, "U": U, "fx": {"p": fxq.get("p"), "ts": fxq.get("ts"), "src": fxq.get("src")},
            "fut": fut_now(feeds),
            "median_kt": med, "feeds": {k: f.status() for k, f in feeds.items()}}


def pair_metrics(feeds, coin, dom, ovs, alias=None):
    """알림·포지션·비교용으로 한 코인의 김프를 서버에서 계산."""
    d = feeds[dom].quotes.get(coin)
    o = feeds[ovs].quotes.get((alias or {}).get(coin, coin))
    U = mid(feeds[dom].quotes.get("USDT"))
    fx = (feeds["fx"].quotes.get("USD") or {}).get("p")
    if not d or not o or not U:
        return None
    out = {"coin": coin, "dom": dom, "ovs": ovs, "U": U, "fx": fx, "d": d, "o": o}
    out["t_last"] = d["p"] / o["p"] if d.get("p") and o.get("p") else None
    out["t_in"] = d["a"] / o["b"] if d.get("a") and o.get("b") else None
    out["t_out"] = d["b"] / o["a"] if d.get("b") and o.get("a") else None
    out["klast"] = ratio(out["t_last"], U)
    out["kin"] = ratio(out["t_in"], U)
    out["kout"] = ratio(out["t_out"], U)
    out["kfx"] = ratio(out["t_last"], fx)
    fi = o.get("fi") or 8
    out["fday"] = (o.get("fr") or 0) * 24 / fi if o.get("fr") is not None else None
    return out


def compare(feeds, coin, alias=None):
    res = []
    for dom in ("upbit", "bithumb"):
        for ovs in ("binance", "bybit", "okx"):
            m = pair_metrics(feeds, coin, dom, ovs, alias)
            if not m:
                continue
            o = m["o"]
            res.append({"dom": dom, "ovs": ovs, "kin": m["kin"], "kout": m["kout"], "klast": m["klast"],
                        "t_in": m["t_in"], "t_out": m["t_out"], "fr": o.get("fr"), "fi": o.get("fi"),
                        "nf": o.get("nf"), "fday": m["fday"], "ov": o.get("v"), "sym": o.get("sym")})
    return res


# ───────────────────────── 캔들 수집 ─────────────────────────

def _iso_ms(s):
    return int(dt.datetime.fromisoformat(s).replace(tzinfo=dt.timezone.utc).timestamp() * 1000)


def dom_candles(ex, market, path, total):
    """업비트·빗썸 캔들 → [(시작시각ms UTC, 종가)] 오름차순. path='days' | 'minutes/5'"""
    host = "api.upbit.com" if ex == "upbit" else "api.bithumb.com"
    out, to = [], None
    while len(out) < total:
        n = min(200, total - len(out))
        url = f"https://{host}/v1/candles/{path}?market={market}&count={n}"
        if to:
            url += "&to=" + urllib.parse.quote(to)
        d = get_retry(url)
        if not isinstance(d, list) or not d:
            break
        out.extend(d)
        last = d[-1]
        # 업비트 to 는 UTC(Z), 빗썸 to 는 KST 로 해석됨
        to = last["candle_date_time_utc"] + "Z" if ex == "upbit" else last["candle_date_time_kst"]
        if len(d) < n:
            break
        time.sleep(0.12)
    res = {}
    for c in out:
        res[_iso_ms(c["candle_date_time_utc"])] = fnum(c.get("trade_price"))
    return sorted(res.items())


def ovs_klines(ex, sym, interval, limit, mult=1):
    """해외 선물 캔들 → [(시작시각ms, 코인 1개 종가)] 오름차순. interval='5m'|'1d'"""
    if ex == "binance":
        d = get_retry(f"https://fapi.binance.com/fapi/v1/klines?symbol={sym}&interval={interval}&limit={min(limit, 1500)}")
        rows = [(int(k[0]), fnum(k[4])) for k in d]
    elif ex == "bybit":
        iv = {"5m": "5", "1d": "D", "1m": "1", "1h": "60", "4h": "240"}[interval]
        d = get_retry(f"https://api.bybit.com/v5/market/kline?category=linear&symbol={sym}&interval={iv}&limit={min(limit, 1000)}")
        rows = [(int(k[0]), fnum(k[4])) for k in (d.get("result") or {}).get("list", [])]
    else:
        bar = {"5m": "5m", "1d": "1Dutc", "1m": "1m", "1h": "1H", "4h": "4H"}[interval]
        d = get_retry(f"https://www.okx.com/api/v5/market/candles?instId={sym}&bar={bar}&limit={min(limit, 300)}")
        rows = [(int(k[0]), fnum(k[4])) for k in d.get("data", [])]
    rows = [(t, p / mult) for t, p in rows if p]
    rows.sort()
    return rows


def yahoo_fx(interval, rng):
    d = HTTP.get_json(f"https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?interval={interval}&range={rng}")
    r = d["chart"]["result"][0]
    ts = r.get("timestamp") or []
    cl = (r.get("indicators", {}).get("quote") or [{}])[0].get("close") or []
    return [(int(t) * 1000, c) for t, c in zip(ts, cl) if c]


def _ffill_lookup(series):
    """정렬된 [(t, v)] 에서 'ts 이하 마지막 값'을 찾는 함수."""
    import bisect
    ts = [t for t, _ in series]

    def get(t):
        i = bisect.bisect_right(ts, t) - 1
        return series[i][1] if i >= 0 else None
    return get


# ───────────────────────── BTC 일별 김프 (2017~) ─────────────────────────

def spot_daily(sym="BTCUSDT"):
    """바이낸스 현물 일봉 전체 [(시작ms, 종가)]"""
    out, start = [], 1502928000000
    for _ in range(10):
        d = get_retry(f"https://api.binance.com/api/v3/klines?symbol={sym}&interval=1d&startTime={start}&limit=1000")
        if not d:
            break
        out += [(int(k[0]), fnum(k[4])) for k in d]
        if len(d) < 1000:
            break
        start = int(d[-1][0]) + DAY
    return out


def btc_history():
    """업비트 KRW-BTC·KRW-USDT 일봉 + 바이낸스 BTCUSDT 현물 일봉 + Yahoo 환율 → 2017년부터 전체.
    모두 UTC 00:00(KST 09:00) 시작 일봉이라 시각이 맞는다. 진행 중인 오늘 봉은 뺀다."""
    def build():
        btc = dict(dom_candles("upbit", "KRW-BTC", "days", 4000))
        usdt = dict(dom_candles("upbit", "KRW-USDT", "days", 1500))
        try:
            ov, src = dict(spot_daily("BTCUSDT")), "바이낸스 현물"
        except Exception as e:
            log.warning("바이낸스 현물 일봉 실패, 선물 사용: %s", e)
            ov, src = dict(ovs_klines("binance", "BTCUSDT", "1d", 1500)), "바이낸스 선물"
        try:
            fxs = yahoo_fx("1d", "10y")
        except Exception as e:
            log.warning("환율 이력 실패: %s", e)
            fxs = []
        fx_at = _ffill_lookup(fxs)
        today = int(time.time() * 1000) // DAY * DAY
        rows = []
        for t in sorted(btc):
            if t >= today or t not in ov or not btc[t] or not ov[t]:
                continue
            T = btc[t] / ov[t]
            u = usdt.get(t)
            fx = fx_at(t + DAY - 1) if fxs else None
            rows.append({"d": dt.datetime.utcfromtimestamp(t / 1000).strftime("%Y-%m-%d"), "T": round(T, 3),
                         "u": u, "fx": round(fx, 3) if fx else None,
                         "kt": round(T / u - 1, 6) if u else None, "kfx": round(T / fx - 1, 6) if fx else None})
        return {"rows": rows, "src": f"업비트 × {src} · 환율 Yahoo", "built": int(time.time() * 1000)}
    return cached("btc_hist", 6 * 3600, build)


def last_year(hist):
    return (hist or {}).get("rows", [])[-365:]


# ───────────────────────── 기간별 김프 (24시간 / 7일 / 30일) ─────────────────────────

RANGES = {   # 국내 캔들 경로, 해외 캔들 간격, 개수, 기간(ms), Yahoo (간격, 범위), 캐시초
    "1d": ("minutes/5", "5m", 288, DAY, ("5m", "5d"), 60),
    "7d": ("minutes/60", "1h", 168, 7 * DAY, ("60m", "1mo"), 300),
    "30d": ("minutes/240", "4h", 180, 30 * DAY, ("60m", "3mo"), 900),
}


def intraday(coin, dom, ovs, oq, rng="1d"):
    path, oiv, n, span, (yiv, yr), ttl = RANGES.get(rng) or RANGES["1d"]

    def build():
        dc = dom_candles(dom, f"KRW-{coin}", path, n)
        uc = dom_candles(dom, "KRW-USDT", path, n)
        oc = ovs_klines(ovs, oq["sym"], oiv, n, oq.get("m") or 1)
        try:
            fxs = yahoo_fx(yiv, yr)
        except Exception:
            fxs = []
        d_at, u_at, fx_at = _ffill_lookup(dc), _ffill_lookup(uc), _ffill_lookup(fxs)
        since = int(time.time() * 1000) - span
        t_, T_, kt_, kfx_ = [], [], [], []
        for t, op in oc:
            if t < since:
                continue
            dp, u = d_at(t), u_at(t)
            if not dp or not u or not op:
                continue
            T = dp / op
            fx = fx_at(t) if fxs else None
            t_.append(t)
            T_.append(round(T, 4))
            kt_.append(round(T / u - 1, 6))
            kfx_.append(round(T / fx - 1, 6) if fx else None)
        return {"t": t_, "T": T_, "kt": kt_, "kfx": kfx_, "rng": rng}
    return cached(("intra", coin, dom, ovs, rng), ttl, build)


def fx_series(rng="1d"):
    """테더(업비트·빗썸)와 원/달러 현물 기간별 종가."""
    path, _, n, span, (yiv, yr), ttl = RANGES.get(rng) or RANGES["1d"]

    def build():
        since = int(time.time() * 1000) - span
        out = {"rng": rng}
        for ex in ("upbit", "bithumb"):
            try:
                c = [(t, v) for t, v in dom_candles(ex, "KRW-USDT", path, n) if t >= since]
            except Exception as e:
                log.info("%s USDT 캔들 실패: %s", ex, e)
                c = []
            out[ex] = {"t": [t for t, _ in c], "v": [v for _, v in c]}
        try:
            f = [(t, v) for t, v in yahoo_fx(yiv, yr) if t >= since]
        except Exception as e:
            log.info("환율 캔들 실패: %s", e)
            f = []
        out["fx"] = {"t": [t for t, _ in f], "v": [round(v, 3) for _, v in f]}
        return out
    return cached(("fxs", rng), ttl, build)


# ───────────────────────── 테더 + 달러선물 포지션 ─────────────────────────

FUT_UNIT = 10_000   # 미국달러선물 1계약 = 1만 달러


def tf_live(p, feeds, settings):
    """side long: 테더 매수 + 달러선물 매도 / short: 테더 매도 + 달러선물 매수"""
    dom = p.get("dom") or "upbit"
    uq = feeds[dom].quotes.get("USDT") or {}
    fut = fut_now(feeds)
    side = -1 if p.get("side") == "short" else 1
    q, u0, n, f0 = (float(p.get(k) or 0) for k in ("q", "u0", "n", "f0"))
    U = uq.get("b") if side == 1 else uq.get("a")
    # 정리 가격: 선물 매도 포지션은 매도호가에 되사고, 매수 포지션은 매수호가에 판다 (실시간 호가가 있을 때)
    F = (fut.get("ask") if side == 1 else fut.get("bid")) or fut.get("F")
    if not (U and F and q and u0):
        return {"id": p["id"], "ok": False, "err": "시세 대기 중"}
    fees = settings.get("fees") or {}
    fd, ff = float(fees.get(dom, 0.05)) / 100, float(fees.get("krxfut", 0.003)) / 100
    usdt_pnl = side * q * (U - u0)
    fut_pnl = -side * FUT_UNIT * n * (F - f0) if n and f0 else 0.0
    fee = q * u0 * fd + q * U * fd + (FUT_UNIT * n * (f0 + F) * ff if n and f0 else 0.0)
    total = usdt_pnl + fut_pnl - fee
    days = max(0.0, (time.time() * 1000 - float(p.get("opened") or time.time() * 1000)) / DAY)
    return {"id": p["id"], "ok": True, "kind": "tf", "side": "short" if side < 0 else "long", "U": U, "F": F,
            "F_delayed": fut.get("f1"), "F_est": fut.get("Fsrc") == "est", "Fsrc": fut.get("Fsrc"),
            "live": fut.get("Fsrc") in ("rt", "est"),
            "usdt_pnl": usdt_pnl, "fut_pnl": fut_pnl, "fee": fee, "total": total,
            "spread0": (u0 - f0) if f0 else None, "spread": U - F,
            "hedge": q / (FUT_UNIT * n) if n else None, "notional": q * u0, "days": days,
            "ret": total / (q * u0) if q * u0 else None}


# ───────────────────────── 펀딩 누적 (포지션) ─────────────────────────

def funding_history(ovs, sym, mult, since_ms):
    """진입 이후 정산된 펀딩 [(시각ms, 비율, 코인1개 mark 또는 None)]"""
    def build():
        now = int(time.time() * 1000)
        out = []
        if ovs == "binance":
            d = HTTP.get_json(f"https://fapi.binance.com/fapi/v1/fundingRate?symbol={sym}&startTime={since_ms}&limit=1000")
            out = [(int(x["fundingTime"]), fnum(x["fundingRate"], 0.0), (fnum(x.get("markPrice")) or 0) / mult or None)
                   for x in d]
        elif ovs == "bybit":
            end = now
            for _ in range(10):
                d = HTTP.get_json(f"https://api.bybit.com/v5/market/funding/history?category=linear&symbol={sym}"
                                  f"&startTime={since_ms}&endTime={end}&limit=200")
                lst = (d.get("result") or {}).get("list", [])
                out += [(int(x["fundingRateTimestamp"]), fnum(x["fundingRate"], 0.0), None) for x in lst]
                if len(lst) < 200:
                    break
                end = min(int(x["fundingRateTimestamp"]) for x in lst) - 1
        else:
            after = ""
            for _ in range(20):
                d = HTTP.get_json(f"https://www.okx.com/api/v5/public/funding-rate-history?instId={sym}&limit=100" + after)
                lst = d.get("data", [])
                out += [(int(x["fundingTime"]), fnum(x.get("realizedRate") or x.get("fundingRate"), 0.0), None) for x in lst]
                if len(lst) < 100 or min(int(x["fundingTime"]) for x in lst) < since_ms:
                    break
                after = "&after=" + str(min(int(x["fundingTime"]) for x in lst))
        return sorted(x for x in out if x[0] >= since_ms)
    return cached(("fund", ovs, sym, since_ms), 600, build)


# ───────────────────────── 포지션 실시간 평가 ─────────────────────────

def default_mmr(coin, settings):
    mmr = settings.get("mmr") or {}
    if coin in mmr:
        return mmr[coin]
    return 0.5 if coin in ("BTC", "ETH") else mmr.get("default", 1.0)


def position_live(p, feeds, settings):
    coin, dom, ovs = p["coin"], p["dom"], p["ovs"]
    fees = settings.get("fees") or {}
    fd, ff = fees.get(dom, 0.05) / 100, fees.get(ovs, 0.05) / 100
    m = pair_metrics(feeds, coin, dom, ovs, settings.get("alias"))
    qd, pd, qs, ps = (fnum(p.get(k), 0.0) for k in ("qd", "pd", "qs", "ps"))
    u0 = fnum(p.get("u0"))
    lev = fnum(p.get("lev"))
    margin = fnum(p.get("margin"))
    out = {"id": p["id"], "ok": False}
    if not (qd and pd and qs and ps):
        out["err"] = "수량·평단 입력 필요"
        return out
    Te = pd / ps
    out["Te"] = Te
    out["k0"] = Te / u0 - 1 if u0 else None
    out["hedge"] = qs / qd
    out["notional"] = qs * ps
    if not m or not m["t_out"]:
        out["err"] = "시세 없음"
        return out
    d, o, U = m["d"], m["o"], m["U"]
    out["ok"] = True
    out["U"] = U
    out["Tx"] = m["t_out"]
    out["kx"] = m["kout"]
    out["tv_gain"] = m["t_out"] / Te - 1          # 테더값 기준 수익률 (진입 T 고정)
    dom_pnl = qd * (d["b"] - pd) - fd * qd * (pd + d["b"])
    short_usdt = qs * (ps - o["a"]) - ff * qs * (ps + o["a"])
    # 누적 펀딩: 수동 입력이 있으면 그 값, 없으면 이력으로 추정 (숏은 비율 > 0 일 때 받음)
    fund_usdt, fund_n = None, 0
    if p.get("funding_manual") not in (None, ""):
        fund_usdt = fnum(p.get("funding_manual"), 0.0)
    elif p.get("opened") and o.get("sym"):
        try:
            hist = funding_history(ovs, o["sym"], o.get("m") or 1, int(p["opened"]))
            fund_usdt = sum(r * qs * (mk or ps) for _, r, mk in hist)
            fund_n = len(hist)
        except Exception as e:
            out["fund_err"] = str(e)[:80]
    fund_usdt = fund_usdt or 0.0
    coll_fx = margin * (U - u0) if (margin and u0) else 0.0
    total = dom_pnl + (short_usdt + fund_usdt) * U + coll_fx
    if not margin and lev:
        margin = qs * ps / lev
    invested = qd * pd + (margin or 0) * (u0 or U)
    days = max((time.time() * 1000 - int(p.get("opened") or time.time() * 1000)) / DAY, 0)
    out.update({"dom_pnl": dom_pnl, "short_usdt": short_usdt, "fund_usdt": fund_usdt, "fund_n": fund_n,
                "coll_fx": coll_fx, "total": total, "invested": invested,
                "ret": total / invested if invested else None, "days": days})
    out["ann"] = out["ret"] * 365 / days if out["ret"] is not None and days >= 1 else None
    # 손익분기 탈출 테더값: 왕복 수수료 − 받은 펀딩
    be_pct = 2 * fd + 2 * ff - (fund_usdt / (qs * ps) if qs * ps else 0)
    out["be_T"] = Te * (1 + be_pct)
    tgt = fnum(p.get("target"), fnum(settings.get("target_pct"), 0.5))
    out["target"] = tgt
    out["target_T"] = Te * (1 + tgt / 100)
    # 숏 청산가 근사 (USDT-M 격리 기준): Liq = Ep × (1 + m) / (1 + MMR)
    mark = o.get("mk") or o.get("p")
    mm = (margin / (qs * ps)) if margin else None
    mmr = (fnum(p.get("mmr")) or default_mmr(coin, settings)) / 100
    if mm is not None and mark:
        liq = ps * (1 + mm) / (1 + mmr)
        out["liq"] = liq
        out["liq_buf"] = liq / mark - 1
        out["liq_prog"] = (mark - ps) / (liq - ps) if liq != ps else None
    out["mark"] = mark
    out["fr"] = o.get("fr")
    out["fi"] = o.get("fi")
    out["nf"] = o.get("nf")
    out["fday"] = m["fday"]
    out["next_fund_usdt"] = qs * (mark or ps) * (o.get("fr") or 0)
    out["warn"] = bool(d.get("warn"))
    out["dep"], out["wd"] = d.get("dep"), d.get("wd")
    return out
