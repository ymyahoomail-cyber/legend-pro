#!/usr/bin/env python3
import datetime as dt, gzip, lzma, os, struct, sys, time
import urllib.request, urllib.error
BASE="https://datafeed.dukascopy.com/datafeed/XAUUSD"
REC=struct.Struct(">5If")  # sec,open,close,low,high,vol

def get(url):
    for n in range(5):
        try:
            q=urllib.request.Request(url,headers={"User-Agent":"Mozilla/5.0"})
            with urllib.request.urlopen(q,timeout=30) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code==404: return b""
        except Exception: pass
        time.sleep(2*(n+1))
    return None

def decode(raw,day):
    if not raw: return {}
    base=int(dt.datetime(day.year,day.month,day.day,tzinfo=dt.timezone.utc).timestamp())
    out={}
    for s,o,c,l,h,v in REC.iter_unpack(lzma.decompress(raw)):
        if v>0: out[base+s]=(o/1000,h/1000,l/1000,c/1000,v)
    return out

def main(year):
    os.makedirs("gold-data",exist_ok=True)
    day=max(dt.date(year,1,1),dt.date(2003,5,1))
    end=min(dt.date(year,12,31),dt.datetime.now(dt.timezone.utc).date()-dt.timedelta(days=1))
    miss,rows=[],0
    with gzip.open(f"gold-data/xau_{year}.csv.gz","wt") as f:
        f.write("ts,o,h,l,c,v,spread\n")
        while day<=end:
            if day.weekday()!=5:
                u=f"{BASE}/{year}/{day.month-1:02d}/{day.day:02d}/"  # month 0 se
                b=get(u+"BID_candles_min_1.bi5"); a=get(u+"ASK_candles_min_1.bi5")
                if b is None or a is None: miss.append(str(day))
                else:
                    bid,ask=decode(b,day),decode(a,day)
                    for t in sorted(bid):
                        o,h,l,c,v=bid[t]
                        sp=f"{ask[t][3]-c:.3f}" if t in ask else ""
                        f.write(f"{t*1000},{o},{h},{l},{c},{v:.4f},{sp}\n"); rows+=1
                time.sleep(0.2)
            day+=dt.timedelta(days=1)
    print(f"{year}: rows={rows} missing={len(miss)} {miss[:20]}")
    if rows==0: sys.exit("NO DATA")

main(int(sys.argv[1]))
