"""토마곰 김프 대시보드 — 로컬 서버

실행하면 이 PC가 대시보드 서버가 됩니다.
  - 이 PC 브라우저: http://localhost:9393
  - 같은 와이파이의 휴대폰: http://<이 PC의 내부 IP>:9393
거래소 공개 시세만 읽습니다. API 키·주문 기능 없음.
"""
import json
import logging
import logging.handlers
import os
import socket
import sys
import threading
import time
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.2.0"

if getattr(sys, "frozen", False):          # PyInstaller exe
    BASE = getattr(sys, "_MEIPASS", os.path.dirname(sys.executable))
    APP_DIR = os.path.dirname(sys.executable)
else:
    BASE = os.path.dirname(os.path.abspath(__file__))
    APP_DIR = os.path.dirname(BASE)
sys.path.insert(0, BASE)
WEB_DIR = os.path.join(BASE, "web")
DATA_DIR = os.path.join(APP_DIR, "data")


def _writable(d):
    try:
        os.makedirs(d, exist_ok=True)
        t = os.path.join(d, ".write_test")
        with open(t, "w") as f:
            f.write("ok")
        os.remove(t)
        return True
    except OSError:
        return False


if not _writable(DATA_DIR):   # Program Files 처럼 쓰기 금지 폴더에 둔 경우
    DATA_DIR = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "TomagomKimp", "data")
    os.makedirs(DATA_DIR, exist_ok=True)

import analytics  # noqa: E402
from alerts import AlertEngine, send_telegram  # noqa: E402
from feeds import domestic_orderbook, make_feeds, overseas_orderbook  # noqa: E402
from kis import KisFutures  # noqa: E402
from store import Store  # noqa: E402

log = logging.getLogger("tomagom")
DOMS, OVSS = ("upbit", "bithumb"), ("binance", "bybit", "okx")
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json",
        ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"}


def setup_logging():
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    fh = logging.handlers.RotatingFileHandler(os.path.join(DATA_DIR, "tomagom.log"), maxBytes=2_000_000,
                                              backupCount=2, encoding="utf-8")
    fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root.addHandler(fh)
    ch = logging.StreamHandler(sys.stdout)
    ch.setLevel(logging.WARNING)
    ch.setFormatter(logging.Formatter("%(asctime)s %(message)s", "%H:%M:%S"))
    root.addHandler(ch)


def lan_ips():
    """휴대폰 접속용 내부 IP. 기본 경로(실제 와이파이/랜) IP를 맨 앞에."""
    primary = None
    try:   # UDP connect 는 패킷을 보내지 않고, 인터넷으로 나가는 인터페이스의 IP만 알아냄
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        primary = s.getsockname()[0]
        s.close()
    except OSError:
        pass
    ips = set()
    try:
        ips.update(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        pass
    ips = {ip for ip in ips if not ip.startswith(("127.", "169.254."))}

    def rank(ip):
        if ip == primary:
            return (0, ip)
        if ip.startswith(("192.168.", "10.")) or (ip.startswith("172.") and 16 <= int(ip.split(".")[1]) <= 31):
            return (1, ip)
        return (2, ip)            # 100.x (VPN) 등
    if primary and not primary.startswith(("127.", "169.254.")):
        ips.add(primary)
    return sorted(ips, key=rank)


class Hub:
    """1초마다 틱: 알림 평가, 1분 기록, SSE 구독자 깨우기."""

    def __init__(self, feeds, store, engine):
        self.feeds, self.store, self.engine = feeds, store, engine
        self.seq = 0
        self.cond = threading.Condition()
        self._snap = {}
        self._snap_lock = threading.Lock()
        self._pos = (-1, [])
        self.active_pairs = {}
        self.btc = {"pct": None, "kfx": None}
        self._last_rec = 0
        self._last_prune = 0
        self._last_btc = 0

    def touch_pair(self, dom, ovs):
        self.active_pairs[(dom, ovs)] = time.time()
        self.feeds[dom].touch()
        self.feeds[ovs].touch()

    def run(self):
        threading.Thread(target=self._warm, daemon=True).start()
        while True:
            t0 = time.time()
            self.seq += 1
            try:
                self.engine.evaluate(self.feeds, self.btc.get("pct"))
            except Exception:
                log.exception("알림 평가 오류")
            if t0 - self._last_rec >= 60:
                self._last_rec = t0
                threading.Thread(target=self._record, daemon=True).start()
            if t0 - self._last_btc >= 30:
                self._last_btc = t0
                self._update_btc()
            with self.cond:
                self.cond.notify_all()
            time.sleep(max(0.05, 1.0 - (time.time() - t0)))

    def _warm(self):
        time.sleep(3)
        try:
            analytics.btc_history()
        except Exception as e:
            log.warning("BTC 1년 이력 준비 실패: %s", e)

    def _update_btc(self):
        """기본 거래소 쌍의 BTC 환율김프와 1년 백분위."""
        try:
            dp = self.store.settings.get("default_pair") or {}
            m = analytics.pair_metrics(self.feeds, "BTC", dp.get("dom", "upbit"), dp.get("ovs", "binance"))
            hist = analytics._cache.get("btc_hist")
            if m and m.get("kfx") is not None and hist:
                vals = [r["kfx"] for r in analytics.last_year(hist[1]) if r.get("kfx") is not None]
                if vals:
                    self.btc = {"kfx": m["kfx"], "pct": 100.0 * sum(v <= m["kfx"] for v in vals) / len(vals)}
        except Exception:
            log.exception("BTC 백분위 계산 오류")

    def _record(self):
        s = self.store.settings
        cpos = [p for p in self.store.positions if p.get("kind") != "tf"]
        coins = {"BTC", "ETH", "XRP"} | set(s.get("favorites") or []) | {p["coin"] for p in cpos}
        dp = s.get("default_pair") or {}
        pairs = {(dp.get("dom", "upbit"), dp.get("ovs", "binance"))}
        pairs |= {(p["dom"], p["ovs"]) for p in cpos}
        now = time.time()
        pairs |= {k for k, t in self.active_pairs.items() if now - t < 180}
        rows, ts = [], int(now * 1000)
        for dom, ovs in pairs:
            if now - (self.feeds[dom].updated or 0) > 10 or now - (self.feeds[ovs].updated or 0) > 10:
                continue
            for c in coins:
                m = analytics.pair_metrics(self.feeds, c, dom, ovs, s.get("alias"))
                if m and m.get("kin") is not None:
                    rows.append((ts, dom, ovs, c, m["kin"], m["kout"], m["klast"], m["t_last"], m["U"], m["fx"]))
        try:
            self.store.db.write(rows)
            fq = self.feeds["fx"].quotes
            spot, fut = (fq.get("USD") or {}).get("p"), analytics.fut_now(self.feeds)
            uu = analytics.mid(self.feeds["upbit"].quotes.get("USDT"))
            ub = analytics.mid(self.feeds["bithumb"].quotes.get("USDT"))
            if spot or uu:
                self.store.db.write_fx((ts, uu, ub, spot, fut.get("f1") if fut.get("live") else None, fut.get("est"),
                                        fut["rt"]["p"] if fut.get("rt") else None))
            if now - self._last_prune > 86400:
                self._last_prune = now
                self.store.db.prune()
        except Exception:
            log.exception("기록 실패")

    def wait(self, last_seq, timeout=15):
        with self.cond:
            if self.seq == last_seq:
                self.cond.wait(timeout)
        return self.seq

    def positions_live(self):
        seq = self.seq
        if self._pos[0] == seq:
            return self._pos[1]
        out = []
        for p in self.store.positions:
            try:
                if p.get("kind") == "tf":
                    live = analytics.tf_live(p, self.feeds, self.store.settings)
                else:
                    live = analytics.position_live(p, self.feeds, self.store.settings)
            except Exception as e:
                live = {"id": p["id"], "ok": False, "err": str(e)[:100]}
            out.append({"p": p, "live": live})
        self._pos = (seq, out)
        return out

    def snapshot_bytes(self, dom, ovs):
        key, seq = (dom, ovs), self.seq
        with self._snap_lock:
            hit = self._snap.get(key)
            if hit and hit[0] == seq:
                return hit[1]
        snap = analytics.build_snapshot(self.feeds, dom, ovs, self.store.settings)
        snap["seq"] = seq
        snap["positions"] = self.positions_live()
        snap["hold"] = self.engine.hold_reason
        snap["btc"] = self.btc
        snap["unread"] = sum(1 for e in self.engine.events if not e.get("read"))
        data = json.dumps(snap, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        with self._snap_lock:
            self._snap[key] = (seq, data)
        return data


class Handler(BaseHTTPRequestHandler):
    server_version = "TomagomKimp/" + VERSION
    hub = None
    store = None
    feeds = None
    engine = None
    port = 8787

    def log_message(self, fmt, *args):   # 콘솔을 깨끗하게
        pass

    # ── 공통 ──
    def _send(self, code, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _q(self):
        u = urllib.parse.urlsplit(self.path)
        q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        return u.path, q

    def _pair(self, q):
        dp = self.store.settings.get("default_pair") or {}
        dom = q.get("dom") if q.get("dom") in DOMS else dp.get("dom", "upbit")
        ovs = q.get("ovs") if q.get("ovs") in OVSS else dp.get("ovs", "binance")
        return dom, ovs

    def _coin(self, q):
        c = (q.get("coin") or "").upper()
        return c if c.isalnum() and len(c) <= 20 else None

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1_000_000:
            raise ValueError("요청이 너무 큽니다")
        raw = self.rfile.read(n) if n else b"{}"
        return json.loads(raw.decode("utf-8") or "{}")

    # ── GET ──
    def do_GET(self):
        path, q = self._q()
        try:
            if path == "/api/stream":
                return self._stream(*self._pair(q))
            if path == "/api/snapshot":
                dom, ovs = self._pair(q)
                self.hub.touch_pair(dom, ovs)
                return self._send(200, self.hub.snapshot_bytes(dom, ovs))
            if path == "/api/depth":
                return self._depth(q)
            if path == "/api/compare":
                coin = self._coin(q)
                return self._send(200, {"coin": coin, "rows": analytics.compare(self.feeds, coin, self.store.settings.get("alias"))})
            if path == "/api/btc-history":
                return self._send(200, analytics.btc_history())
            if path == "/api/intraday":
                return self._intraday(q)
            if path == "/api/fx-series":
                return self._fx_series(q)
            if path == "/api/settings":
                return self._send(200, self.store.public_settings())
            if path == "/api/positions":
                return self._send(200, self.hub.positions_live())
            if path == "/api/alerts":
                return self._send(200, {"events": list(self.engine.events)[-200:],
                                        "rules": self.store.settings["alerts"].get("rules", [])})
            if path == "/api/info":
                return self._send(200, {"name": "토마곰 김프 대시보드", "version": VERSION, "port": self.port,
                                        "lan": [f"http://{ip}:{self.port}" for ip in lan_ips()],
                                        "data_dir": DATA_DIR})
            return self._static(path)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass
        except Exception as e:
            log.exception("GET %s 오류", path)
            try:
                self._send(502, {"error": f"{type(e).__name__}: {e}"[:300]})
            except Exception:
                pass

    def _static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        rel = os.path.normpath(urllib.parse.unquote(path).lstrip("/"))
        full = os.path.join(WEB_DIR, rel)
        if rel.startswith("..") or not os.path.abspath(full).startswith(os.path.abspath(WEB_DIR)) or not os.path.isfile(full):
            return self._send(404, {"error": "없는 경로"})
        with open(full, "rb") as f:
            data = f.read()
        self._send(200, data, MIME.get(os.path.splitext(full)[1].lower(), "application/octet-stream"),
                   {"Cache-Control": "no-cache"})

    def _stream(self, dom, ovs):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        last_seq = -1
        last_alert = self.engine.seq
        self.wfile.write(b"retry: 3000\n\n")
        while True:
            seq = self.hub.wait(last_seq, 15)
            self.hub.touch_pair(dom, ovs)
            if seq != last_seq:
                last_seq = seq
                self.wfile.write(b"event: snap\ndata: " + self.hub.snapshot_bytes(dom, ovs) + b"\n\n")
                new = self.engine.since(last_alert)
                if new:
                    last_alert = new[-1]["id"]
                    self.wfile.write(b"event: alert\ndata: " + json.dumps(new, ensure_ascii=False).encode("utf-8") + b"\n\n")
            else:
                self.wfile.write(b": ping\n\n")
            self.wfile.flush()

    def _depth(self, q):
        coin = self._coin(q)
        dom, ovs = self._pair(q)
        alias = self.store.settings.get("alias") or {}
        oq = self.feeds[ovs].quotes.get(alias.get(coin, coin))
        res = {"coin": coin, "dom": dom, "ovs": ovs, "t": int(time.time() * 1000),
               "U": analytics.mid(self.feeds[dom].quotes.get("USDT")),
               "fx": (self.feeds["fx"].quotes.get("USD") or {}).get("p")}
        errs = []
        out = {}

        def get_dom():
            try:
                out["d"] = domestic_orderbook(dom, coin)
            except Exception as e:
                errs.append(f"국내 호가: {e}")

        def get_ovs():
            try:
                out["o"] = overseas_orderbook(ovs, oq)
            except Exception as e:
                errs.append(f"해외 호가: {e}")
        ths = [threading.Thread(target=get_dom)]
        if oq:
            ths.append(threading.Thread(target=get_ovs))
        else:
            errs.append("해외 선물 미상장")
        for t in ths:
            t.start()
        for t in ths:
            t.join(10)
        res["dom_book"], res["ovs_book"] = out.get("d"), out.get("o")
        res["spec"] = self.feeds[ovs].specs.get(oq["sym"]) if oq else None
        res["sym"] = oq["sym"] if oq else None
        res["errors"] = errs
        self._send(200, res)

    def _intraday(self, q):
        coin = self._coin(q)
        dom, ovs = self._pair(q)
        oq = self.feeds[ovs].quotes.get((self.store.settings.get("alias") or {}).get(coin, coin))
        res = {"coin": coin, "dom": dom, "ovs": ovs, "candles": None, "rec": None, "q7": None}
        rng = q.get("rng") if q.get("rng") in analytics.RANGES else "1d"
        hours = {"1d": 24, "7d": 168, "30d": 720}[rng]
        res["rng"] = rng
        if oq:
            try:
                res["candles"] = analytics.intraday(coin, dom, ovs, oq, rng)
            except Exception as e:
                res["err"] = f"캔들 조회 실패: {e}"[:200]
        rec = self.store.db.series(dom, ovs, coin, hours)
        if rec:
            res["rec"] = {"t": [r[0] for r in rec], "kin": [r[1] for r in rec], "kout": [r[2] for r in rec]}
        res["q7"] = self.store.db.quantiles(dom, ovs, coin, 7)
        self._send(200, res)

    def _fx_series(self, q):
        rng = q.get("rng") if q.get("rng") in analytics.RANGES else "1d"
        res = analytics.fx_series(rng)
        rec = self.store.db.fx_series({"1d": 24, "7d": 168, "30d": 720}[rng])
        res = dict(res)
        res["rec"] = {"t": [r[0] for r in rec], "spot": [r[3] for r in rec], "f1": [r[4] for r in rec],
                      "est": [r[5] for r in rec], "fr": [r[6] for r in rec]}
        self._send(200, res)

    # ── POST ──
    def do_POST(self):
        path, q = self._q()
        # 다른 웹사이트가 몰래 설정을 바꾸지 못하도록 사용자 정의 헤더 요구 (CORS 사전요청 차단)
        if self.headers.get("X-Tomagom") != "1":
            return self._send(403, {"error": "forbidden"})
        try:
            body = self._body()
            if path == "/api/settings":
                recon = bool(body.pop("kis_reconnect", False)) if isinstance(body, dict) else False
                before = json.dumps(self.store.settings.get("kis") or {}, sort_keys=True)
                res = self.store.update_settings(body)
                if json.dumps(self.store.settings.get("kis") or {}, sort_keys=True) != before or recon:
                    feeds_fx = self.feeds["fx"]
                    if getattr(feeds_fx, "kis", None):
                        feeds_fx.kis.reload()
                return self._send(200, res)
            if path == "/api/positions":
                p = self.store.upsert_position(body)
                return self._send(200, p)
            if path == "/api/positions/delete":
                self.store.delete_position(body.get("id"))
                return self._send(200, {"ok": True})
            if path == "/api/alerts/rules":
                self.store.update_settings({"alerts": {"rules": body.get("rules", [])}})
                return self._send(200, {"ok": True})
            if path == "/api/alerts/read":
                self.engine.mark_read(body.get("upto"))
                return self._send(200, {"ok": True})
            if path == "/api/alerts/test":
                tg = self.store.settings.get("telegram") or {}
                if not (tg.get("token") and tg.get("chat_id")):
                    return self._send(200, {"ok": False, "error": "봇 토큰과 chat id를 먼저 저장하세요"})
                ok, err = send_telegram(tg["token"], tg["chat_id"], "[토마곰] 테스트 알림입니다. 이 메시지가 보이면 설정 완료!")
                return self._send(200, {"ok": ok, "error": err})
            return self._send(404, {"error": "없는 경로"})
        except Exception as e:
            log.exception("POST %s 오류", path)
            self._send(400, {"error": str(e)[:300]})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # 윈도우에서 SO_REUSEADDR 를 켜면 다른 프로그램이 쓰는 포트를 겹쳐 잡을 수 있어 끔
    allow_reuse_address = os.name != "nt"


def port_in_use(port):
    # 윈도우는 닫힌 포트 연결 거부에 ~2초 걸려서 짧은 타임아웃 사용 (열린 포트는 즉시 연결됨)
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.3):
            return True
    except OSError:
        return False


def already_running(port):
    try:
        import urllib.request
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/info", timeout=1.5) as r:
            return json.loads(r.read()).get("name") == "토마곰 김프 대시보드"
    except Exception:
        return False


def main():
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except Exception:
        pass
    setup_logging()
    if os.name == "nt":
        try:
            import ctypes
            ctypes.windll.kernel32.SetConsoleTitleW("토마곰 김프 대시보드 - 이 창을 닫으면 종료됩니다")
        except Exception:
            pass
    store = Store(DATA_DIR)
    port = int(store.settings.get("port") or 9393)
    httpd = None
    for p in range(port, port + 20):
        if port_in_use(p):
            if already_running(p):    # 이미 켜져 있으면 브라우저만 열고 끝
                print(f"이미 실행 중입니다 → http://localhost:{p} 을 엽니다.")
                webbrowser.open(f"http://localhost:{p}")
                time.sleep(2)
                return
            continue                  # 다른 프로그램이 쓰는 포트는 건너뜀
        try:
            httpd = Server(("0.0.0.0", p), Handler)
            port = p
            break
        except OSError:
            continue
    if httpd is None:
        print("사용 가능한 포트를 찾지 못했습니다. data\\settings.json 의 port 를 바꿔 주세요.")
        input("엔터를 누르면 종료합니다.")
        return
    Handler.port = port
    feeds = make_feeds()
    feeds["fx"].kis = KisFutures(lambda: store.settings)   # 한국투자증권 실시간 달러선물 (설정에서 켤 때만 연결)
    feeds["fx"].kis.start()
    dp = store.settings.get("default_pair") or {}
    for k, f in feeds.items():
        if k not in (dp.get("dom"), dp.get("ovs"), "fx"):
            f.last_active = 0   # 안 보는 거래소는 느리게
        f.start()
    engine = AlertEngine(store)
    hub = Hub(feeds, store, engine)
    Handler.hub, Handler.store, Handler.feeds, Handler.engine = hub, store, feeds, engine
    threading.Thread(target=hub.run, name="hub", daemon=True).start()

    line = "=" * 58
    print(line)
    print("  토마곰 김프 대시보드  v" + VERSION)
    print(line)
    print(f"  이 PC에서 열기      : http://localhost:{port}")
    ips = lan_ips()
    if ips:
        print(f"  휴대폰(같은 와이파이): http://{ips[0]}:{port}")
    for ip in ips[1:]:
        print(f"  └ 안 되면 이 주소    : http://{ip}:{port}")
    print(f"  데이터 폴더         : {DATA_DIR}")
    print("  거래소 공개 시세만 읽습니다 (API 키·주문 기능 없음)")
    print("  종료: 이 창을 닫거나 Ctrl+C")
    print(line)
    if store.settings.get("open_browser", True):
        threading.Timer(1.5, lambda: webbrowser.open(f"http://localhost:{port}")).start()
    try:
        httpd.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        print("종료합니다.")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
