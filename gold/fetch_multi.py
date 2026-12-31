# Fast multi-asset 1h candle fetcher (Binance for Crypto, Yahoo Finance for FX/Metals/WTI).
# Stdlib only. Output stays {SYM}_M1.csv.gz with exact header ts,o,h,l,c,bid,ask for step-g.mjs.
# NOTE: 1h bars; bid/ask uses ASSUMED fixed spreads since public candle APIs give mid/last OHLC.
import os
import sys
import json
import gzip
import time
import urllib.request
import urllib.parse
from datetime import datetime, timezone

OUT = sys.argv[1] if len(sys.argv) > 1 else "multi-data"
ONLY = sys.argv[2] if len(sys.argv) > 2 else ""

# (source, ticker, assumed_full_spread, sane_median_range)
INST = {
    "XAGUSD": ("yahoo", "SI=F", 0.03, (5, 300)),
    "WTI":    ("yahoo", "CL=F", 0.04, (15, 250)),
    "EURUSD": ("yahoo", "EURUSD=X", 0.00015, (0.8, 1.7)),
    "GBPUSD": ("yahoo", "GBPUSD=X", 0.00020, (0.9, 2.2)),
    "USDJPY": ("yahoo", "USDJPY=X", 0.015, (70, 200)),
    "AUDUSD": ("yahoo", "AUDUSD=X", 0.00018, (0.45, 1.2)),
    "USDCAD": ("yahoo", "USDCAD=X", 0.00020, (0.9, 1.7)),
    "USDCHF": ("yahoo", "USDCHF=X", 0.00020, (0.6, 1.3)),
    "BTCUSD": ("binance", "BTCUSDT", 1.0, (200, 250000)),
    "ETHUSD": ("binance", "ETHUSDT", 0.1, (20, 15000)),
}

HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"}

def http_get_json(url, retries=4):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=20) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as e:
            print(f"   [WARN] retry {attempt+1}/{retries} {type(e).__name__}: {e}", flush=True)
            time.sleep(2 * (attempt + 1))
    return None

def fetch_binance(symbol, spread):
    start_ms = int(datetime(2019, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
    end_ms = int(time.time() * 1000)
    cur = start_ms
    bars = {}
    half = spread * 0.5

    while cur < end_ms:
        url = (
            f"https://api.binance.com/api/v3/klines"
            f"?symbol={symbol}&interval=1h&startTime={cur}&limit=1000"
        )
        data = http_get_json(url)
        if not data:
            break
        for k in data:
            ts = int(k[0])
            o, h, l, c = float(k[1]), float(k[2]), float(k[3]), float(k[4])
            bars[ts] = (o, h, l, c, c - half, c + half)
        last_ts = int(data[-1][0])
        if last_ts <= cur or len(data) < 1000:
            break
        cur = last_ts + 3600000
        time.sleep(0.15)
    return bars

def fetch_yahoo(ticker, spread):
    encoded = urllib.parse.quote(ticker, safe="")
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}?range=730d&interval=1h"
    data = http_get_json(url)
    if not data or "chart" not in data or not data["chart"].get("result"):
        return {}
    res = data["chart"]["result"][0]
    timestamps = res.get("timestamp") or []
    quote = (res.get("indicators", {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    half = spread * 0.5
    bars = {}

    for i, t in enumerate(timestamps):
        o, h, l, c = opens[i], highs[i], lows[i], closes[i]
        if None in (t, o, h, l, c):
            continue
        ts = int(t) * 1000
        c_f = float(c)
        bars[ts] = (float(o), float(h), float(l), c_f, c_f - half, c_f + half)
    return bars

def run(name):
    src, ticker, spread, (lo, hi) = INST[name]
    print(f"[FETCH] {name} via {src} ({ticker}) assumed_spread={spread}", flush=True)
    bars = fetch_binance(ticker, spread) if src == "binance" else fetch_yahoo(ticker, spread)
    if len(bars) < 1000:
        sys.exit(f"[FAIL] {name}: only {len(bars)} 1h bars fetched from {src} ({ticker})")

    sorted_ts = sorted(bars.keys())
    closes = [bars[t][3] for t in sorted_ts]
    med = sorted(closes)[len(closes) // 2]
    if not (lo <= med <= hi):
        sys.exit(f"[FAIL] {name}: median price {med} outside expected ({lo}, {hi})")

    os.makedirs(OUT, exist_ok=True)
    out_path = os.path.join(OUT, f"{name}_M1.csv.gz")
    with gzip.open(out_path, "wt", encoding="utf-8") as f:
        f.write("ts,o,h,l,c,bid,ask\n")
        for ts in sorted_ts:
            o, h, l, c, bid, ask = bars[ts]
            f.write(f"{ts},{o:.6f},{h:.6f},{l:.6f},{c:.6f},{bid:.6f},{ask:.6f}\n")

    first = datetime.fromtimestamp(sorted_ts[0] / 1000, timezone.utc).date()
    last = datetime.fromtimestamp(sorted_ts[-1] / 1000, timezone.utc).date()
    print(f"[DONE] {name}: {len(sorted_ts)} 1h bars {first} -> {last} median={med:.5f} src={src} (spread ASSUMED)", flush=True)

if __name__ == "__main__":
    for n in INST:
        if not ONLY or n == ONLY:
            run(n)
