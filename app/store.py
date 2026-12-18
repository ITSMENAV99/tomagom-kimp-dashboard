"""설정·포지션(JSON)과 1분 김프 기록(SQLite) 저장소. 모두 data 폴더 안에만 저장."""
import copy
import json
import logging
import os
import sqlite3
import threading
import time
import uuid

log = logging.getLogger("store")

DEFAULT_SETTINGS = {
    "port": 9393,
    "open_browser": True,
    "fees": {"upbit": 0.05, "bithumb": 0.04, "binance": 0.05, "bybit": 0.055, "okx": 0.05, "krxfut": 0.003},
    "default_pair": {"dom": "upbit", "ovs": "binance"},
    "amount": 10_000_000,
    "target_pct": 0.5,          # 탈출 목표: 진입 테더값 대비 +0.5% (왕복 수수료 0.2% + 목표 0.3%)
    "entry_mark": -0.3,         # 진입 유리 하이라이트: 진입 김프(테더 기준) ≤ −0.3%
    "favorites": ["BTC", "ETH", "XRP"],
    "alias": {},                # 국내 티커 → 해외 티커 (예: {"BTT": "BTT"})
    "exclude": [],              # 표에서 뺄 국내 티커
    "mmr": {"BTC": 0.5, "ETH": 0.5, "default": 1.0},
    "alerts": {
        "enabled": True,
        "cooldown": 300,        # 같은 알림 재발송 최소 간격(초)
        "hysteresis": 0.2,      # 기준선을 반대로 이만큼(%p) 넘어가야 다시 울림
        "confirm": 3,           # 연속 n회(약 n초) 조건 충족 시에만 발송
        "position": True,       # 포지션 목표·청산·펀딩·입출금 자동 감시
        "system": True,         # 테더 급변·데이터 끊김
        "btc_pct_low": 0,       # BTC 환율김프 1년 백분위가 이 값 이하 (0 = 끔)
        "btc_pct_high": 0,      # 이 값 이상 (0 = 끔)
        "rules": [],
    },
    "telegram": {"enabled": False, "token": "", "chat_id": ""},
    # 한국투자증권 Open API — 달러선물 실시간 시세 (시세 전용, 이 PC data 폴더에만 저장)
    "kis": {"enabled": False, "appkey": "", "appsecret": "", "env": "real", "night": True, "code": ""},
}


def _merge(base, over):
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


class JsonFile:
    def __init__(self, path, default):
        self.path, self.default = path, default
        self.lock = threading.Lock()

    def load(self):
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return copy.deepcopy(self.default)
        except Exception as e:
            log.error("%s 읽기 실패(%s) → 백업 후 기본값 사용", self.path, e)
            try:
                os.replace(self.path, self.path + ".broken")
            except OSError:
                pass
            return copy.deepcopy(self.default)

    def save(self, data):
        tmp = self.path + ".tmp"
        with self.lock:
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
            os.replace(tmp, self.path)


class Store:
    def __init__(self, data_dir):
        os.makedirs(data_dir, exist_ok=True)
        self.dir = data_dir
        self._settings_f = JsonFile(os.path.join(data_dir, "settings.json"), {})
        self._pos_f = JsonFile(os.path.join(data_dir, "positions.json"), [])
        self.settings = _merge(DEFAULT_SETTINGS, self._settings_f.load())
        self.positions = self._pos_f.load()
        if not isinstance(self.positions, list):
            self.positions = []
        self._settings_f.save(self.settings)
        self.db = Recorder(os.path.join(data_dir, "kimp_log.db"))

    # 설정
    def public_settings(self):
        s = copy.deepcopy(self.settings)
        tok = s["telegram"].get("token") or ""
        s["telegram"]["token"] = ("●●●●" + tok[-4:]) if tok else ""
        s["telegram"]["has_token"] = bool(tok)
        k = s.get("kis") or {}
        for f in ("appkey", "appsecret"):
            v = k.get(f) or ""
            k["has_" + f] = bool(v)
            k[f] = ("●●●●" + v[-4:]) if v else ""
        return s

    def update_settings(self, patch):
        patch = copy.deepcopy(patch or {})
        tg = patch.get("telegram")
        if isinstance(tg, dict):
            tg.pop("has_token", None)
            if str(tg.get("token", "")).startswith("●"):
                tg.pop("token")   # 가려진 값이 돌아오면 기존 토큰 유지
        kis = patch.get("kis")
        if isinstance(kis, dict):
            for f in ("appkey", "appsecret"):
                kis.pop("has_" + f, None)
                if f in kis:
                    kis[f] = str(kis[f] or "").strip()
                    if kis[f].startswith("●"):
                        kis.pop(f)        # 가려진 값 → 기존 키 유지
            if "env" in kis and kis["env"] not in ("real", "mock"):
                kis.pop("env")
            if "code" in kis:
                kis["code"] = str(kis["code"] or "").strip().upper()[:12]
        if "port" in patch and not (isinstance(patch["port"], int) and 1024 <= patch["port"] <= 65535):
            patch.pop("port")
        self.settings = _merge(self.settings, patch)
        if "alerts" in patch and "rules" in (patch.get("alerts") or {}):
            self.settings["alerts"]["rules"] = patch["alerts"]["rules"]
        for k in ("favorites", "exclude"):
            if k in patch:
                self.settings[k] = list(dict.fromkeys(patch[k]))
        if "alias" in patch:
            self.settings["alias"] = dict(patch["alias"])
        self._settings_f.save(self.settings)
        return self.public_settings()

    # 포지션
    def upsert_position(self, p):
        p = dict(p)
        if not p.get("id"):
            p["id"] = uuid.uuid4().hex[:10]
            p.setdefault("opened", int(time.time() * 1000))
        for i, old in enumerate(self.positions):
            if old["id"] == p["id"]:
                self.positions[i] = {**old, **p}
                break
        else:
            self.positions.append(p)
        self._pos_f.save(self.positions)
        return p

    def delete_position(self, pid):
        self.positions = [p for p in self.positions if p["id"] != pid]
        self._pos_f.save(self.positions)


class Recorder:
    """1분마다 호가 기준 진입·탈출 김프를 기록 (공개 캔들은 체결가라 호가 김프 이력이 없음). 14일 보관."""

    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        with self._conn() as c:
            c.execute("""CREATE TABLE IF NOT EXISTS kimp (ts INTEGER, dom TEXT, ovs TEXT, coin TEXT,
                         kin REAL, kout REAL, klast REAL, t_last REAL, u REAL, fx REAL)""")
            c.execute("CREATE INDEX IF NOT EXISTS ix_kimp ON kimp(dom, ovs, coin, ts)")
            c.execute("""CREATE TABLE IF NOT EXISTS fxlog (ts INTEGER, u_up REAL, u_bt REAL, spot REAL,
                         f1 REAL, est REAL)""")
            c.execute("CREATE INDEX IF NOT EXISTS ix_fx ON fxlog(ts)")
            cols = [r[1] for r in c.execute("PRAGMA table_info(fxlog)")]
            if "fr" not in cols:   # v1.2: 실시간(한국투자증권) 선물가
                c.execute("ALTER TABLE fxlog ADD COLUMN fr REAL")

    def _conn(self):
        return sqlite3.connect(self.path, timeout=10)

    def write(self, rows):
        if not rows:
            return
        with self.lock, self._conn() as c:
            c.executemany("INSERT INTO kimp VALUES (?,?,?,?,?,?,?,?,?,?)", rows)

    def write_fx(self, row):
        with self.lock, self._conn() as c:
            c.execute("INSERT INTO fxlog (ts, u_up, u_bt, spot, f1, est, fr) VALUES (?,?,?,?,?,?,?)", row)

    def fx_series(self, hours=24):
        since = int((time.time() - hours * 3600) * 1000)
        with self._conn() as c:
            return c.execute("SELECT ts, u_up, u_bt, spot, f1, est, fr FROM fxlog WHERE ts>=? ORDER BY ts",
                             (since,)).fetchall()

    def prune(self, days=14):
        cut = int((time.time() - days * 86400) * 1000)
        with self.lock, self._conn() as c:
            c.execute("DELETE FROM kimp WHERE ts < ?", (cut,))
            c.execute("DELETE FROM fxlog WHERE ts < ?", (cut,))

    def series(self, dom, ovs, coin, hours=24):
        since = int((time.time() - hours * 3600) * 1000)
        with self._conn() as c:
            cur = c.execute("SELECT ts, kin, kout, klast, t_last, u, fx FROM kimp WHERE dom=? AND ovs=? AND coin=? "
                            "AND ts>=? ORDER BY ts", (dom, ovs, coin, since))
            return cur.fetchall()

    def quantiles(self, dom, ovs, coin, days=7):
        since = int((time.time() - days * 86400) * 1000)
        with self._conn() as c:
            vals = [r[0] for r in c.execute("SELECT kin FROM kimp WHERE dom=? AND ovs=? AND coin=? AND ts>=? "
                                             "AND kin IS NOT NULL ORDER BY kin", (dom, ovs, coin, since))]
        if len(vals) < 60:
            return None
        q = lambda p: vals[min(len(vals) - 1, int(p * (len(vals) - 1)))]  # noqa: E731
        return {"n": len(vals), "p10": q(0.1), "p50": q(0.5), "p90": q(0.9)}
