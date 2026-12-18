"""서버 쪽 알림 엔진: 브라우저를 닫아도 동작하고, 텔레그램으로 휴대폰에 보낼 수 있다.

남발 방지
- confirm: 조건이 연속 n틱(약 n초) 맞아야 발송
- hysteresis: 기준선을 반대 방향으로 h%p 넘어가야 다시 무장
- cooldown: 같은 알림 키는 최소 간격
- 테더 급변·데이터 지연 중에는 김프 알림 보류
"""
import json
import logging
import os
import threading
import time
import urllib.request
from collections import deque

from analytics import pair_metrics, position_live, tf_live

log = logging.getLogger("alerts")

EX_KO = {"upbit": "업비트", "bithumb": "빗썸", "binance": "바이낸스", "bybit": "바이비트", "okx": "OKX"}
METRIC_KO = {"kin": "진입김프", "kout": "탈출김프", "klast": "체결김프", "kfx": "환율김프", "tv": "테더값"}


def pct(x, d=2):
    return "—" if x is None else f"{x * 100:+.{d}f}%"


class AlertEngine:
    def __init__(self, store):
        self.store = store
        self.started = time.time()
        self.state = {}
        self.events = deque(maxlen=300)
        self.seq = 0
        self.lock = threading.Lock()
        self.hold_reason = None
        self._u_hist = deque(maxlen=3700)   # (ts, U) 약 1시간
        self._log_path = os.path.join(store.dir, "alerts_log.json")
        try:
            with open(self._log_path, "r", encoding="utf-8") as f:
                for e in json.load(f)[-300:]:
                    self.events.append(e)
                    self.seq = max(self.seq, e.get("id", 0))
        except Exception:
            pass

    # ── 발송 ──
    def fire(self, key, level, title, body, coin=None):
        with self.lock:
            self.seq += 1
            ev = {"id": self.seq, "ts": int(time.time() * 1000), "level": level, "title": title,
                  "body": body, "coin": coin, "key": key, "read": False}
            self.events.append(ev)
            try:
                with open(self._log_path, "w", encoding="utf-8") as f:
                    json.dump(list(self.events), f, ensure_ascii=False)
            except OSError:
                pass
        log.info("알림 [%s] %s - %s", level, title, body)
        tg = self.store.settings.get("telegram") or {}
        if tg.get("enabled") and tg.get("token") and tg.get("chat_id"):
            threading.Thread(target=send_telegram, args=(tg["token"], tg["chat_id"], f"[토마곰] {title}\n{body}"),
                             daemon=True).start()
        return ev

    def since(self, last_id):
        with self.lock:
            return [e for e in self.events if e["id"] > last_id]

    def mark_read(self, upto=None):
        with self.lock:
            for e in self.events:
                if upto is None or e["id"] <= upto:
                    e["read"] = True

    def check(self, key, cond, rearm, now, level, title, body, coin=None, confirm=None, cooldown=None):
        a = self.store.settings["alerts"]
        confirm = a.get("confirm", 3) if confirm is None else confirm
        cooldown = a.get("cooldown", 300) if cooldown is None else cooldown
        st = self.state.setdefault(key, {"armed": True, "hits": 0, "last": 0})
        if not st["armed"]:
            if rearm:
                st["armed"], st["hits"] = True, 0
            return
        if cond:
            st["hits"] += 1
            if st["hits"] >= confirm and now - st["last"] >= cooldown:
                self.fire(key, level, title, body, coin)
                st.update(armed=False, last=now, hits=0)
        else:
            st["hits"] = 0

    # ── 한 틱 평가 ──
    def evaluate(self, feeds, btc_pct=None):
        s = self.store.settings
        a = s.get("alerts") or {}
        if not a.get("enabled", True):
            return
        now = time.time()
        h = (a.get("hysteresis", 0.2) or 0) / 100
        hold = None

        # 시스템: 테더 급변·데이터 끊김
        dom0 = (s.get("default_pair") or {}).get("dom", "upbit")
        uq = feeds[dom0].quotes.get("USDT") or {}
        U = (uq.get("b") + uq.get("a")) / 2 if uq.get("b") and uq.get("a") else uq.get("p")
        if U:
            self._u_hist.append((now, U))
            u1 = next((u for t, u in self._u_hist if now - t <= 60), None)
            u60 = self._u_hist[0][1] if self._u_hist and now - self._u_hist[0][0] > 3000 else None
            if u1 and abs(U / u1 - 1) > 0.003:
                hold = f"테더 1분 변동 {pct(U / u1 - 1)}"
            if a.get("system", True) and u60:
                ch = U / u60 - 1
                self.check("sys:usdt1h", abs(ch) >= 0.005, abs(ch) < 0.003, now, "warn",
                           f"테더 1시간 {pct(ch)} 변동", f"{EX_KO[dom0]} USDT {U:,.1f}원 — 전 종목 김프·담보 원화가치가 함께 움직입니다.",
                           confirm=1, cooldown=1800)
        for k, f in feeds.items():
            age = now - (f.updated or self.started)   # 막 켜졌을 때 '끊김' 오경보 방지
            if k != "fx" and a.get("system", True):
                self.check(f"sys:stale:{k}", age > 30, age < 5, now, "warn", f"{f.label} 데이터 끊김",
                           f"{int(age)}초째 갱신 없음 — 이 거래소 김프는 믿지 마세요.", confirm=1, cooldown=600)
        kis = getattr(feeds.get("fx"), "kis", None)
        if kis and a.get("system", True):
            down = kis.down_for()
            self.check("sys:kis", down > 90, down == 0, now, "warn", "실시간 달러선물 연결 끊김",
                       f"{kis.msg} — 그동안 달러선물은 20분 지연 시세로 계산합니다.", confirm=1, cooldown=1800)
        self.hold_reason = hold

        # 사용자 규칙
        for r in a.get("rules") or []:
            if not r.get("enabled", True) or hold:
                continue
            dom, ovs, coin = r.get("dom", "upbit"), r.get("ovs", "binance"), r.get("coin", "BTC")
            if self._stale(feeds, dom, ovs, now):
                continue
            m = pair_metrics(feeds, coin, dom, ovs, s.get("alias"))
            if not m:
                continue
            metric = r.get("metric", "kin")
            v = m["t_out"] if metric == "tv" else m.get(metric)
            if v is None:
                continue
            thr = float(r.get("value", 0))
            if metric != "tv":
                thr /= 100
            hh = thr * 0.002 if metric == "tv" else h
            le = r.get("op", "le") == "le"
            cond = v <= thr if le else v >= thr
            rearm = v > thr + hh if le else v < thr - hh
            vs = f"{v:,.2f}원" if metric == "tv" else pct(v)
            ts = f"{thr:,.2f}원" if metric == "tv" else pct(thr)
            self.check(f"rule:{r.get('id')}", cond, rearm, now, "entry" if le else "exit",
                       f"{coin} {METRIC_KO.get(metric, metric)} {vs} ({'≤' if le else '≥'} {ts})",
                       f"{EX_KO.get(dom, dom)}×{EX_KO.get(ovs, ovs)} · 진입 {pct(m['kin'])} / 탈출 {pct(m['kout'])}"
                       + (f" · {r['note']}" if r.get("note") else ""), coin)

        # BTC 환율김프 1년 백분위
        if btc_pct is not None and not hold:
            lo, hi = a.get("btc_pct_low") or 0, a.get("btc_pct_high") or 0
            if lo:
                self.check("btc:pctlow", btc_pct <= lo, btc_pct > lo + 5, now, "entry",
                           f"BTC 환율김프 1년 하위 {btc_pct:.0f}%", "1년 분포 기준 낮은 구간입니다(환율 기준).", "BTC",
                           confirm=60, cooldown=3600)
            if hi:
                self.check("btc:pcthigh", btc_pct >= hi, btc_pct < hi - 5, now, "exit",
                           f"BTC 환율김프 1년 상위 {100 - btc_pct:.0f}%", "1년 분포 기준 높은 구간입니다(환율 기준).", "BTC",
                           confirm=60, cooldown=3600)

        # 포지션 자동 감시
        if a.get("position", True):
            for p in self.store.positions:
                if p.get("kind") == "tf":
                    self._tf_checks(p, feeds, s, now)
                    continue
                try:
                    lv = position_live(p, feeds, s)
                except Exception as e:
                    log.debug("포지션 평가 실패 %s", e)
                    continue
                if not lv.get("ok"):
                    continue
                pid, coin = p["id"], p["coin"]
                tag = f"{coin} ({EX_KO.get(p['dom'])}×{EX_KO.get(p['ovs'])})"
                if not hold and not self._stale(feeds, p["dom"], p["ovs"], now):
                    tg = lv["target"] / 100
                    self.check(f"pos:{pid}:target", lv["tv_gain"] >= tg, lv["tv_gain"] < tg - h, now, "exit",
                               f"{tag} 목표 도달 {pct(lv['tv_gain'])}",
                               f"탈출 테더값 {lv['Tx']:,.2f}원 (진입 {lv['Te']:,.2f}원) · 예상손익 {lv['total']:+,.0f}원")
                    if p.get("stop") not in (None, ""):
                        sl = float(p["stop"]) / 100
                        self.check(f"pos:{pid}:stop", lv["tv_gain"] <= sl, lv["tv_gain"] > sl + h, now, "danger",
                                   f"{tag} 손절선 {pct(lv['tv_gain'])}", f"예상손익 {lv['total']:+,.0f}원")
                if lv.get("liq_buf") is not None:
                    self.check(f"pos:{pid}:liq", lv["liq_buf"] < 0.10, lv["liq_buf"] > 0.13, now, "danger",
                               f"{tag} 청산 여유 {lv['liq_buf'] * 100:.1f}%",
                               f"청산가 약 {lv['liq']:,.6g} USDT · 담보 추가 또는 양쪽 같은 수량 축소 검토", confirm=2)
                if lv.get("fday") is not None:
                    self.check(f"pos:{pid}:fund", lv["fday"] <= -0.0005, lv["fday"] >= 0, now, "warn",
                               f"{tag} 펀딩 마이너스 (일 {lv['fday'] * 100:+.3f}%)",
                               "숏이 펀딩비를 내는 중입니다. 보유 기간이 길면 수익을 갉아먹습니다.", confirm=5, cooldown=3600)
                blocked = lv.get("dep") is False or lv.get("wd") is False
                self.check(f"pos:{pid}:wallet", blocked or lv.get("warn"), not blocked and not lv.get("warn"), now,
                           "danger", f"{tag} {'유의종목 지정' if lv.get('warn') else '입출금 중단'}",
                           "김프가 정상으로 돌아오지 않을 수 있습니다. 정리 계획을 확인하세요.", confirm=1, cooldown=3600)

    def _tf_checks(self, p, feeds, s, now):
        """테더 + 달러선물 포지션: 목표·손절 손익(원)"""
        try:
            lv = tf_live(p, feeds, s)
        except Exception as e:
            log.debug("테더·선물 포지션 평가 실패 %s", e)
            return
        if not lv.get("ok"):
            return
        pid, tag = p["id"], f"테더+달러선물 ({EX_KO.get(p.get('dom'), '')})"
        tgt, stop = p.get("target_won"), p.get("stop_won")
        if tgt not in (None, ""):
            tgt = float(tgt)
            self.check(f"tf:{pid}:target", lv["total"] >= tgt, lv["total"] < tgt * 0.8, now, "exit",
                       f"{tag} 목표 손익 도달 {lv['total']:+,.0f}원",
                       f"테더 {lv['U']:,.1f} · 선물 {lv['F']:,.2f} · 괴리 {lv['spread']:+.2f}원", confirm=5)
        if stop not in (None, ""):
            stop = -abs(float(stop))
            self.check(f"tf:{pid}:stop", lv["total"] <= stop, lv["total"] > stop * 0.8, now, "danger",
                       f"{tag} 손절선 {lv['total']:+,.0f}원", f"괴리 {lv['spread']:+.2f}원", confirm=5)

    def _stale(self, feeds, dom, ovs, now):
        return any(now - (feeds[k].updated or 0) > 3 for k in (dom, ovs))


def send_telegram(token, chat_id, text):
    try:
        req = urllib.request.Request(
            f"https://api.telegram.org/bot{token}/sendMessage",
            data=json.dumps({"chat_id": chat_id, "text": text}).encode("utf-8"),
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read()).get("ok", False), None
    except Exception as e:
        log.warning("텔레그램 전송 실패: %s", e)
        return False, str(e)[:200]
