"""토마곰 김프 대시보드 - 거래소 공개 시세 수집기 (읽기 전용, API 키 불필요)

국내: 업비트, 빗썸 (KRW 현물)
해외: 바이낸스·바이비트·OKX (USDT 무기한 선물)
환율: TradingView FX_IDC:USDKRW 실시간 (실패 시 Yahoo → open.er-api.com)
달러선물: TradingView KRX:USD1! (KRX 정책상 20분 지연) + 지금 추정가 = 실시간 환율 + 베이시스
실시간 달러선물(선택): kis.py — 한국투자증권 Open API 웹소켓 (앱 키를 설정에 넣었을 때만)
"""
import gzip
import http.client
import json
import logging
import re
import ssl
import threading
import time
import urllib.parse
import zlib
from collections import defaultdict

log = logging.getLogger("feeds")
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) TomagomKimpDashboard/1.0"
_CTX = ssl.create_default_context()

# 원화 테이블에서 뺄 스테이블코인 (김프매매 대상 아님)
STABLES = {"USDT", "USDC", "USDE", "USDS", "DAI", "USD1", "PYUSD", "FDUSD", "TUSD",
           "RLUSD", "USDG", "EURC", "JPYC", "USDP", "BUSD"}

# 국내 티커 → 해외 티커가 다른 경우 (국내 기준). 필요하면 settings.json 의 alias 로 덮어쓰기
DEFAULT_ALIAS = {}

# 해외 선물 심볼 배수 (바이낸스 1000PEPE → PEPE × 1000, 바이비트 SHIB1000 → SHIB × 1000)
# 1INCH·0G·2Z 처럼 숫자로 시작해도 배수가 아닌 코인은 정규식에 걸리지 않음
_MULT_RE = re.compile(r"^(1000000|100000|10000|1000|1M)([A-Z][A-Z0-9]*)$")
_MULT_SUFFIX_RE = re.compile(r"^([A-Z][A-Z0-9]*?[A-Z])(1000000|10000|1000)$")


def split_mult(base, allow_suffix=False):
    m = _MULT_RE.match(base)
    if m:
        pre, coin = m.groups()
        return coin, (1_000_000 if pre == "1M" else int(pre))
    if allow_suffix:
        m = _MULT_SUFFIX_RE.match(base)
        if m:
            return m.group(1), int(m.group(2))
    return base, 1


def fnum(x, default=None):
    try:
        if x is None or x == "":
            return default
        return float(x)
    except (TypeError, ValueError):
        return default


class HttpError(Exception):
    def __init__(self, status, body=""):
        super().__init__(f"HTTP {status} {body[:160]}")
        self.status = status


class Http:
    """호스트별 keep-alive 연결을 스레드마다 재사용하는 작은 HTTPS 클라이언트 (gzip 지원)."""

    def __init__(self):
        self._local = threading.local()

    def _pool(self):
        p = getattr(self._local, "pool", None)
        if p is None:
            p = self._local.pool = {}
        return p

    def get_json(self, url, timeout=8.0):
        return self.request_json("GET", url, timeout=timeout)

    def post_json(self, url, payload, headers=None, timeout=8.0):
        return self.request_json("POST", url, json.dumps(payload).encode("utf-8"),
                                 {"Content-Type": "application/json", **(headers or {})}, timeout)

    def request_json(self, method, url, body=None, headers=None, timeout=8.0):
        u = urllib.parse.urlsplit(url)
        path = u.path + ("?" + u.query if u.query else "")
        pool = self._pool()
        last_err = None
        hdr = {"User-Agent": UA, "Accept": "application/json",
               "Accept-Encoding": "gzip, deflate", "Connection": "keep-alive", **(headers or {})}
        for attempt in range(2):
            conn = pool.get(u.netloc)
            if conn is None:
                conn = http.client.HTTPSConnection(u.netloc, timeout=timeout, context=_CTX)
                pool[u.netloc] = conn
            try:
                conn.request(method, path, body=body, headers=hdr)
                r = conn.getresponse()
                body = r.read()
                enc = (r.getheader("Content-Encoding") or "").lower()
                if enc == "gzip":
                    body = gzip.decompress(body)
                elif enc == "deflate":
                    body = zlib.decompress(body)
                if (r.getheader("Connection") or "").lower() == "close":
                    conn.close()
                    pool.pop(u.netloc, None)
                if r.status != 200:
                    raise HttpError(r.status, body.decode("utf-8", "replace"))
                return json.loads(body)
            except HttpError:
                raise
            except (http.client.HTTPException, OSError, ValueError) as e:
                last_err = e
                try:
                    conn.close()
                except Exception:
                    pass
                pool.pop(u.netloc, None)
        raise last_err


HTTP = Http()


class Feed:
    """거래소 하나를 주기적으로 긁어 self.quotes 를 통째로 교체하는 스레드."""
    key = ""
    label = ""
    kind = ""  # dom / ovs / fx

    def __init__(self):
        self.http = HTTP
        self.quotes = {}
        self.updated = 0.0
        self.error = None
        self.fail_count = 0
        self.latency = None
        self.last_active = time.time()
        self._marks = {}
        self._stop = threading.Event()
        self.thread = None

    # 느린 메타데이터(종목명·유의·펀딩주기 등)는 성공했을 때만 시각을 기록
    def need(self, name, every):
        return time.time() - self._marks.get(name, 0) >= every

    def mark(self, name):
        self._marks[name] = time.time()

    def touch(self):
        self.last_active = time.time()

    def interval(self):
        # 화면에서 쓰는 중이면 1초, 아니면 4초
        return 1.0 if time.time() - self.last_active < 30 else 4.0

    def start(self):
        self.thread = threading.Thread(target=self.run, name=f"feed-{self.key}", daemon=True)
        self.thread.start()

    def stop(self):
        self._stop.set()

    def run(self):
        while not self._stop.is_set():
            t0 = time.time()
            wait = self.interval()
            try:
                self.poll()
                self.updated = time.time()
                self.latency = self.updated - t0
                self.error = None
                self.fail_count = 0
            except Exception as e:  # noqa: BLE001 - 어떤 오류든 다음 주기에 재시도
                self.fail_count += 1
                self.error = f"{type(e).__name__}: {e}"[:200]
                log.warning("%s 수집 실패(%d): %s", self.key, self.fail_count, self.error)
                if isinstance(e, HttpError) and e.status in (418, 429):
                    wait = 30.0  # 요청 제한 → 잠시 쉼
                else:
                    wait = min(15.0, 1.0 + self.fail_count * 2)
            self._stop.wait(max(0.15, wait - (time.time() - t0)))

    def poll(self):
        raise NotImplementedError

    def status(self):
        age = time.time() - self.updated if self.updated else None
        return {"key": self.key, "label": self.label, "ok": self.error is None and self.updated > 0,
                "age": round(age, 1) if age is not None else None,
                "latency": round(self.latency, 3) if self.latency else None,
                "error": self.error}


# ───────────────────────── 국내 ─────────────────────────

UPBIT_CAUTION_KO = {
    "PRICE_FLUCTUATIONS": "가격 급등락",
    "TRADING_VOLUME_SOARING": "거래량 급등",
    "DEPOSIT_AMOUNT_SOARING": "입금량 급등",
    "GLOBAL_PRICE_DIFFERENCES": "해외 가격차",
    "CONCENTRATION_OF_SMALL_ACCOUNTS": "소수계정 집중",
}

BITHUMB_WARN_KO = {
    "PRICE_SUDDEN_FLUCTUATION": "가격 급등락",
    "TRADING_VOLUME_SUDDEN_FLUCTUATION": "거래량 급등",
    "DEPOSIT_AMOUNT_SUDDEN_FLUCTUATION": "입금량 급등",
    "PRICE_DIFFERENCE_HIGH": "해외 가격차",
    "SPECIFIC_ACCOUNT_HIGH_TRANSACTION": "소수계정 집중",
    "EXCHANGE_TRADING_CONCENTRATION": "거래소 거래 집중",
}


class UpbitFeed(Feed):
    key, label, kind = "upbit", "업비트", "dom"

    def __init__(self):
        super().__init__()
        self.meta = {}

    def poll(self):
        if self.need("meta", 600):
            data = self.http.get_json("https://api.upbit.com/v1/market/all?is_details=true")
            meta = {}
            for m in data:
                mk = m.get("market", "")
                if not mk.startswith("KRW-"):
                    continue
                ev = m.get("market_event") or {}
                cautions = [UPBIT_CAUTION_KO.get(k, k) for k, v in (ev.get("caution") or {}).items() if v]
                meta[mk[4:]] = {"n": m.get("korean_name") or mk[4:],
                                "warn": bool(ev.get("warning")), "caution": cautions}
            self.meta = meta
            self.mark("meta")
        tick = self.http.get_json("https://api.upbit.com/v1/ticker/all?quote_currencies=KRW")
        markets = [t["market"] for t in tick]
        books = {}
        for i in range(0, len(markets), 100):
            ob = self.http.get_json("https://api.upbit.com/v1/orderbook?count=1&markets=" + ",".join(markets[i:i + 100]))
            for o in ob:
                units = o.get("orderbook_units") or []
                if units:
                    books[o["market"]] = (units[0].get("bid_price"), units[0].get("ask_price"))
        q = {}
        for t in tick:
            coin = t["market"][4:]
            md = self.meta.get(coin, {})
            b, a = books.get(t["market"], (None, None))
            q[coin] = {"n": md.get("n", coin), "p": t.get("trade_price"), "b": b, "a": a,
                       "v": t.get("acc_trade_price_24h") or 0.0, "c": t.get("signed_change_rate") or 0.0,
                       "warn": md.get("warn", False), "caution": md.get("caution", []),
                       "dep": None, "wd": None, "ts": t.get("timestamp")}
        self.quotes = q


class BithumbFeed(Feed):
    key, label, kind = "bithumb", "빗썸", "dom"

    def __init__(self):
        super().__init__()
        self.names, self.warn, self.cautions, self.wallet = {}, {}, {}, {}

    def poll(self):
        if self.need("meta", 600):
            data = self.http.get_json("https://api.bithumb.com/v1/market/all?isDetails=true")
            self.names = {m["market"][4:]: m.get("korean_name") or m["market"][4:]
                          for m in data if m.get("market", "").startswith("KRW-")}
            self.warn = {m["market"][4:]: (m.get("market_warning") == "CAUTION")
                         for m in data if m.get("market", "").startswith("KRW-")}
            self.mark("meta")
        if self.need("cautions", 60):
            try:
                data = self.http.get_json("https://api.bithumb.com/v1/market/virtual_asset_warning")
                c = defaultdict(list)
                for w in data:
                    mk = w.get("market", "")
                    if mk.startswith("KRW-"):
                        txt = BITHUMB_WARN_KO.get(w.get("warning_type"), w.get("warning_type") or "주의")
                        if txt not in c[mk[4:]]:
                            c[mk[4:]].append(txt)
                self.cautions = dict(c)
            except Exception as e:  # 부가 정보라 실패해도 시세는 계속
                log.info("bithumb 주의 목록 실패: %s", e)
            self.mark("cautions")
        if self.need("wallet", 60):
            try:
                data = self.http.get_json("https://api.bithumb.com/public/assetsstatus/ALL").get("data") or {}
                self.wallet = {c: (v.get("deposit_status") == 1, v.get("withdrawal_status") == 1)
                               for c, v in data.items() if isinstance(v, dict)}
            except Exception as e:
                log.info("bithumb 입출금 상태 실패: %s", e)
            self.mark("wallet")
        tick = self.http.get_json("https://api.bithumb.com/public/ticker/ALL_KRW").get("data") or {}
        ob = self.http.get_json("https://api.bithumb.com/public/orderbook/ALL_KRW?count=5").get("data") or {}
        q = {}
        for coin, t in tick.items():
            if not isinstance(t, dict):
                continue
            book = ob.get(coin) if isinstance(ob.get(coin), dict) else {}
            bid = next((fnum(x["price"]) for x in book.get("bids", []) if fnum(x.get("quantity"), 0) > 0), None)
            ask = next((fnum(x["price"]) for x in book.get("asks", []) if fnum(x.get("quantity"), 0) > 0), None)
            dep_wd = self.wallet.get(coin)
            q[coin] = {"n": self.names.get(coin, coin), "p": fnum(t.get("closing_price")), "b": bid, "a": ask,
                       "v": fnum(t.get("acc_trade_value_24H"), 0.0),
                       "c": (fnum(t.get("fluctate_rate_24H"), 0.0) or 0.0) / 100.0,
                       "warn": self.warn.get(coin, False), "caution": self.cautions.get(coin, []),
                       "dep": dep_wd[0] if dep_wd else None, "wd": dep_wd[1] if dep_wd else None,
                       "ts": fnum(tick.get("date"))}
        self.quotes = q


# ───────────────────────── 해외 (USDT 무기한) ─────────────────────────

def _put(q, coin, entry):
    """같은 코인에 배수 1 심볼과 1000배 심볼이 둘 다 있으면 배수 1(실물과 같은 단위)을 우선."""
    old = q.get(coin)
    if old is None or (old["m"] != 1 and entry["m"] == 1):
        q[coin] = entry


class BinanceFeed(Feed):
    key, label, kind = "binance", "바이낸스", "ovs"
    BASE = "https://fapi.binance.com"

    def __init__(self):
        super().__init__()
        self.syms, self.fint, self.funding, self.vol, self.specs = {}, {}, {}, {}, {}

    def poll(self):
        if self.need("meta", 3600):
            info = self.http.get_json(self.BASE + "/fapi/v1/exchangeInfo", timeout=15)
            syms, specs = {}, {}
            for s in info.get("symbols", []):
                if s.get("contractType") == "PERPETUAL" and s.get("quoteAsset") == "USDT" and s.get("status") == "TRADING":
                    coin, mult = split_mult(s["baseAsset"])
                    syms[s["symbol"]] = (coin, mult, s["baseAsset"])
                    flt = {f.get("filterType"): f for f in s.get("filters", [])}
                    specs[s["symbol"]] = {
                        "unit": s["baseAsset"], "mult": mult, "ct": 1.0,
                        "step": fnum((flt.get("LOT_SIZE") or {}).get("stepSize"), 0.0),
                        "minQty": fnum((flt.get("LOT_SIZE") or {}).get("minQty"), 0.0),
                        "maxMkt": fnum((flt.get("MARKET_LOT_SIZE") or {}).get("maxQty"), 0.0),
                        "minNotional": fnum((flt.get("MIN_NOTIONAL") or {}).get("notional"), 0.0)}
            self.specs = specs
            try:
                fi = self.http.get_json(self.BASE + "/fapi/v1/fundingInfo")
                self.fint = {x["symbol"]: int(x.get("fundingIntervalHours") or 8) for x in fi}
            except Exception as e:
                log.info("binance fundingInfo 실패: %s", e)
            self.syms = syms
            self.mark("meta")
        if self.need("funding", 5):
            pi = self.http.get_json(self.BASE + "/fapi/v1/premiumIndex")
            self.funding = {x["symbol"]: (fnum(x.get("lastFundingRate"), 0.0), int(x.get("nextFundingTime") or 0),
                                          fnum(x.get("markPrice"))) for x in pi}
            self.mark("funding")
        if self.need("vol", 60):
            t24 = self.http.get_json(self.BASE + "/fapi/v1/ticker/24hr")
            self.vol = {x["symbol"]: fnum(x.get("quoteVolume"), 0.0) for x in t24}
            self.mark("vol")
        book = self.http.get_json(self.BASE + "/fapi/v1/ticker/bookTicker")
        last = {x["symbol"]: fnum(x.get("price")) for x in self.http.get_json(self.BASE + "/fapi/v1/ticker/price")}
        q = {}
        for b in book:
            sym = b["symbol"]
            if sym not in self.syms:
                continue
            coin, mult, raw = self.syms[sym]
            fr, nf, mark = self.funding.get(sym, (None, None, None))
            entry = {"sym": sym, "m": mult, "p": _div(last.get(sym), mult), "b": _div(fnum(b.get("bidPrice")), mult),
                     "a": _div(fnum(b.get("askPrice")), mult), "mk": _div(mark, mult), "v": self.vol.get(sym, 0.0),
                     "fr": fr, "nf": nf, "fi": self.fint.get(sym, 8), "ts": b.get("time")}
            _put(q, coin, entry)
            if mult != 1:
                _put(q, raw, dict(entry, m=1, p=_mul(entry["p"], mult), b=_mul(entry["b"], mult),
                                  a=_mul(entry["a"], mult), mk=_mul(entry["mk"], mult)))
        self.quotes = q


class BybitFeed(Feed):
    key, label, kind = "bybit", "바이비트", "ovs"
    BASE = "https://api.bybit.com"

    def __init__(self):
        super().__init__()
        self.syms, self.specs = {}, {}

    def poll(self):
        if self.need("meta", 3600):
            syms, specs, cursor = {}, {}, ""
            for _ in range(5):
                url = self.BASE + "/v5/market/instruments-info?category=linear&limit=1000"
                if cursor:
                    url += "&cursor=" + urllib.parse.quote(cursor)
                d = self.http.get_json(url, timeout=20).get("result") or {}
                for s in d.get("list", []):
                    if (s.get("contractType") == "LinearPerpetual" and s.get("quoteCoin") == "USDT"
                            and s.get("status") == "Trading"):
                        coin, mult = split_mult(s["baseCoin"], allow_suffix=True)
                        fi = int(s.get("fundingInterval") or 480) / 60.0
                        syms[s["symbol"]] = (coin, mult, s["baseCoin"], fi)
                        lot = s.get("lotSizeFilter") or {}
                        specs[s["symbol"]] = {
                            "unit": s["baseCoin"], "mult": mult, "ct": 1.0,
                            "step": fnum(lot.get("qtyStep"), 0.0), "minQty": fnum(lot.get("minOrderQty"), 0.0),
                            "maxMkt": fnum(lot.get("maxMktOrderQty"), 0.0),
                            "minNotional": fnum(lot.get("minNotionalValue"), 0.0)}
                cursor = d.get("nextPageCursor") or ""
                if not cursor:
                    break
            self.syms, self.specs = syms, specs
            self.mark("meta")
        d = self.http.get_json(self.BASE + "/v5/market/tickers?category=linear", timeout=10).get("result") or {}
        q = {}
        for t in d.get("list", []):
            sym = t.get("symbol")
            if sym not in self.syms:
                continue
            coin, mult, raw, fi = self.syms[sym]
            fi = fnum(t.get("fundingIntervalHour"), fi) or fi
            entry = {"sym": sym, "m": mult, "p": _div(fnum(t.get("lastPrice")), mult),
                     "b": _div(fnum(t.get("bid1Price")), mult), "a": _div(fnum(t.get("ask1Price")), mult),
                     "mk": _div(fnum(t.get("markPrice")), mult), "v": fnum(t.get("turnover24h"), 0.0),
                     "fr": fnum(t.get("fundingRate")), "nf": int(fnum(t.get("nextFundingTime"), 0) or 0),
                     "fi": fi, "ts": None}
            _put(q, coin, entry)
            if mult != 1:
                _put(q, raw, dict(entry, m=1, p=_mul(entry["p"], mult), b=_mul(entry["b"], mult),
                                  a=_mul(entry["a"], mult), mk=_mul(entry["mk"], mult)))
        self.quotes = q


class OkxFeed(Feed):
    key, label, kind = "okx", "OKX", "ovs"
    BASE = "https://www.okx.com"

    def __init__(self):
        super().__init__()
        self.inst, self.funding, self.specs = {}, {}, {}

    def poll(self):
        if self.need("meta", 3600):
            d = self.http.get_json(self.BASE + "/api/v5/public/instruments?instType=SWAP", timeout=15).get("data") or []
            inst, specs = {}, {}
            for s in d:
                if (s.get("settleCcy") == "USDT" and s.get("ctType") == "linear" and s.get("state") == "live"
                        and s["instId"].endswith("-USDT-SWAP")):
                    base = (s.get("uly") or s["instId"]).split("-")[0]
                    ct = (fnum(s.get("ctVal"), 1.0) or 1.0) * (fnum(s.get("ctMult"), 1.0) or 1.0)
                    inst[s["instId"]] = (base, ct)
                    # OKX 주문 수량은 '계약 수' 단위 (1계약 = ct 코인)
                    specs[s["instId"]] = {"unit": "계약", "mult": 1, "ct": ct,
                                          "step": fnum(s.get("lotSz"), 1.0), "minQty": fnum(s.get("minSz"), 1.0),
                                          "maxMkt": fnum(s.get("maxMktSz"), 0.0), "minNotional": 0.0}
            self.inst, self.specs = inst, specs
            self.mark("meta")
        if self.need("funding", 10):
            d = self.http.get_json(self.BASE + "/api/v5/public/funding-rate?instId=ANY", timeout=15).get("data") or []
            f = {}
            for x in d:
                ft = int(fnum(x.get("fundingTime"), 0) or 0)
                nft = int(fnum(x.get("nextFundingTime"), 0) or 0)
                fi = round((nft - ft) / 3_600_000, 2) if nft and ft else 8
                f[x["instId"]] = (fnum(x.get("fundingRate")), ft, fi or 8)
            self.funding = f
            self.mark("funding")
        d = self.http.get_json(self.BASE + "/api/v5/market/tickers?instType=SWAP").get("data") or []
        q = {}
        for t in d:
            iid = t.get("instId")
            if iid not in self.inst:
                continue
            base, ct = self.inst[iid]
            last = fnum(t.get("last"))
            fr, nf, fi = self.funding.get(iid, (None, None, 8))
            vol_base = fnum(t.get("volCcy24h"), 0.0) or 0.0
            entry = {"sym": iid, "m": 1, "ct": ct, "p": last, "b": fnum(t.get("bidPx")), "a": fnum(t.get("askPx")),
                     "mk": None, "v": vol_base * (last or 0), "fr": fr, "nf": nf, "fi": fi,
                     "ts": int(fnum(t.get("ts"), 0) or 0)}
            _put(q, base, entry)
        self.quotes = q


def _div(x, m):
    return None if x is None else (x / m if m != 1 else x)


def _mul(x, m):
    return None if x is None else x * m


# ───────────────────────── 환율 ─────────────────────────

TV_HDR = {"Origin": "https://www.tradingview.com", "Referer": "https://www.tradingview.com/"}


def tv_scan(market, tickers, cols):
    """TradingView 공개 스캐너 → {티커: {컬럼: 값}}"""
    d = HTTP.post_json(f"https://scanner.tradingview.com/{market}/scan",
                       {"symbols": {"tickers": tickers}, "columns": cols}, TV_HDR)
    return {x["s"]: dict(zip(cols, x["d"])) for x in d.get("data", [])}


FUT_DELAY = 1200   # KRX 시세는 무료 공개 시 20분 지연


class FxFeed(Feed):
    """원/달러 현물(실시간) + KRX 미국달러선물(20분 지연).
    추정 현재 선물가 = 지금 현물 + (지연 선물가 − 20분 전 현물)  ← 베이시스는 천천히 움직인다는 가정"""
    key, label, kind = "fx", "환율", "fx"

    def __init__(self):
        super().__init__()
        self.rate = None
        self.rate_time = None
        self.source = None
        self.hist = []          # [(초, 현물)] 최근 40분
        self.fut = {}
        self._yahoo1m = []

    def interval(self):
        return 5.0

    def _spot(self):
        try:
            d = tv_scan("forex", ["FX_IDC:USDKRW"], ["close", "update_mode"]).get("FX_IDC:USDKRW") or {}
            rate = fnum(d.get("close"))
            if not rate:
                raise ValueError("현물 값 없음")
            return rate, int(time.time() * 1000), "ICE(TradingView)"
        except Exception as e:
            log.info("TradingView 환율 실패, Yahoo 사용: %s", e)
        try:
            d = self.http.get_json("https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?interval=1m&range=1d")
            meta = d["chart"]["result"][0]["meta"]
            rate = fnum(meta.get("regularMarketPrice"))
            if rate:
                return rate, (meta.get("regularMarketTime") or 0) * 1000, "Yahoo"
        except Exception as e:
            log.info("Yahoo 환율 실패: %s", e)
        if self.need("er", 1800) or not self.rate:
            d = self.http.get_json("https://open.er-api.com/v6/latest/USD")
            self.mark("er")
            return fnum(d["rates"]["KRW"]), int(d.get("time_last_update_unix") or 0) * 1000, "ExchangeRate-API(일 1회)"
        return self.rate, self.rate_time, self.source

    def _spot_at(self, t):
        """t초 무렵 현물 (내 기록 → 없으면 Yahoo 1분봉)"""
        best = None
        for ts, v in self.hist:
            if abs(ts - t) <= 90 and (best is None or abs(ts - t) < abs(best[0] - t)):
                best = (ts, v)
        if best:
            return best[1]
        try:
            if self.need("y1m", 120) or not self._yahoo1m:
                d = self.http.get_json("https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?interval=1m&range=1d")
                r = d["chart"]["result"][0]
                cl = (r.get("indicators", {}).get("quote") or [{}])[0].get("close") or []
                self._yahoo1m = [(int(a), c) for a, c in zip(r.get("timestamp") or [], cl) if c]
                self.mark("y1m")
            cands = [(abs(a - t), c) for a, c in self._yahoo1m if abs(a - t) <= 180]
            return min(cands)[1] if cands else None
        except Exception:
            return None

    def _futures(self, now):
        cols = ["close", "change_abs", "open", "high", "low", "volume", "update_mode", "last_bar_update_time"]
        d = tv_scan("futures", ["KRX:USD1!", "KRX:USD2!"], cols)
        f1, f2 = d.get("KRX:USD1!") or {}, d.get("KRX:USD2!") or {}
        p1 = fnum(f1.get("close"))
        if not p1:
            raise ValueError("달러선물 값 없음")
        upd = int(f1.get("last_bar_update_time") or 0)
        live = upd and now - upd < 600          # 10분 넘게 갱신이 없으면 장 마감으로 봄
        out = {"f1": p1, "f2": fnum(f2.get("close")), "chg": fnum(f1.get("change_abs")), "open": fnum(f1.get("open")),
               "hi": fnum(f1.get("high")), "lo": fnum(f1.get("low")), "vol": f1.get("volume"),
               "upd": upd * 1000 if upd else None, "live": bool(live), "delay": FUT_DELAY,
               "src": "KRX 미국달러선물 근월물 (TradingView, 20분 지연)"}
        if live:
            s20 = self._spot_at(min(now, upd) - FUT_DELAY)
            if s20:
                out["basis"] = round(p1 - s20, 2)
        elif self.fut.get("basis") is not None:
            out["basis"] = self.fut["basis"]     # 장 마감: 마지막 베이시스 유지
        return out

    def poll(self):
        now = time.time()
        rate, ts, src = self._spot()
        self.rate, self.rate_time, self.source = rate, ts, src
        if rate:
            self.hist.append((now, rate))
            self.hist = [h for h in self.hist if now - h[0] < 2700]
        if self.need("fut", 15):
            try:
                self.fut = self._futures(now)
                self.mark("fut")
            except Exception as e:
                log.info("달러선물 조회 실패: %s", e)
                self.fut = {**self.fut, "err": str(e)[:120]}
                self.mark("fut")
        fut = dict(self.fut)
        if fut.get("basis") is not None and rate and fut.get("live"):
            fut["est"] = round(rate + fut["basis"], 2)
        self.quotes = {"USD": {"p": self.rate, "ts": self.rate_time, "src": self.source}, "FUT": fut}


# ───────────────────────── 오더북 (선택 코인 상세용) ─────────────────────────

def domestic_orderbook(ex, coin):
    """[(가격KRW, 수량)] asks 오름차순 / bids 내림차순."""
    if ex == "upbit":
        d = HTTP.get_json(f"https://api.upbit.com/v1/orderbook?count=30&markets=KRW-{coin}")
    else:
        d = HTTP.get_json(f"https://api.bithumb.com/v1/orderbook?count=30&markets=KRW-{coin}")
    units = (d[0].get("orderbook_units") if d else None) or []
    asks = [(fnum(u["ask_price"]), fnum(u["ask_size"], 0)) for u in units if fnum(u.get("ask_size"), 0) > 0]
    bids = [(fnum(u["bid_price"]), fnum(u["bid_size"], 0)) for u in units if fnum(u.get("bid_size"), 0) > 0]
    asks.sort(key=lambda x: x[0])
    bids.sort(key=lambda x: -x[0])
    return {"asks": asks, "bids": bids, "ts": (d[0].get("timestamp") if d else None)}


def overseas_orderbook(ex, quote):
    """해외 호가를 '코인 1개 단위'로 환산해 돌려줌 (배수 심볼·OKX 계약 단위 보정)."""
    sym, mult = quote["sym"], quote.get("m", 1)
    if ex == "binance":
        d = HTTP.get_json(f"https://fapi.binance.com/fapi/v1/depth?symbol={sym}&limit=100")
        asks, bids, ts, ct = d.get("asks", []), d.get("bids", []), d.get("E"), 1.0
    elif ex == "bybit":
        r = HTTP.get_json(f"https://api.bybit.com/v5/market/orderbook?category=linear&symbol={sym}&limit=200")
        d = r.get("result") or {}
        asks, bids, ts, ct = d.get("a", []), d.get("b", []), d.get("ts"), 1.0
    else:
        r = HTTP.get_json(f"https://www.okx.com/api/v5/market/books?instId={sym}&sz=200")
        d = (r.get("data") or [{}])[0]
        asks, bids, ts, ct = d.get("asks", []), d.get("bids", []), int(fnum(d.get("ts"), 0) or 0), quote.get("ct", 1.0)

    def conv(levels):
        out = []
        for lv in levels:
            p, s = fnum(lv[0]), fnum(lv[1], 0)
            if p and s:
                out.append((p / mult, s * ct * mult))
        return out
    a, b = conv(asks), conv(bids)
    a.sort(key=lambda x: x[0])
    b.sort(key=lambda x: -x[0])
    return {"asks": a, "bids": b, "ts": ts}


def make_feeds():
    return {"upbit": UpbitFeed(), "bithumb": BithumbFeed(), "binance": BinanceFeed(),
            "bybit": BybitFeed(), "okx": OkxFeed(), "fx": FxFeed()}
