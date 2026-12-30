import { GOLD_CONFIG, getISTDayKey, isWeekendIST } from './config.mjs';
import { buildAllIndicators } from './indicators.mjs';
import { GOLD_STRATEGIES, precomputeDWM } from './strategies.mjs';

export function runBacktest(barsTF, bars1m, strategyName, { ctcUsd = 3.0, targetR = 1.0 } = {}) {
  const fn = GOLD_STRATEGIES[strategyName];
  if (!fn) throw new Error(`Unknown strategy: ${strategyName}`);
  const ind = buildAllIndicators(barsTF);
  const dwm = precomputeDWM(barsTF);
  const cost = GOLD_CONFIG.spreadUsd + GOLD_CONFIG.slippageUsd;
  const trades = [];
  const slByDay = new Map();
  let busyUntil = 0;
  let mPtr = 0; // Fast pointer instead of scanning from 0 every time

  for (let k = 125; k < barsTF.length - 1; k++) {
    const bar = barsTF[k];
    if (bar.closeTs < busyUntil) continue;
    if (GOLD_CONFIG.skipWeekendsIST && isWeekendIST(bar.closeTs)) continue;
    const dayKey = getISTDayKey(bar.closeTs);
    if ((slByDay.get(dayKey) || 0) >= GOLD_CONFIG.maxDailySL) continue;

    const sig = fn(barsTF, k, ind, dwm);
    if (!sig) continue;

    const entry = barsTF[k + 1].o; // Next candle open (no future leak)
    const atrVal = Math.max(ind.atr[k], 0.5);
    const structDist = Math.abs(entry - sig.slRef);
    const risk = Math.max(structDist + atrVal * 0.5, 2.0);
    const dir = sig.side === 'BUY' ? 1 : -1;
    let sl = entry - dir * risk;
    const targetDist = Math.max(risk * targetR, GOLD_CONFIG.minTargetUsd);
    const target = entry + dir * targetDist;
    const ctcLevel = ctcUsd ? entry + dir * ctcUsd : null;

    let hit3 = false, hit4 = false, ctcActive = false;
    let outcome = 'EXPIRED', exitPrice = entry, exitTs = bar.closeTs + GOLD_CONFIG.maxHoldMinutes * 60000;

    // Move pointer forward to bar.closeTs
    while (mPtr < bars1m.length && bars1m[mPtr].openTs < bar.closeTs) {
      mPtr++;
    }

    const deadline = bar.closeTs + GOLD_CONFIG.maxHoldMinutes * 60000;
    for (let j = mPtr; j < bars1m.length; j++) {
      const m = bars1m[j];
      if (m.openTs >= deadline) { exitPrice = m.c; exitTs = m.closeTs; break; }
      const slHit = dir === 1 ? m.l <= sl : m.h >= sl;
      if (slHit) { outcome = ctcActive ? 'CTC' : 'SL'; exitPrice = sl; exitTs = m.closeTs; break; }
      if (dir === 1 ? m.h >= entry + 3 : m.l <= entry - 3) hit3 = true;
      if (dir === 1 ? m.h >= entry + 4 : m.l <= entry - 4) hit4 = true;
      if (!ctcActive && ctcLevel !== null && (dir === 1 ? m.h >= ctcLevel : m.l <= ctcLevel)) {
        ctcActive = true;
        sl = entry;
      }
      if (dir === 1 ? m.h >= target : m.l <= target) { outcome = 'TARGET'; exitPrice = target; exitTs = m.closeTs; break; }
    }

    busyUntil = exitTs;
    if (outcome === 'SL') slByDay.set(dayKey, (slByDay.get(dayKey) || 0) + 1);
    const grossUsd = dir * (exitPrice - entry);
    const netUsd = grossUsd - cost;
    const netR = netUsd / risk;
    trades.push({ ts: bar.closeTs, side: sig.side, entry, exit: exitPrice, risk, outcome, hit3, hit4, netUsd, netR });
  }

  return summarize(trades);
}

function summarize(trades) {
  const n = trades.length;
  if (!n) return { trades: 0, winPct: 0, slPct: 0, ctcPct: 0, hit3Pct: 0, hit4Pct: 0, avgNetR: 0, pf: 0, maxStreak: 0, maxDD: 0 };
  const wins = trades.filter(t => t.outcome === 'TARGET').length;
  const sls = trades.filter(t => t.outcome === 'SL').length;
  const ctcs = trades.filter(t => t.outcome === 'CTC').length;
  const hit3 = trades.filter(t => t.hit3).length;
  const hit4 = trades.filter(t => t.hit4).length;
  const grossWin = trades.filter(t => t.netUsd > 0).reduce((s, t) => s + t.netUsd, 0);
  const grossLoss = Math.abs(trades.filter(t => t.netUsd < 0).reduce((s, t) => s + t.netUsd, 0));
  let streak = 0, maxStreak = 0, eq = 0, peak = 0, maxDD = 0;
  for (const t of trades) {
    if (t.outcome === 'SL') { streak++; maxStreak = Math.max(maxStreak, streak); } else streak = 0;
    eq += t.netR; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, peak - eq);
  }
  return {
    trades: n,
    winPct: +(wins / n * 100).toFixed(2),
    slPct: +(sls / n * 100).toFixed(2),
    ctcPct: +(ctcs / n * 100).toFixed(2),
    hit3Pct: +(hit3 / n * 100).toFixed(2),
    hit4Pct: +(hit4 / n * 100).toFixed(2),
    avgNetR: +(trades.reduce((s, t) => s + t.netR, 0) / n).toFixed(3),
    pf: grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : 0,
    maxStreak,
    maxDD: +maxDD.toFixed(2),
  };
}
