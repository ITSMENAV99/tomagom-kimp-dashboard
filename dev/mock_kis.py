"""테스트용 가짜 한국투자증권 서버 (접속키 REST + 실시간 웹소켓). 이 PC 안에서만 돎.
- POST /oauth2/Approval : 테스트 키(PSTESTKEY0000 / TESTSECRET9999)면 접속키 TESTAK, 아니면 403
- ws :18421 : 구독 응답 → 0.5초마다 체결·호가, 15초마다 PINGPONG, 가끔 2건 묶음 메시지
- 제어: GET http://127.0.0.1:18443/ctl/drop  → 지금 웹소켓 연결을 서버가 끊음 (자동 재연결 시험)
        GET http://127.0.0.1:18443/ctl/state → 접속키 발급 횟수·구독 목록·pong 수신 수
- 로그: 인자로 준 파일 (기본: 이 파일 옆 mock.log)
사용법은 dev/run_with_mock.py 맨 위 설명 참고.
"""
import base64, hashlib, json, os, random, socket, struct, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RFC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
STATE = {"conns": [], "pongs": 0, "subs": [], "approvals": 0, "price": 1341.0}
LOG = open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "mock.log"), "a", encoding="utf-8")


def log(*a):
    LOG.write(time.strftime("%H:%M:%S ") + " ".join(str(x) for x in a) + "\n"); LOG.flush()


class Rest(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _j(self, code, d):
        b = json.dumps(d, ensure_ascii=False).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        if self.path == "/oauth2/Approval":
            STATE["approvals"] += 1
            ok = body.get("appkey") == "PSTESTKEY0000" and body.get("secretkey") == "TESTSECRET9999" and body.get("grant_type") == "client_credentials"
            log("approval", "ok" if ok else "bad", body.get("appkey"))
            return self._j(200, {"approval_key": "TESTAK"}) if ok else self._j(403, {"error_description": "유효하지 않은 AppKey입니다.", "error_code": "EGW00103"})
        self._j(404, {})

    def do_GET(self):
        if self.path == "/ctl/drop":
            for c in list(STATE["conns"]):
                try: c.shutdown(socket.SHUT_RDWR); c.close()
                except OSError: pass
            log("ctl drop")
            return self._j(200, {"dropped": True})
        if self.path == "/ctl/state":
            return self._j(200, {k: v for k, v in STATE.items() if k != "conns"})
        self._j(404, {})


def frame(op, payload):
    n = len(payload); h = bytearray([0x80 | op])
    if n < 126: h.append(n)
    elif n < 65536: h.append(126); h += struct.pack(">H", n)
    else: h.append(127); h += struct.pack(">Q", n)
    return bytes(h) + payload


def read_frames(buf):
    out = []
    while len(buf) >= 2:
        op, n, i = buf[0] & 0x0F, buf[1] & 0x7F, 2
        if n == 126:
            if len(buf) < 4: break
            n, i = struct.unpack(">H", bytes(buf[2:4]))[0], 4
        elif n == 127:
            if len(buf) < 10: break
            n, i = struct.unpack(">Q", bytes(buf[2:10]))[0], 10
        masked = buf[1] & 0x80
        if not masked:
            raise ValueError("client frame not masked")
        if len(buf) < i + 4 + n: break
        mk = bytes(buf[i:i + 4]); p = bytes(x ^ mk[j & 3] for j, x in enumerate(buf[i + 4:i + 4 + n]))
        del buf[:i + 4 + n]
        out.append((op, p))
    return out


def ccnl(tr, code, p, n=1):
    recs = []
    for k in range(n):
        f = ["0"] * 50
        px = p + 0.1 * k
        f[0], f[1], f[2], f[3], f[4], f[5] = code, time.strftime("%H%M%S"), f"{abs(px - 1336.9):.2f}", "2" if px >= 1336.9 else "5", "0.31", f"{px:.2f}"
        f[6], f[7], f[8], f[9], f[10] = "1337.00", f"{max(px, 1345):.2f}", f"{min(px, 1333):.2f}", "3", "45210"
        f[34], f[35] = f"{px + 0.1:.2f}", f"{px:.2f}"
        recs.append("^".join(f))
    return f"0|{tr}|{n:03d}|" + "^".join(recs)


def asp(tr, code, p):
    f = ["0"] * 38
    f[0], f[1] = code, time.strftime("%H%M%S")
    for i in range(5): f[2 + i] = f"{p + 0.1 * (i + 1):.2f}"; f[7 + i] = f"{p - 0.1 * i:.2f}"
    f[22], f[27] = "120", "95"
    return f"0|{tr}|001|" + "^".join(f)


def handle(c):
    buf = bytearray()
    while b"\r\n\r\n" not in buf:
        d = c.recv(4096)
        if not d: return
        buf += d
    head, _, rest = bytes(buf).partition(b"\r\n\r\n")
    hdr = {k.strip().lower(): v.strip() for k, v in (l.split(":", 1) for l in head.decode().split("\r\n")[1:] if ":" in l)}
    acc = base64.b64encode(hashlib.sha1((hdr["sec-websocket-key"] + RFC_GUID).encode()).digest()).decode()
    c.sendall(f"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {acc}\r\n\r\n".encode())
    log("ws connected", head.split(b"\r\n")[0].decode())
    STATE["conns"].append(c)
    buf = bytearray(rest); subs = {}; c.settimeout(0.1); last_ping = time.time(); last_data = 0; k = 0
    try:
        while True:
            try:
                d = c.recv(65536)
                if not d: log("client closed"); return
                buf += d
            except socket.timeout:
                pass
            for op, p in read_frames(buf):
                if op == 0x8: log("client close frame"); return
                if op == 0xA:
                    STATE["pongs"] += 1; log("pong received", p[:60]); continue
                if op == 0x1:
                    m = json.loads(p); h, i = m["header"], m["body"]["input"]
                    good = h.get("approval_key") == "TESTAK"
                    tr, key = i["tr_id"], i["tr_key"]
                    STATE["subs"].append([tr, key, good])
                    log("subscribe", tr, key, "ok" if good else "bad key")
                    if good:
                        subs[tr] = key
                        msg = {"header": {"tr_id": tr, "tr_key": key, "encrypt": "N"}, "body": {"rt_cd": "0", "msg_cd": "OPSP0000", "msg1": "SUBSCRIBE SUCCESS", "output": {"iv": "x", "key": "y"}}}
                    else:
                        msg = {"header": {"tr_id": tr, "tr_key": key, "encrypt": "N"}, "body": {"rt_cd": "1", "msg_cd": "OPSP0011", "msg1": "invalid approval : NOT FOUND"}}
                    c.sendall(frame(0x1, json.dumps(msg).encode()))
            now = time.time()
            if now - last_ping > 15:
                last_ping = now
                c.sendall(frame(0x1, json.dumps({"header": {"tr_id": "PINGPONG", "datetime": time.strftime("%Y%m%d%H%M%S")}}).encode()))
                log("PINGPONG sent")
            if subs.get("H0CFCNT0") and now - last_data > 0.5:
                last_data = now; k += 1
                STATE["price"] = round(STATE["price"] + random.choice([-0.1, 0, 0, 0.1]), 1)
                p = STATE["price"]
                code = subs["H0CFCNT0"]
                c.sendall(frame(0x1, ccnl("H0CFCNT0", code, p, n=2 if k % 10 == 0 else 1).encode()))
                if subs.get("H0CFASP0"):
                    c.sendall(frame(0x1, asp("H0CFASP0", code, p).encode()))
    except OSError as e:
        log("ws closed", e)
    finally:
        if c in STATE["conns"]: STATE["conns"].remove(c)


def ws_server():
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("127.0.0.1", 18421)); s.listen(5)
    while True:
        c, _ = s.accept()
        threading.Thread(target=handle, args=(c,), daemon=True).start()


threading.Thread(target=ws_server, daemon=True).start()
log("mock up")
ThreadingHTTPServer(("127.0.0.1", 18443), Rest).serve_forever()
