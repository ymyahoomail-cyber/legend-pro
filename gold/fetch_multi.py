# Fetch Dukascopy 1m BID+ASK data (low-concurrency, retry-safe, supports single instrument arg).
import os
import sys
import lzma
import struct
import gzip
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

OUT_DIR = sys.argv[1] if len(sys.argv) > 1 else "multi-data"
ONLY_SYM = sys.argv[2] if len(sys.argv) > 2 else ""
os.makedirs(OUT_DIR, exist_ok=True)

INSTRUMENTS = [
    ("XAGUSD", "XAGUSD", 1000.0, False),
    ("WTI", "LIGHTCMDUSD", 1000.0, False),
    ("EURUSD", "EURUSD", 100000.0, False),
    ("GBPUSD", "GBPUSD", 100000.0, False),
    ("USDJPY", "USDJPY", 1000.0, False),
    ("AUDUSD", "AUDUSD", 100000.0, False),
    ("USDCAD", "USDCAD", 100000.0, False),
    ("USDCHF", "USDCHF", 100000.0, False),
    ("BTCUSD", "BTCUSD", 10.0, True),
    ("ETHUSD", "ETHUSD", 10.0, True),
]

START_YEAR = int(os.environ.get("START_YEAR", "2023"))
END_YEAR = int(os.environ.get("END_YEAR", "2026"))
WORKERS = int(os.environ.get("FETCH_WORKERS", "6"))

def fetch_and_decode(args):
    duka_sym, dt, div = args
    url = (
        f"https://datafeed.dukascopy.com/datafeed/{duka_sym}/"
        f"{dt.year}/{dt.month - 1:02d}/{dt.day:02d}/{dt.hour:02d}h_ticks.bi5"
    )
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    raw = b""
    for attempt in range(2):
        try:
            with urllib.request.urlopen(req, timeout=8) as resp:
                raw = resp.read()
            break
        except Exception:
            if attempt == 0:
                time.sleep(0.3)
            else:
                return []
    if not raw:
        return []
    try:
        data = lzma.decompress(raw)
    except Exception:
        return []

    hour_ts_ms = int(dt.timestamp() * 1000)
    bars = {}
    n = len(data) // 20
    for i in range(n):
        t_off, ask_i, bid_i, _, _ = struct.unpack(">3I2f", data[i * 20:(i + 1) * 20])
        m_ts = ((hour_ts_ms + t_off) // 60000) * 60000
        bid = bid_i / div
        ask = ask_i / div
        mid = (bid + ask) * 0.5
        if m_ts not in bars:
            bars[m_ts] = [mid, mid, mid, mid, bid, ask]
        else:
            b = bars[m_ts]
            if mid > b[1]: b[1] = mid
            if mid < b[2]: b[2] = mid
            b[3] = mid
            b[4] = bid
            b[5] = ask
    return [(k, bars[k]) for k in sorted(bars.keys())]

def fetch_instrument(name, duka_sym, div, is_crypto):
    out_path = os.path.join(OUT_DIR, f"{name}_M1.csv.gz")
    if os.path.exists(out_path):
        print(f"[CACHE] {name} already exists: {out_path}", flush=True)
        return
    print(f"[FETCH] {name} ({duka_sym}) div={div} crypto={is_crypto} {START_YEAR}-{END_YEAR} workers={WORKERS}", flush=True)

    tasks = []
    cur = datetime(START_YEAR, 1, 1, 0, 0, tzinfo=timezone.utc)
    end = datetime(END_YEAR, 12, 29, 23, 0, tzinfo=timezone.utc)
    while cur <= end:
        if is_crypto or cur.weekday() != 5:
            tasks.append((duka_sym, cur, div))
        cur += timedelta(hours=1)

    all_bars = {}
    total = len(tasks)
    done = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for res in ex.map(fetch_and_decode, tasks, chunksize=16):
            for m_ts, b in res:
                all_bars[m_ts] = b
            done += 1
            if done % 5000 == 0:
                print(f"   ... {name}: {done}/{total} hours scanned ({len(all_bars)} bars)", flush=True)

    sorted_ts = sorted(all_bars.keys())
    samples = []
    with gzip.open(out_path, "wt", encoding="utf-8") as gz:
        gz.write("ts,o,h,l,c,bid,ask\n")
        for m_ts in sorted_ts:
            o, h, l, c, bid, ask = all_bars[m_ts]
            gz.write(f"{m_ts},{o:.6f},{h:.6f},{l:.6f},{c:.6f},{bid:.6f},{ask:.6f}\n")
            if len(samples) < 3 and (len(samples) == 0 or m_ts - samples[-1][0] > 30 * 86400000):
                dt_str = datetime.fromtimestamp(m_ts / 1000, tz=timezone.utc).strftime("%Y-%m-%d")
                samples.append((m_ts, dt_str, o, bid, ask))

    print(f"[DONE] {name}: {len(sorted_ts)} 1m bars", flush=True)
    for s in samples:
        print(f"   SAMPLE {name} {s[1]}: mid={s[2]:.5f} bid={s[3]:.5f} ask={s[4]:.5f} spread={s[4]-s[3]:.5f}", flush=True)

if __name__ == "__main__":
    for inst in INSTRUMENTS:
        if not ONLY_SYM or inst[0] == ONLY_SYM:
            fetch_instrument(*inst)
