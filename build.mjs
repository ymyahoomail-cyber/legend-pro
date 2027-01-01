import * as esbuild from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync, cpSync, readdirSync, rmSync, statSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
const common = { bundle: true, minify: true, format: 'esm', target: 'es2022', outdir: 'dist', entryNames: '[name]-[hash]', chunkNames: 'chunk-[hash]', metafile: true, legalComments: 'none', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } };
const outputs = r => Object.entries(r.metafile.outputs).map(([f, o]) => [f.replace('dist/', ''), o]);
const worker = await esbuild.build({ ...common, entryPoints: ['src/worker/scan.worker.ts'] });
const workerFile = outputs(worker).find(([, o]) => o.entryPoint)[0];
const app = await esbuild.build({ ...common, entryPoints: ['src/ui/main.tsx'], splitting: true, define: { ...common.define, __WORKER__: JSON.stringify(workerFile) } });
const main = outputs(app).find(([, o]) => o.entryPoint === 'src/ui/main.tsx')[0];
const baseCss = (await esbuild.transform(readFileSync('src/ui/style.css', 'utf8'), { loader: 'css', minify: true })).code.trim();
const paperTradeCssPath = 'src/ui/paperTradeStyles.css';
const paperTradeCssMin = existsSync(paperTradeCssPath)
  ? (await esbuild.transform(readFileSync(paperTradeCssPath, 'utf8'), { loader: 'css', minify: true })).code.trim()
  : '';
const glassCss = `
html body .shell aside{
  background:
    radial-gradient(120% 42% at 18% 0%,rgba(255,212,226,.22) 0%,rgba(255,255,255,.03) 58%,transparent 100%),
    linear-gradient(180deg,rgba(116,22,48,.34) 0%,rgba(66,12,28,.44) 52%,rgba(34,6,16,.56) 100%)!important;
  -webkit-backdrop-filter:blur(34px) saturate(205%) contrast(1.04)!important;
  backdrop-filter:blur(34px) saturate(205%) contrast(1.04)!important;
  border-right:1px solid rgba(255,214,228,.34)!important;
  border-radius:0 24px 24px 0!important;
  box-shadow:
    inset 0 1px 0 rgba(255,255,255,.32),
    inset 1px 0 0 rgba(255,255,255,.10),
    14px 0 44px rgba(0,0,0,.46)!important;
}
html body .shell aside .recent{
  background:transparent!important;
  border-top:1px solid rgba(255,205,222,.20)!important;
}
html body .shell aside button[aria-label*="Supertrend" i],
html body .shell aside button[data-view*="supertrend" i],
html body .shell aside a[href*="supertrend" i],
html body .shell aside button:has([class*="supertrend" i]){
  background:linear-gradient(135deg,rgba(54,10,22,.84),rgba(28,5,12,.92))!important;
  border-color:rgba(255,186,208,.28)!important;
  box-shadow:0 5px 16px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.12)!important;
}
html body .menu-open .scrim{
  background:rgba(12,3,6,.16)!important;
  backdrop-filter:none!important;
  -webkit-backdrop-filter:none!important;
}
`;
const glassCssMin = (await esbuild.transform(glassCss, { loader: 'css', minify: true })).code.trim();
const css = `${baseCss}${paperTradeCssMin}${glassCssMin}`;
const boot = `try{var t=localStorage.getItem('legend_pro_theme')||localStorage.getItem('theme')||'dark';document.documentElement.dataset.theme=t==='system'?(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):t}catch(e){}`;
const csp = `default-src 'self'; script-src 'self' 'sha256-${createHash('sha256').update(boot).digest('base64')}' https://s3.tradingview.com https://*.tradingview.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.tradingview.com; connect-src 'self' https://*.tradingview.com wss://*.tradingview.com; frame-src 'self' https://www.tradingview.com https://s3.tradingview.com https://*.tradingview.com https://ymyahoomail-cyber.github.io; worker-src 'self'; object-src 'none'; base-uri 'none'`;
const preload = app.metafile.outputs['dist/' + main].imports.filter(i => i.kind === 'import-statement').map(i => `<link rel="modulepreload" href="${i.path.replace('dist/', '')}">`).join('');
writeFileSync('dist/index.html', `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="theme-color" content="#16070c"><title>Legend Pro</title><link rel="manifest" href="manifest.webmanifest"><link rel="icon" href="icon.svg"><link rel="apple-touch-icon" href="icon-192.png"><script>${boot}</script><style>${css}</style>${preload}</head><body><div id="root"></div><script type="module" src="${main}"></script><script src="/demo-nav.js"></script></body></html>`);
for (const f of readdirSync('public')) if (f !== 'sw.js') cpSync('public/' + f, 'dist/' + f, { recursive: true });
const files = readdirSync('dist').filter(f => statSync('dist/' + f).isFile()).sort();
const hash = createHash('sha256');
for (const f of files) { hash.update(f); hash.update(readFileSync('dist/' + f)); }
for (const rel of ['futures-backtest/index.html', 'futures-backtest/fo_mktlots.csv', 'futures-backtest/fut_symbols.csv']) {
  const p = 'dist/' + rel;
  if (existsSync(p)) { hash.update(rel); hash.update(readFileSync(p)); }
}
const version = hash.digest('hex').slice(0, 10);
writeFileSync('dist/sw.js', readFileSync('public/sw.js', 'utf8').replace('__VERSION__', version).replace('__FILES__', JSON.stringify(['./', ...files])));
let total = 0;
for (const f of files) { const n = readFileSync('dist/' + f).length; total += n; if (/\.(js|html)$/.test(f)) console.log(f.padEnd(28), (n / 1024).toFixed(1), 'KB'); }
console.log('version', version, 'total', (total / 1024).toFixed(0), 'KB');
