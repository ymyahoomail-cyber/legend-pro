# Fetch Dukascopy 1m BID+ASK data for Engine 2 Multi-Asset research.
# Zero-delete, new file only. Uses standard library + aiohttp/lzma (no heavy deps).
import os
import sys
import lzma
import struct
import gzip
import time
import urllib.request
from datetime import datetime, timedelta, timezone

OUT_DIR = sys.argv[1] if len(sys.argv) > 1 else "multi-data"
os.makedirs(OUT_DIR, exist_ok=True)

# Dukascopy symbol map + price divisor (point scale)
# Checked against standard Dukascopy bi5 specs; script prints 3 sample dates to verify scale.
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

START_YEAR = int(os.environ.get("START_YEAR", "2018"))
END_YEAR = int(os.environ.get("END_YEAR", "2026"))

def fetch_bi5(duka_sym, dt, side="BID"):
    # Dukascopy month is 0-indexed
    url = (
        f"https://datafeed.dukascopy.com/datafeed/{duka_sym}/"
        f"{dt.year}/{dt.month - 1:02d}/{dt.day:02d}/{dt.hour:02d}h_ticks.bi5"
    )
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read()
            if not raw:
                return []
            return raw
    except Exception:
        return []

def decode_hour_to_1m(raw, hour_ts_ms, div):
    if not raw:
        return {}
    try:
        data = lzma.decompress(raw)
    except Exception:
        return {}
    bars = {}
    # Each tick: >3I2f (time_offset_ms, ask_int, bid_int, ask_vol, bid_vol) = 20 bytes
    n = len(data) // 20
    for i in range(n):
        t_off, ask_i, bid_i, _, _ = struct.unpack(">3I2f", data[i * 20:(i + 1) * 20])
        ts_ms = hour_ts_ms + t_off
        m_ts = (ts_ms // 60000) * 60000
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
    return bars

def fetch_instrument(name, duka_sym, div, is_crypto):
    out_path = os.path.join(OUT_DIR, f"{name}_M1.csv.gz")
    if os.path.exists(out_path):
        print(f"[CACHE] {name} already exists: {out_path}")
        return
    print(f"[FETCH] {name} ({duka_sym}) div={div} crypto={is_crypto} {START_YEAR}-{END_YEAR}")
    samples = []
    rows_written = 0
    with gzip.open(out_path, "wt", encoding="utf-8") as gz:
        gz.write("ts,o,h,l,c,bid,ask\n")
        cur = datetime(START_YEAR, 1, 1, 0, 0, tzinfo=timezone.utc)
        end = datetime(END_YEAR, 12, 29, 23, 0, tzinfo=timezone.utc)
        while cur <= end:
            if not is_crypto and cur.weekday() == 5:
                cur += timedelta(hours=1)
                continue
            raw = fetch_bi5(duka_sym, cur)
            if raw:
                hour_ts_ms = int(cur.timestamp() * 1000)
                bars = decode_hour_to_1m(raw, hour_ts_ms, div)
                for m_ts in sorted(bars.keys()):
                    o, h, l, c, bid, ask = bars[m_ts]
                    gz.write(f"{m_ts},{o:.6f},{h:.6f},{l:.6f},{c:.6f},{bid:.6f},{ask:.6f}\n")
                    rows_written += 1
                    if len(samples) < 3 and (len(samples) == 0 or m_ts - samples[-1][0] > 30 * 86400000):
                        samples.append((m_ts, cur.strftime("%Y-%m-%d"), o, bid, ask))
            cur += timedelta(hours=1)
    print(f"[DONE] {name}: {rows_written} 1m bars")
    for s in samples:
        print(f"   SAMPLE {name} {s[1]}: mid={s[2]:.5f} bid={s[3]:.5f} ask={s[4]:.5f} spread={s[4]-s[3]:.5f}")

if __name__ == "__main__":
    for inst in INSTRUMENTS:
        fetch_instrument(*inst)
