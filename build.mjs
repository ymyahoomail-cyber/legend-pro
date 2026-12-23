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
const glassCss = `html body .shell aside{background:radial-gradient(circle at 22% 10%,rgba(255,214,228,.24),transparent 46%),linear-gradient(180deg,rgba(128,24,52,.18) 0%,rgba(66,12,28,.26) 60%,rgba(28,6,13,.38) 100%)!important;-webkit-backdrop-filter:blur(34px) saturate(210%) brightness(1.06)!important;backdrop-filter:blur(34px) saturate(210%) brightness(1.06)!important;border-right:1px solid rgba(255,224,235,.36)!important;border-radius:0 24px 24px 0!important;box-shadow:inset 0 1px 0 rgba(255,255,255,.36),inset 1px 0 0 rgba(255,255,255,.14),14px 0 42px rgba(0,0,0,.42)!important}html body .menu-open .scrim{background:rgba(12,3,6,.12)!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}html body .shell aside .brand,html body .shell aside .brand-btn{display:inline-flex!important;align-items:center!important;gap:8px!important;width:fit-content!important;margin:4px 6px 10px!important;padding:7px 16px!important;min-height:40px!important;border-radius:999px!important;background:linear-gradient(135deg,rgba(116,24,48,.72),rgba(48,10,22,.86))!important;border:1px solid rgba(255,192,212,.42)!important;box-shadow:0 6px 20px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.26)!important;-webkit-backdrop-filter:blur(16px)!important;backdrop-filter:blur(16px)!important;color:#f7eef1!important}`;
const css = `${baseCss}${glassCss}`;
const boot = `try{var t=localStorage.getItem('legend_pro_theme')||localStorage.getItem('theme')||'dark';document.documentElement.dataset.theme=t==='system'?(matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):t}catch(e){}`;
const csp = `default-src 'self'; script-src 'self' 'sha256-${createHash('sha256').update(boot).digest('base64')}' https://s3.tradingview.com https://*.tradingview.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.tradingview.com; connect-src 'self' https://*.tradingview.com wss://*.tradingview.com; frame-src 'self' https://www.tradingview.com https://s3.tradingview.com https://*.tradingview.com https://ymyahoomail-cyber.github.io; worker-src 'self'; object-src 'none'; base-uri 'none'`;
const preload = app.metafile.outputs['dist/' + main].imports.filter(i => i.kind === 'import-statement').map(i => `<link rel="modulepreload" href="${i.path.replace('dist/', '')}">`).join('');
writeFileSync('dist/index.html', `<!doctype html><html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="theme-color" content="#16070c"><title>Legend Pro</title><link rel="manifest" href="manifest.webmanifest"><link rel="icon" href="icon.svg"><link rel="apple-touch-icon" href="icon-192.png"><script>${boot}</script><style>${css}</style>${preload}</head><body><div id="root"></div><script type="module" src="${main}"></script></body></html>`);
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
