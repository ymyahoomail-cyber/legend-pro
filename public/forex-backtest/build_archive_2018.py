import json, math, os, time
from datetime import datetime, timezone
import urllib.request

BASE = "https://api.binance.com/api/v3/klines"
OUT_DIR = "public/forex-backtest"
os.makedirs(OUT_DIR, exist_ok=True)

SYMBOLS = ["PAXGUSDT", "BTCUSDT", "ETHUSDT"]
START_MS = int(datetime(2018, 1, 1, tzinfo=timezone.utc).timestamp() * 1000)
TFS = ["1m", "3m", "5m", "15m", "30m", "45m", "1h", "2h", "4h", "1d", "1w", "1M"]

def fetch_klines(symbol, interval, start_ms=START_MS, limit=1000):
    bars = []
    cur = start_ms
    while True:
        url = f"{BASE}?symbol={symbol}&interval={interval}&startTime={cur}&limit={limit}"
        try:
            with urllib.request.urlopen(url, timeout=20) as r:
                rows = json.loads(r.read().decode())
        except Exception as e:
            print(f"Error {symbol} {interval}: {e}")
            break
        if not rows:
            break
        for row in rows:
            bars.append({
                "ts": int(row[0]),
                "o": float(row[1]),
                "h": float(row[2]),
                "l": float(row[3]),
                "c": float(row[4]),
            })
        if len(rows) < limit:
            break
        cur = int(rows[-1][0]) + 1
        time.sleep(0.08)
    return bars

def agg_45m(bars_15m):
    ms_45 = 45 * 60 * 1000
    buckets = {}
    for b in bars_15m:
        k = (b["ts"] // ms_45) * ms_45
        if k not in buckets:
            buckets[k] = dict(b, ts=k)
        else:
            agg = buckets[k]
            agg["h"] = max(agg["h"], b["h"])
            agg["l"] = min(agg["l"], b["l"])
            agg["c"] = b["c"]
    return [buckets[k] for k in sorted(buckets.keys())]

def supertrend_dir(candles, period=6, mult=1.5):
    n = len(candles)
    if n < period + 2:
        return [1] * n
    tr = [candles[0]["h"] - candles[0]["l"]]
    for i in range(1, n):
        tr.append(max(
            candles[i]["h"] - candles[i]["l"],
            abs(candles[i]["h"] - candles[i - 1]["c"]),
            abs(candles[i]["l"] - candles[i - 1]["c"]),
        ))
    atr = [0.0] * n
    s = 0.0
    for i in range(n):
        if i < period:
            s += tr[i]
            atr[i] = s / (i + 1)
        else:
            atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period
    upper, lower, direction = [0.0] * n, [0.0] * n, [1] * n
    for i in range(n):
        hl2 = (candles[i]["h"] + candles[i]["l"]) / 2
        bu, bl = hl2 + mult * atr[i], hl2 - mult * atr[i]
        if i == 0:
            upper[i], lower[i] = bu, bl
            continue
        upper[i] = bu if (bu < upper[i - 1] or candles[i - 1]["c"] > upper[i - 1]) else upper[i - 1]
        lower[i] = bl if (bl > lower[i - 1] or candles[i - 1]["c"] < lower[i - 1]) else lower[i - 1]
        if direction[i - 1] == -1 and candles[i]["c"] > upper[i - 1]:
            direction[i] = 1
        elif direction[i - 1] == 1 and candles[i]["c"] < lower[i - 1]:
            direction[i] = -1
        else:
            direction[i] = direction[i - 1]
    return direction

def analyze(candles, rr=1.0, max_break=10):
    direction = supertrend_dir(candles)
    groups = {}
    for i in range(3, len(candles) - 1):
        up = direction[i - 1] == -1 and direction[i] == 1
        dn = direction[i - 1] == 1 and direction[i] == -1
        if not up and not dn:
            continue
        sig = candles[i]
        entry = sig["h"] if up else sig["l"]
        sl = sig["l"] if up else sig["h"]
        risk = max(sig["h"] - sig["l"], entry * 0.0005)
        target = entry + risk * rr if up else entry - risk * rr
        b_idx = -1
        for k in range(i + 1, min(len(candles), i + max_break)):
            if direction[k] != direction[i]:
                break
            if (up and candles[k]["h"] > sig["h"]) or (dn and candles[k]["l"] < sig["l"]):
                b_idx = k
                break
        if b_idx == -1:
            continue
        bnum = (b_idx - i) + 1
        res, max_fav = "OPEN", 0.0
        for j in range(b_idx, len(candles)):
            b = candles[j]
            fav = max(0.0, b["h"] - entry) if up else max(0.0, entry - b["l"])
            if fav > max_fav:
                max_fav = fav
            if up:
                if b["h"] >= target: res = "WIN"; break
                if b["l"] <= sl: res = "LOSS"; break
            else:
                if b["l"] <= target: res = "WIN"; break
                if b["h"] >= sl: res = "LOSS"; break
        if res == "OPEN":
            continue
        g = groups.setdefault(bnum, {"total": 0, "win": 0, "loss": 0, "move": 0.0, "sl": 0.0})
        g["total"] += 1
        g["win" if res == "WIN" else "loss"] += 1
        g["move"] += max_fav
        g["sl"] += risk
    out = []
    for bnum, g in groups.items():
        t = g["total"]
        out.append({
            "breakCandle": bnum,
            "total": t,
            "win": g["win"],
            "loss": g["loss"],
            "winRate": round((g["win"] / t) * 100, 2) if t else 0.0,
            "avgMove": round(g["move"] / t, 2) if t else 0.0,
            "avgSL": round(g["sl"] / t, 2) if t else 0.0,
        })
    out.sort(key=lambda x: (-x["winRate"], -x["avgMove"], -x["total"]))
    return out

def main():
    summary = {"updated": datetime.now(timezone.utc).isoformat(), "symbols": {}}
    for sym in SYMBOLS:
        print(f"Processing {sym}...")
        tfs_data = {}
        bars_15m = None
        for tf in TFS:
            if tf == "45m":
                if bars_15m is None:
                    bars_15m = fetch_klines(sym, "15m")
                candles = agg_45m(bars_15m)
            else:
                candles = fetch_klines(sym, tf)
                if tf == "15m":
                    bars_15m = candles
            if not candles:
                continue
            start_dt = datetime.fromtimestamp(candles[0]["ts"] / 1000, tz=timezone.utc).strftime("%Y-%m")
            end_dt = datetime.fromtimestamp(candles[-1]["ts"] / 1000, tz=timezone.utc).strftime("%Y-%m")
            tfs_data[tf] = {
                "range": f"{start_dt} to {end_dt}",
                "totalCandles": len(candles),
                "breakdown": analyze(candles),
            }
            print(f"  {sym} {tf}: {len(candles)} candles ({start_dt}..{end_dt})")
        summary["symbols"][sym] = {"timeframes": tfs_data}
    out_path = os.path.join(OUT_DIR, "btc_eth_other_tf_summary.json")
    with open(out_path, "w") as f:
        json.dump(summary, f)
    print("Saved:", out_path)

if __name__ == "__main__":
    main()
