import fs from 'node:fs';
import { makeSeries, push, resample, prepare, htfTrend, trendAt, signalAt, SETUPS, MIN_BARS } from './engine2-scalp.mjs';
// Optional: re-run the scalp research. Usage: node gold/engine2-backtest.mjs <folder with XAUUSD_YYYY_1m_IST.csv>
const DIR=process.argv[2]||'gold-data';
const TFS = [1,3,5,10,15], HTF = {1:15,3:30,5:60,10:120,15:120};
const SL=3, T1=1.5, T2=3, COST=0.40, HOLD=120;
const cands=[]; for (const setup of Object.keys(SETUPS)) for (const tf of TFS) for (const htf of [HTF[tf],0]) cands.push({setup,tf,htf,
 a:{tr:blank(),te:blank()}, peak:0, eq:0, dd:0, busy:0, ses:[0,0,0]});
function blank(){return {n:0,h:0,w:0,l:0,c:0,t:0,r:0,g:0};}
function load(y){ const txt=fs.readFileSync(`${DIR}/XAUUSD_${y}_1m_IST.csv`,'utf8').split('\n'); const out=[]; for(let i=1;i<txt.length;i++){const p=txt[i].split(','); if(p.length<5)continue;
 const d=p[0]; const t=Date.UTC(+d.slice(0,4),+d.slice(5,7)-1,+d.slice(8,10),+d.slice(11,13),+d.slice(14,16))-19800000; out.push([t,+p[1],+p[2],+p[3],+p[4],+p[5]||0]);} return out; }
const days=new Set(), teDays=new Set();
let prevTail=[];
for (let y=2010;y<=2026;y++){
  const rows=load(y); const all=prevTail.concat(rows); const start=rows[0][0]; prevTail=rows.slice(-30000);
  const m=makeSeries(all.length); for(const r of all) push(m,...r);
  for(const r of rows){const k=Math.floor((r[0]+7200000)/86400000); days.add(k); if(y>=2023) teDays.add(k);}
  const asOf=m.t[m.n-1]+60000;
  const htfs={}; for(const h of [15,30,60,120]) htfs[h]=htfTrend(m,h,asOf);
  for(const tf of TFS){
    const s=tf===1?m:resample(m,tf,asOf), x=prepare(s);
    for(const setup of Object.keys(SETUPS)){
      const list=cands.filter(c=>c.setup===setup&&c.tf===tf);
      const ptr={j:-1}; let mi=0;
      for(let i=MIN_BARS;i<s.n;i++){
        const T=s.t[i]+tf*60000; if(T<=start) continue;
        const d=signalAt(setup,s,x,i); if(!d) continue;
        const tr=trendAt(htfs[HTF[tf]],T,ptr);
        while(mi<m.n&&m.t[mi]<T) mi++;
        if(mi>=m.n||m.t[mi]-T>600000) continue;
        let sim=null;
        for(const c of list){
          if(c.htf&&tr!==d) continue;
          if(T<c.busy) continue;
          if(!sim) sim=run(m,mi,d);
          c.busy=sim.exitTs;
          const a=y>=2023?c.a.te:c.a.tr; a.n++; if(sim.hit)a.h++; a[sim.res]++; const r=(sim.pts-COST)/SL; a.r+=r; a.g+=sim.pts/SL;
          c.eq+=r; if(c.eq>c.peak)c.peak=c.eq; if(c.peak-c.eq>c.dd)c.dd=c.peak-c.eq;
          const hr=new Date(m.t[mi]).getUTCHours(); c.ses[hr>=22||hr<7?0:hr<13?1:2]+=r;
        }
      }
    }
  }
  console.log('year',y,'done');
}
function run(m,k,d){
  const e=m.o[k]; let sl=e-d*SL, hit=false; const end=m.t[k]+HOLD*60000; let j=k;
  for(;j<m.n&&m.t[j]<end;j++){
    if(j>k&&m.t[j]-m.t[j-1]>1800000) break;
    const adverse=d===1?m.l[j]:m.h[j], fav=d===1?m.h[j]:m.l[j];
    if((adverse-sl)*d<=0){const px=(m.o[j]-sl)*d<0&&j>k?m.o[j]:sl; return {res:hit?'c':'l',hit,pts:(px-e)*d,exitTs:m.t[j]+60000};}
    if((fav-(e+d*T2))*d>=0) return {res:'w',hit:true,pts:T2,exitTs:m.t[j]+60000};
    if(!hit&&(fav-(e+d*T1))*d>=0){hit=true; sl=e;}
  }
  j=Math.max(k,j-1); return {res:'t',hit,pts:(m.c[j]-e)*d,exitTs:m.t[j]+60000};
}
fs.writeFileSync('engine2-scalp-research.json',JSON.stringify({days:days.size,teDays:teDays.size,cands:cands.map(({setup,tf,htf,a,dd,ses})=>({setup,tf,htf,a,dd,ses}))}));
