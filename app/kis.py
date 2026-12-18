"""토마곰 김프 대시보드 - 한국투자증권 Open API 실시간 달러선물 (선택 기능)

- 시세 전용: 웹소켓 접속키(approval key)만 받는다. 계좌·주문·토큰 API는 부르지 않는다.
- 표준 라이브러리만 사용 (웹소켓 클라이언트를 직접 구현). KIS 공식 웹소켓 주소가 ws:// 평문이다.
- 근월물 종목코드는 한국투자증권 공개 종목 마스터(fo_com_code.mst)에서 6시간마다 다시 찾는다
  → 만기(셋째 월요일) 뒤에는 자동으로 다음 월물로 넘어간다.
- 구독: 주간 H0CFCNT0(상품선물 체결)·H0CFASP0(호가), 야간 H0MFCNT0·H0MFASP0 (KRX 야간시장)
"""
import base64
import hashlib
import io
import json
import logging
import os
import socket
import ssl
import struct
import threading
import time
import urllib.error
import urllib.request
import zipfile

log = logging.getLogger("kis")

REST = {"real": "https://openapi.koreainvestment.com:9443", "mock": "https://openapivts.koreainvestment.com:29443"}
WS = {"real": ("ops.koreainvestment.com", 21000), "mock": ("ops.koreainvestment.com", 31000)}
WS_PATH = "/tryitout"
MASTER_URL = "https://new.real.download.dws.co.kr/common/master/fo_com_code.mst.zip"
GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

LIVE_SEC = 90          # 마지막 시세가 이 안에 왔으면 '실시간'으로 본다
MASTER_EVERY = 6 * 3600
AK_EVERY = 12 * 3600   # 접속키 재사용 시간 (유효 24시간)
SILENT_MAX = 600       # 이만큼 아무 메시지(시세·PINGPONG)도 없으면 끊고 다시 연결

# 상품선물 실시간체결가 [실시간-022] 필드 순서 (KIS 공식 예제 기준)
CCNL_COLS = ["futs_shrn_iscd", "bsop_hour", "futs_prdy_vrss", "prdy_vrss_sign", "futs_prdy_ctrt", "futs_prpr",
             "futs_oprc", "futs_hgpr", "futs_lwpr", "last_cnqn", "acml_vol", "acml_tr_pbmn", "hts_thpr", "mrkt_basis",
             "dprt", "nmsc_fctn_stpl_prc", "fmsc_fctn_stpl_prc", "spead_prc", "hts_otst_stpl_qty",
             "otst_stpl_qty_icdc", "oprc_hour", "oprc_vrss_prpr_sign", "oprc_vrss_nmix_prpr", "hgpr_hour",
             "hgpr_vrss_prpr_sign", "hgpr_vrss_nmix_prpr", "lwpr_hour", "lwpr_vrss_prpr_sign", "lwpr_vrss_nmix_prpr",
             "shnu_rate", "cttr", "esdg", "otst_stpl_rgbf_qty_icdc", "thpr_basis", "futs_askp1", "futs_bidp1",
             "askp_rsqn1", "bidp_rsqn1"]
C = {k: i for i, k in enumerate(CCNL_COLS)}
# 상품선물 실시간호가 [실시간-023]: 코드, 시간, 매도호가1~5, 매수호가1~5, 매도건수1~5, 매수건수1~5, 매도잔량1~5, 매수잔량1~5 …
A_ASK1, A_BID1, A_ASKQ1, A_BIDQ1 = 2, 7, 22, 27

TRS = {"H0CFCNT0": ("ccnl", "day"), "H0CFASP0": ("asp", "day"),
       "H0MFCNT0": ("ccnl", "night"), "H0MFASP0": ("asp", "night")}


class AuthError(Exception):
    """앱 키 문제 — 키를 고치기 전까지는 자주 다시 시도하지 않는다."""


def _num(s):
    try:
        v = float(str(s).strip())
        return v if v == v else None
    except (TypeError, ValueError):
        return None


def _short(e):
    return (f"{e}" or type(e).__name__)[:140]


# ───────────────────────── 종목 마스터 ─────────────────────────

def front_month_usd(timeout=15):
    """한국투자증권 상품선물 마스터에서 미국달러선물 근월물을 찾는다.
    → {"day": 단축코드(주간 tr_key), "night": 표준코드 8자리(야간 tr_key), "name", "month": "YYYYMM"}"""
    raw = urllib.request.urlopen(urllib.request.Request(MASTER_URL, headers={"User-Agent": "tomagom-kimp"}),
                                 timeout=timeout, context=ssl.create_default_context()).read()
    z = zipfile.ZipFile(io.BytesIO(raw))
    text = z.read(z.namelist()[0]).decode("cp949", "replace")
    cands = []
    for r in text.splitlines():
        if len(r) < 60 or r[1:2] != "1":          # 상품종류 1 = 선물 (2 = 스프레드)
            continue
        short, std, name = r[2:11].strip(), r[11:23].strip(), r[23:55].strip()
        p2 = r[55:].lstrip()
        base, mcls = p2[9:12], p2[8:9]
        if base != "USD" or not name.startswith("미국달러"):
            continue
        month = name.split()[-1] if name.split() and name.split()[-1].isdigit() else ""
        cands.append((mcls != "1", month, short, std, name))
    if not cands:
        raise ValueError("종목 마스터에 미국달러선물이 없습니다")
    cands.sort()
    _, month, short, std, name = cands[0]
    night = std[3:11] if std.startswith("KR4") and len(std) >= 11 else short
    return {"day": short, "night": night, "name": name, "month": month}


# ───────────────────────── 접속키 ─────────────────────────

def approval_key(env, appkey, secret, timeout=10):
    body = json.dumps({"grant_type": "client_credentials", "appkey": appkey, "secretkey": secret}).encode()
    req = urllib.request.Request(REST[env] + "/oauth2/Approval", data=body, method="POST",
                                 headers={"Content-Type": "application/json; charset=utf-8", "User-Agent": "tomagom-kimp"})
    try:
        d = json.loads(urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()).read())
    except urllib.error.HTTPError as e:
        txt = e.read().decode("utf-8", "replace")
        try:
            j = json.loads(txt)
            msg = j.get("error_description") or j.get("msg1") or txt
        except ValueError:
            msg = txt or f"HTTP {e.code}"
        if e.code in (401, 403) or "appkey" in msg.lower() or "AppKey" in msg or "유효하지" in msg:
            raise AuthError(f"한국투자증권: {msg[:120]}") from None
        raise ConnectionError(f"접속키 발급 실패 HTTP {e.code}: {msg[:120]}") from None
    ak = d.get("approval_key")
    if not ak:
        raise AuthError("한국투자증권: " + str(d.get("error_description") or d.get("msg1") or "접속키를 받지 못했습니다")[:120])
    return ak


# ───────────────────────── 최소 웹소켓 클라이언트 (RFC 6455) ─────────────────────────

class WSClient:
    def __init__(self, host, port, path="/", timeout=10.0):
        self.sock = socket.create_connection((host, port), timeout=timeout)
        self.buf = bytearray()
        self._frag, self._frag_op = None, None
        self.wlock = threading.Lock()
        key = base64.b64encode(os.urandom(16)).decode()
        req = (f"GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: tomagom-kimp\r\n\r\n")
        self.sock.sendall(req.encode())
        while b"\r\n\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("웹소켓 연결 중 서버가 끊음")
            self.buf += chunk
            if len(self.buf) > 65536:
                raise ConnectionError("웹소켓 응답이 너무 김")
        head, _, rest = bytes(self.buf).partition(b"\r\n\r\n")
        self.buf = bytearray(rest)
        lines = head.decode("latin-1").split("\r\n")
        if " 101" not in lines[0]:
            raise ConnectionError(f"웹소켓 거부: {lines[0][:80]}")
        hdr = {k.strip().lower(): v.strip() for k, v in (ln.split(":", 1) for ln in lines[1:] if ":" in ln)}
        want = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()
        if hdr.get("sec-websocket-accept") != want:
            raise ConnectionError("웹소켓 응답 키 불일치")
        self.sock.settimeout(1.0)

    def _send(self, op, payload):
        n = len(payload)
        hdr = bytearray([0x80 | op])
        if n < 126:
            hdr.append(0x80 | n)
        elif n < 65536:
            hdr.append(0x80 | 126)
            hdr += struct.pack(">H", n)
        else:
            hdr.append(0x80 | 127)
            hdr += struct.pack(">Q", n)
        mask = os.urandom(4)
        hdr += mask
        data = bytes(b ^ mask[i & 3] for i, b in enumerate(payload))
        with self.wlock:
            self.sock.sendall(bytes(hdr) + data)

    def send_text(self, s):
        self._send(0x1, s.encode("utf-8"))

    def pong(self, payload=b""):
        self._send(0xA, payload[:125])

    def close(self):
        try:
            self._send(0x8, struct.pack(">H", 1000))
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass

    def _frame(self):
        b = self.buf
        if len(b) < 2:
            return None
        fin, op, masked, n, i = b[0] & 0x80, b[0] & 0x0F, b[1] & 0x80, b[1] & 0x7F, 2
        if n == 126:
            if len(b) < 4:
                return None
            n, i = struct.unpack(">H", bytes(b[2:4]))[0], 4
        elif n == 127:
            if len(b) < 10:
                return None
            n, i = struct.unpack(">Q", bytes(b[2:10]))[0], 10
        mk = None
        if masked:
            if len(b) < i + 4:
                return None
            mk, i = bytes(b[i:i + 4]), i + 4
        if len(b) < i + n:
            return None
        p = bytes(b[i:i + n])
        del b[:i + n]
        if mk:
            p = bytes(x ^ mk[j & 3] for j, x in enumerate(p))
        return op, bool(fin), p

    def recv(self):
        """완성된 메시지 (op, bytes). 1초 안에 없으면 None."""
        while True:
            fr = self._frame()
            if fr is None:
                try:
                    chunk = self.sock.recv(65536)
                except socket.timeout:
                    return None
                if not chunk:
                    raise ConnectionError("서버가 연결을 끊음")
                self.buf += chunk
                continue
            op, fin, p = fr
            if op == 0x9:
                self.pong(p)
            elif op == 0xA:
                pass
            elif op == 0x8:
                code = struct.unpack(">H", p[:2])[0] if len(p) >= 2 else ""
                raise ConnectionError(f"서버가 연결 종료 {code} {p[2:].decode('utf-8', 'replace')}".strip())
            elif op == 0x0:
                if self._frag is not None:
                    self._frag += p
                    if fin:
                        out, o = bytes(self._frag), self._frag_op
                        self._frag = None
                        return o, out
            elif not fin:
                self._frag, self._frag_op = bytearray(p), op
            else:
                return op, p


# ───────────────────────── 실시간 달러선물 ─────────────────────────

class KisFutures:
    """설정(kis)이 켜져 있으면 웹소켓을 유지하며 최신 체결·호가를 들고 있는다."""

    def __init__(self, settings_fn):
        self._settings = settings_fn
        self.lock = threading.Lock()
        self.state, self.msg = "off", "꺼짐"
        self.codes = {}
        self.q = {}
        self.sub = {}
        self.last_rx = 0.0
        self.down_since = None
        self._gen = 0
        self._wake = threading.Event()
        self._ak, self._ak_at, self._ak_sig = None, 0.0, None
        self._mst_at = 0.0
        self._ws = None
        self._fail = 0
        self.thread = None

    # 설정
    def cfg(self):
        return (self._settings() or {}).get("kis") or {}

    def configured(self):
        c = self.cfg()
        return bool(c.get("enabled") and c.get("appkey") and c.get("appsecret"))

    def reload(self):
        """설정이 바뀌면 호출 → 지금 연결을 끊고 새 설정으로 다시 연결."""
        self._gen += 1
        self._wake.set()

    def start(self):
        self.thread = threading.Thread(target=self.run, name="kis", daemon=True)
        self.thread.start()

    def _set(self, state, msg):
        with self.lock:
            self.state, self.msg = state, msg
            if state == "ok":
                self.down_since = None
            elif state in ("error", "connecting") and self.down_since is None:
                self.down_since = time.time()
            elif state == "off":
                self.down_since = None

    # 밖에서 읽는 값
    def live_quote(self):
        with self.lock:
            q = dict(self.q)
            ok = self.state == "ok" and q and time.time() - self.last_rx < LIVE_SEC
        if not ok:
            return None
        p = q.get("p")
        if not p and q.get("bid") and q.get("ask"):
            p = (q["bid"] + q["ask"]) / 2
        if not p:
            return None
        q["p"] = p
        q.update(code=self.codes.get("day"), name=self.codes.get("name"), src="한국투자증권 실시간")
        return q

    def status(self):
        c = self.cfg()
        with self.lock:
            age = time.time() - self.last_rx if self.last_rx else None
            return {"enabled": bool(c.get("enabled")), "env": c.get("env") or "real", "state": self.state,
                    "msg": self.msg, "code": self.codes.get("day"), "night_code": self.codes.get("night"),
                    "name": self.codes.get("name"), "month": self.codes.get("month"),
                    "session": self.q.get("session"), "age": round(age, 1) if age is not None else None,
                    "live": bool(self.state == "ok" and age is not None and age < LIVE_SEC),
                    "subs": dict(self.sub)}

    def down_for(self):
        if not self.configured():
            return 0.0
        with self.lock:
            return time.time() - self.down_since if self.down_since else 0.0

    # 스레드
    def run(self):
        wait = 0.0
        while True:
            if wait:
                self._wake.wait(wait)
            self._wake.clear()
            if not self.configured():
                c = self.cfg()
                self._set("off", "꺼짐" if not c.get("enabled") else "앱 키와 앱 시크릿을 넣어 주세요")
                with self.lock:
                    self.q, self.sub = {}, {}
                wait = 3600.0
                continue
            gen = self._gen
            try:
                self._session(gen)
                self._fail, wait = 0, 0.3
            except AuthError as e:
                self._ak = None
                self._set("error", str(e))
                log.warning("실시간 달러선물 인증 실패: %s", e)
                wait = 600.0
            except Exception as e:  # noqa: BLE001 - 네트워크 오류는 다시 연결
                self._fail += 1
                wait = float(min(60, 2 ** min(self._fail, 6)))
                self._set("error", f"연결 끊김 — {_short(e)} · {int(wait)}초 뒤 다시 연결")
                log.info("실시간 달러선물 연결 끊김(%d): %s", self._fail, _short(e))
            finally:
                ws, self._ws = self._ws, None
                if ws:
                    ws.close()

    def _ensure_codes(self, c, force=False):
        if not force and self.codes and time.time() - self._mst_at < MASTER_EVERY:
            return False
        old = dict(self.codes)
        try:
            codes = front_month_usd()
            self._mst_at = time.time()
        except Exception as e:  # noqa: BLE001
            if self.codes:
                log.info("종목 마스터 갱신 실패(기존 코드 유지): %s", _short(e))
                self._mst_at = time.time() - MASTER_EVERY + 600   # 10분 뒤 재시도
                return False
            if not (c.get("code") or "").strip():
                raise ConnectionError(f"종목 마스터 받기 실패: {_short(e)}") from None
            codes = {}
        ov = (c.get("code") or "").strip().upper()
        if ov and ov != codes.get("day"):
            codes = {"day": ov, "night": None, "name": f"직접 지정 {ov}", "month": ""}
        with self.lock:
            self.codes = codes
        return old.get("day") != codes.get("day")

    def _approval(self, env, appkey, secret):
        sig = hashlib.sha256(f"{env}|{appkey}|{secret}".encode()).hexdigest()
        if self._ak and self._ak_sig == sig and time.time() - self._ak_at < AK_EVERY:
            return self._ak
        ak = approval_key(env, appkey, secret)
        self._ak, self._ak_at, self._ak_sig = ak, time.time(), sig
        return ak

    def _session(self, gen):
        c = self.cfg()
        env = "mock" if c.get("env") == "mock" else "real"
        self._set("connecting", "달러선물 근월물 찾는 중…")
        self._ensure_codes(c, force=not self.codes)
        self._set("connecting", "한국투자증권 접속키 받는 중…")
        ak = self._approval(env, c["appkey"], c["appsecret"])
        self._set("connecting", "웹소켓 연결 중…")
        host, port = WS[env]
        ws = self._ws = WSClient(host, port, WS_PATH)
        subs = [("H0CFCNT0", self.codes["day"]), ("H0CFASP0", self.codes["day"])]
        if c.get("night", True) and self.codes.get("night"):
            subs += [("H0MFCNT0", self.codes["night"]), ("H0MFASP0", self.codes["night"])]
        with self.lock:
            self.sub = {tr: "요청 중" for tr, _ in subs}
            self.q = {}
        for tr, key in subs:
            ws.send_text(json.dumps({"header": {"approval_key": ak, "custtype": "P", "tr_type": "1",
                                                "content-type": "utf-8"},
                                     "body": {"input": {"tr_id": tr, "tr_key": key}}}))
            time.sleep(0.05)
        self._set("ok", f"연결됨 · {self.codes.get('name') or self.codes['day']} · 체결 기다리는 중")
        last_any = time.time()
        while gen == self._gen:
            m = ws.recv()
            now = time.time()
            if m is None:
                if now - last_any > SILENT_MAX:
                    raise ConnectionError(f"{SILENT_MAX // 60}분 동안 응답 없음")
                if now - self._mst_at > MASTER_EVERY and self._ensure_codes(c):
                    log.info("달러선물 월물 변경 → %s 로 다시 구독", self.codes.get("day"))
                    return
                continue
            last_any = now
            self._handle(ws, m[1].decode("utf-8", "replace"))

    def _handle(self, ws, text):
        if text[:1] in ("0", "1"):
            parts = text.split("|", 3)
            if len(parts) < 4 or text[0] == "1":       # 1 = 암호화(체결통보) — 시세에는 없음
                return
            kind = TRS.get(parts[1])
            if not kind:
                return
            try:
                n = max(1, int(parts[2]))
            except ValueError:
                n = 1
            f = parts[3].split("^")
            if n > 1:
                per = len(f) // n
                f = f[(n - 1) * per:n * per]
            self._apply(kind[0], kind[1], f)
            return
        try:
            d = json.loads(text)
        except ValueError:
            return
        h, b = d.get("header") or {}, d.get("body") or {}
        tr = h.get("tr_id")
        if tr == "PINGPONG":
            ws.pong(text.encode("utf-8"))
            return
        msg = str(b.get("msg1") or "").strip()
        ok = str(b.get("rt_cd")) == "0"
        with self.lock:
            if tr in self.sub:
                self.sub[tr] = "구독 중" if ok else (msg or "오류")
        if ok:
            return
        low = msg.lower()
        log.info("실시간 구독 응답 %s: %s", tr, msg)
        if "approval" in low:
            self._ak = None
            raise ConnectionError(f"접속키 오류({msg[:60]})")
        if "already in use" in low:
            raise AuthError("같은 앱 키로 다른 프로그램이 실시간 시세를 쓰는 중입니다 "
                            "(한국투자증권은 앱 키 하나당 웹소켓 1개). 그 프로그램을 끄거나 앱 키를 하나 더 발급하세요.")
        with self.lock:
            day_bad = all(v not in ("구독 중", "요청 중") for k, v in self.sub.items() if k.startswith("H0CF"))
        if day_bad:
            self._set("error", f"주간 달러선물 구독 실패: {msg[:80]}")

    def _apply(self, kind, sess, f):
        now = time.time()
        g = lambda i: _num(f[i]) if i < len(f) else None  # noqa: E731
        with self.lock:
            q = self.q
            if kind == "ccnl":
                p = g(C["futs_prpr"])
                if not p:
                    return
                chg = g(C["futs_prdy_vrss"])
                sign = f[C["prdy_vrss_sign"]] if len(f) > C["prdy_vrss_sign"] else ""
                if chg is not None and chg > 0 and sign in ("4", "5"):
                    chg = -chg
                q.update(p=p, chg=chg, open=g(C["futs_oprc"]), hi=g(C["futs_hgpr"]), lo=g(C["futs_lwpr"]),
                         vol=g(C["acml_vol"]), t_trade=int(now * 1000))
                a, b = g(C["futs_askp1"]), g(C["futs_bidp1"])
            else:
                a, b = g(A_ASK1), g(A_BID1)
                q.update(askq=g(A_ASKQ1), bidq=g(A_BIDQ1))
            if a:
                q["ask"] = a
            if b:
                q["bid"] = b
            q.update(t=int(now * 1000), session=sess, hour=f[1] if len(f) > 1 else "")
            self.last_rx = now
            if self.state == "ok":
                self.msg = f"실시간 수신 중 · {'주간' if sess == 'day' else '야간'} · {self.codes.get('name') or ''}".strip(" ·")
