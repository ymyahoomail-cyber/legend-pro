import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { runBacktest } from './backtest.mjs';
import { buildAllIndicators } from './indicators.mjs';
import { GOLD_STRATEGIES, precomputeDWM } from './strategies.mjs';

function parseArgs() {
  const args = process.argv.slice(2);
  let dataDir = 'gold-data';
  let outDir = 'gold-report';
  let only = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--data' && args[i + 1]) dataDir = args[++i];
    if (args[i] === '--out' && args[i + 1]) outDir = args[++i];
    if (args[i] === '--strategies' && args[i + 1]) {
      only = args[++i].split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return { dataDir, outDir, only };
}

function findIndex(headers, keywords) {
  return headers.findIndex((h) => keywords.some((k) => h === k || h.includes(k)));
}

function loadBarsTyped(dataDir) {
  const files = fs
    .readdirSync(dataDir)
    .filter((f) => f.endsWith('.csv.gz'))
    .sort();

  let totalRows = 0;
  for (const file of files) {
    const buf = zlib.gunzipSync(fs.readFileSync(path.join(dataDir, file)));
    let lines = 0;
    for (let i = 0; i < buf.length; i++) if (buf[i] === 10) lines++;
    if (lines > 1) totalRows += lines;
  }

  const ts = new Float64Array(totalRows);
  const o = new Float32Array(totalRows);
  const h = new Float32Array(totalRows);
  const l = new Float32Array(totalRows);
  const c = new Float32Array(totalRows);
  let ptr = 0;

  for (let fi = 0; fi < files.length; fi++) {
    const file = files[fi];
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(dataDir, file))).toString('utf8');
    const lines = raw.split(/\r?\n/);
    if (lines.length < 2) continue;

    if (fi === 0) {
      console.log(`Sample file: ${file}`);
      console.log(`Header: ${lines[0]}`);
      console.log(`Row 1:  ${lines[1]}`);
    }

    const headers = lines[0].toLowerCase().replace(/^\uFEFF/, '').split(',').map((s) => s.trim());
    let idxTs = findIndex(headers, ['timestamp', 'datetime', 'time', 'date', 'ts', 'opents', 'ist']);
    let idxO = findIndex(headers, ['open']);
    let idxH = findIndex(headers, ['high']);
    let idxL = findIndex(headers, ['low']);
    let idxC = findIndex(headers, ['close']);

    if (idxO < 0) idxO = headers.indexOf('o');
    if (idxH < 0) idxH = headers.indexOf('h');
    if (idxL < 0) idxL = headers.indexOf('l');
    if (idxC < 0) idxC = headers.indexOf('c');

    if ((idxTs < 0 || idxO < 0 || idxH < 0 || idxL < 0 || idxC < 0) && headers.length >= 5) {
      idxTs = 0; idxO = 1; idxH = 2; idxL = 3; idxC = 4;
    }
    if (idxTs < 0 || idxO < 0 || idxH < 0 || idxL < 0 || idxC < 0) continue;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      const cols = line.split(',');
      const rawTs = cols[idxTs]?.trim();
      if (!rawTs) continue;
      let openTs = Number(rawTs);
      if (Number.isNaN(openTs)) {
        const iso = rawTs.includes('T') ? rawTs : rawTs.replace(' ', 'T');
        openTs = Date.parse(iso.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(iso) ? iso : iso + '+05:30');
      }
      if (Number.isNaN(openTs)) continue;
      const vo = parseFloat(cols[idxO]);
      const vh = parseFloat(cols[idxH]);
      const vl = parseFloat(cols[idxL]);
      const vc = parseFloat(cols[idxC]);
      if (Number.isNaN(vo) || Number.isNaN(vh) || Number.isNaN(vl) || Number.isNaN(vc)) continue;
      ts[ptr] = openTs;
      o[ptr] = vo;
      h[ptr] = vh;
      l[ptr] = vl;
      c[ptr] = vc;
      ptr++;
    }
  }

  return {
    ts: ts.subarray(0, ptr),
    o: o.subarray(0, ptr),
    h: h.subarray(0, ptr),
    l: l.subarray(0, ptr),
    c: c.subarray(0, ptr),
  };
}

function resampleTyped(bars1m, tfMinutes) {
  const bucketMs = tfMinutes * 60000;
  const out = [];
  let cur = null;
  const n = bars1m.ts.length;
  for (let i = 0; i < n; i++) {
    const t = bars1m.ts[i];
    const bucket = Math.floor(t / bucketMs) * bucketMs;
    const o = bars1m.o[i], h = bars1m.h[i], l = bars1m.l[i], c = bars1m.c[i];
    if (!cur || cur.openTs !== bucket) {
      if (cur) out.push(cur);
      cur = { openTs: bucket, closeTs: bucket + bucketMs, o, h, l, c };
    } else {
      if (h > cur.h) cur.h = h;
      if (l < cur.l) cur.l = l;
      cur.c = c;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function saveReport(outDir, results) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(results, null, 2));
  const csvHeaders = Array.from(new Set(results.flatMap((r) => Object.keys(r))));
  const csvLines = [
    csvHeaders.join(','),
    ...results.map((r) => csvHeaders.map((k) => r[k] ?? '').join(',')),
  ];
  fs.writeFileSync(path.join(outDir, 'summary.csv'), csvLines.join('\n'));
}

const { dataDir, outDir, only } = parseArgs();
console.log(`Loading 1m bars from ${dataDir}...`);
const bars1m = loadBarsTyped(dataDir);
console.log(`Loaded ${bars1m.ts.length.toLocaleString()} 1m bars (Exact TypedArray).`);

if (!bars1m.ts.length) {
  console.error('No bars loaded! Check CSV headers in gold-data.');
  process.exit(1);
}

const timeframes = [
  { label: '15m', mins: 15 },
  { label: '1h', mins: 60 },
];

const allStrategies = Object.keys(GOLD_STRATEGIES);
const strategies = only ? allStrategies.filter((s) => only.includes(s)) : allStrategies;
console.log(`Running strategies (${strategies.length}): ${strategies.join(', ')}`);

const results = [];

for (const tf of timeframes) {
  console.log(`Resampling to ${tf.label}...`);
  const barsTF = resampleTyped(bars1m, tf.mins);
  console.log(`${tf.label} bars: ${barsTF.length.toLocaleString()}`);

  const ind = buildAllIndicators(barsTF);
  const dwm = precomputeDWM(barsTF);

  for (const name of strategies) {
    try {
      const stats = runBacktest(barsTF, bars1m, name, { ctcUsd: 3.0, targetR: 1.0, ind, dwm });
      const row = { timeframe: tf.label, strategy: name, ...stats, error: '' };
      results.push(row);
      console.log(`[${tf.label}] ${name}:`, JSON.stringify(stats));
    } catch (err) {
      console.error(`[${tf.label}] ${name} FAILED: ${err.message}`);
      results.push({ timeframe: tf.label, strategy: name, error: err.message });
    }
    saveReport(outDir, results);
  }
}

console.log(`Saved report to ${outDir}/summary.json and ${outDir}/summary.csv`);
