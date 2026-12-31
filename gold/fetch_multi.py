# Dukascopy BID+ASK HOURLY candles (monthly files). Stdlib only.
# Output name stays {SYM}_M1.csv.gz for step-g.mjs, but rows are 1-HOUR bars.
import os, sys, lzma, struct, gzip, time, threading, http.client
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

OUT = sys.argv[1] if len(sys.argv) > 1 else "multi-data"
ONLY = sys.argv[2] if len(sys.argv) > 2 else ""
START = int(os.environ.get("START_YEAR", "2010"))
WORKERS = int(os.environ.get("FETCH_WORKERS", "1"))
HOST = "datafeed.dukascopy.com"

# name: (dukascopy symbol, price scale, sane median range)
INST = {
    "XAGUSD": ("XAGUSD", 1000, (5, 300)),
    "WTI":    ("LIGHTCMDUSD", 1000, (15, 250)),
    "EURUSD": ("EURUSD", 100000, (0.8, 1.7)),
    "GBPUSD": ("GBPUSD", 100000, (0.9, 2.2)),
    "USDJPY": ("USDJPY", 1000, (70, 200)),
    "AUDUSD": ("AUDUSD", 100000, (0.45, 1.2)),
    "USDCAD": ("USDCAD", 100000, (0.9, 1.7)),
    "USDCHF": ("USDCHF", 100000, (0.6, 1.3)),
    "BTCUSD": ("BTCUSD", 10, (200, 250000)),
    "ETHUSD": ("ETHUSD", 10, (20, 15000)),
}
REC = struct.Struct(">5If")  # sec from month start, open, close, low, high, volume
local = threading.local()

def get(path):
    """bytes = ok, b'' = no file (404), None = failed after retries"""
    for n in range(6):
        conn = None
        try:
            time.sleep(0.35)
            conn = http.client.HTTPSConnection(HOST, timeout=30)
            conn.request(
                "GET",
                path,
                headers={"User-Agent": "Mozilla/5.0", "Connection": "close"},
            )
            r = conn.getresponse()
            body = r.read()
            if r.status == 200:
                return body
            if r.status == 404:
                return b""
            print(f"   HTTP {r.status} {path}", flush=True)
        except Exception as e:
            print(f"   {type(e).__name__} {path}", flush=True)
        finally:
            if conn:
                try:
                    conn.close()
                except Exception:
                    pass
        wait = min(3 * (n + 1), 15)
        time.sleep(wait)
    return None

def decode(raw, base, scale):
    out = {}
    if raw:
        for s, o, c, l, h, v in REC.iter_unpack(lzma.decompress(raw)):
            if v > 0:
                out[base + s] = (o / scale, h / scale, l / scale, c / scale)
    return out

def month(sym, scale, y, m):
    base = int(datetime(y, m, 1, tzinfo=timezone.utc).timestamp())
    res = []
    for side in ("BID", "ASK"):
        raw = get(f"/datafeed/{sym}/{y}/{m - 1:02d}/{side}_candles_hour_1.bi5")
        if raw is None:
            return (y, m, None)
        res.append(decode(raw, base, scale))
    bid, ask = res
    rows = []
    for t in sorted(bid.keys() & ask.keys()):
        b, a = bid[t], ask[t]
        o, h, l, c = ((x + z) / 2 for x, z in zip(b, a))
        rows.append(f"{t * 1000},{o:.6f},{h:.6f},{l:.6f},{c:.6f},{b[3]:.6f},{a[3]:.6f}\n")
    return (y, m, rows)

def run(name):
    sym, scale, (lo, hi) = INST[name]
    now = datetime.now(timezone.utc)
    months = [(y, m) for y in range(START, now.year + 1) for m in range(1, 13)
              if (y, m) < (now.year, now.month)]
    with ThreadPoolExecutor(WORKERS) as ex:
        res = list(ex.map(lambda ym: month(sym, scale, *ym), months))
    failed = [f"{y}-{m:02d}" for y, m, r in res if r is None]
    rows = [x for _, _, r in res if r for x in r]
    empty = [f"{y}-{m:02d}" for y, m, r in res if r == []]
    if failed:
        print(f"   [WARN] {name}: skipped {len(failed)} failed months: {failed[:12]}", flush=True)
    if len(rows) < 5000:
        sys.exit(f"[FAIL] {name}: only {len(rows)} hourly bars, failed {len(failed)}, empty {len(empty)}")
    med = sorted(float(x.split(",")[4]) for x in rows)[len(rows) // 2]
    if not lo <= med <= hi:
        sys.exit(f"[FAIL] {name}: median price {med}, check price scale")
    os.makedirs(OUT, exist_ok=True)
    with gzip.open(os.path.join(OUT, f"{name}_M1.csv.gz"), "wt") as f:
        f.write("ts,o,h,l,c,bid,ask\n")
        f.writelines(rows)
    first = datetime.fromtimestamp(int(rows[0].split(",")[0]) / 1000, timezone.utc).date()
    last = datetime.fromtimestamp(int(rows[-1].split(",")[0]) / 1000, timezone.utc).date()
    print(f"[DONE] {name}: {len(rows)} 1h bars {first} -> {last} median {med} "
          f"failed {len(failed)} empty {len(empty)}", flush=True)

if __name__ == "__main__":
    for n in INST:
        if not ONLY or n == ONLY:
            run(n)
