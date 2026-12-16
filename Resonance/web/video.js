/* RESONANCE — music video layer.
   The audio engine (E) is always the master clock. The video is a muted, independently
   synchronized picture that follows a piecewise map from song time to video time.        */
"use strict";
(() => {
const V = window.VID = {};

/* ================================================================ piecewise alignment (worker)
   1. multi-band envelope features at 25 Hz for both recordings (z-normalized, so different
      mixes and loudness still match)
   2. the studio recording is cut into 8 s windows every 2 s; each window is located in the
      video's soundtrack by normalized cross-correlation, keeping the top candidates
   3. a Viterbi pass picks one candidate (or "no match") per window, rewarding continuity and
      penalizing jumps: forward jumps (inserted dialogue / intros), backward jumps (re-ordered
      or repeated sections) and gaps (sections the video doesn't contain)
   4. continuous runs become segments; each is fitted with offset + rate (drift) and refined
      at 100 Hz, then at sample level where the waveforms really are the same               */
const PW_SRC = `
const R=25;
function bandFeats(x,sr,hop){
  const n=Math.floor(x.length/hop),aL=Math.exp(-2*Math.PI*250/sr),aH=Math.exp(-2*Math.PI*2000/sr);
  const low=new Float32Array(n),mid=new Float32Array(n),high=new Float32Array(n),on=new Float32Array(n);
  let l=0,h=0;
  for(let i=0;i<n;i++){let sL=0,sM=0,sH=0;const b=i*hop;
    for(let k=0;k<hop;k++){const v=x[b+k];l=(1-aL)*v+aL*l;h=(1-aH)*v+aH*h;const md=h-l,hi=v-h;sL+=l*l;sM+=md*md;sH+=hi*hi;}
    low[i]=Math.log(1e-9+sL/hop);mid[i]=Math.log(1e-9+sM/hop);high[i]=Math.log(1e-9+sH/hop);
    on[i]=i?Math.max(0,low[i]-low[i-1])+Math.max(0,mid[i]-mid[i-1])+Math.max(0,high[i]-high[i-1]):0;}
  for(const f of [low,mid,high,on]){let m=0;for(let i=0;i<n;i++)m+=f[i];m/=n||1;let s=0;for(let i=0;i<n;i++)s+=(f[i]-m)**2;s=Math.sqrt(s/(n||1))||1;for(let i=0;i<n;i++)f[i]=(f[i]-m)/s;}
  return{n,low,mid,high,on};}
function fft(re,im){const n=re.length;for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t;}}
  for(let len=2;len<=n;len<<=1){const a=-2*Math.PI/len,wr=Math.cos(a),wi=Math.sin(a);for(let i=0;i<n;i+=len){let cr=1,ci=0;for(let j=0;j<len/2;j++){const u=i+j,v=u+len/2,tr=re[v]*cr-im[v]*ci,ti=re[v]*ci+im[v]*cr;re[v]=re[u]-tr;im[v]=im[u]-ti;re[u]+=tr;im[u]+=ti;const nr=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=nr;}}}}
// 12-bin chroma at R Hz: harmony and melody, which drums and loudness can't fake
function chroma(x,sr,hop){const N=1024,n=Math.floor(x.length/hop),out=new Float32Array(n*12),win=new Float32Array(N),bin=new Int8Array(N/2);
  for(let i=0;i<N;i++)win[i]=0.5-0.5*Math.cos(2*Math.PI*i/N);
  for(let k=0;k<N/2;k++){const f=k*sr/N;bin[k]=f<70||f>2400?-1:((Math.round(12*Math.log2(f/261.63))%12)+12)%12;}
  const re=new Float32Array(N),im=new Float32Array(N);
  for(let i=0;i<n;i++){const c=i*hop+hop/2-N/2;for(let k=0;k<N;k++){const j=c+k;re[k]=j>=0&&j<x.length?x[j]*win[k]:0;im[k]=0;}fft(re,im);
    const o=i*12;for(let k=1;k<N/2;k++)if(bin[k]>=0)out[o+bin[k]]+=Math.sqrt(re[k]*re[k]+im[k]*im[k]);
    let m=0;for(let b=0;b<12;b++){out[o+b]=Math.log(1+out[o+b]*20);m+=out[o+b];}m/=12;let q=0;for(let b=0;b<12;b++){out[o+b]-=m;q+=out[o+b]**2;}q=Math.sqrt(q)||1;for(let b=0;b<12;b++)out[o+b]/=q;}
  return{n,c:out};}
function chromaScan(CA,s,W,CV,out){const nV=CV.n,a=CA.c,v=CV.c;
  for(let L=0;L<=nV-W;L++){let d=0;for(let k=0;k<W;k+=2){const p=(s+k)*12,q=(L+k)*12;d+=a[p]*v[q]+a[p+1]*v[q+1]+a[p+2]*v[q+2]+a[p+3]*v[q+3]+a[p+4]*v[q+4]+a[p+5]*v[q+5]+a[p+6]*v[q+6]+a[p+7]*v[q+7]+a[p+8]*v[q+8]+a[p+9]*v[q+9]+a[p+10]*v[q+10]+a[p+11]*v[q+11];}out[L]=d/(W/2);}}
function onset100(x,sr){const hop=Math.round(sr/100),n=Math.floor(x.length/hop),e=new Float32Array(n),o=new Float32Array(n);
  for(let i=0;i<n;i++){let s=0;const b=i*hop;for(let k=0;k<hop;k++){const v=x[b+k];s+=v*v;}e[i]=Math.log(1e-9+s/hop);o[i]=i?Math.max(0,e[i]-e[i-1]):0;}return o;}
function nccScan(seg,x,lo,hi,out){const m=seg.length;let mean=0;for(let i=0;i<m;i++)mean+=seg[i];mean/=m;const s=new Float32Array(m);let ss=0;
  for(let i=0;i<m;i++){s[i]=seg[i]-mean;ss+=s[i]*s[i];}ss=Math.sqrt(ss)||1;lo=Math.max(0,lo);hi=Math.min(x.length-m,hi);
  let sum=0,sq=0;for(let k=0;k<m;k++){sum+=x[lo+k];sq+=x[lo+k]*x[lo+k];}
  for(let L=lo;L<=hi;L++){if(L>lo){const a0=x[L-1],a1=x[L+m-1];sum+=a1-a0;sq+=a1*a1-a0*a0;}let d=0;for(let k=0;k<m;k++)d+=s[k]*x[L+k];const v=sq-sum*sum/m;out[L]=v>1e-9?d/(ss*Math.sqrt(v)):0;}
  return ss;}
function nccAt(seg,x,L){const m=seg.length;if(L<0||L+m>x.length)return 0;let ma=0,mb=0;for(let k=0;k<m;k++){ma+=seg[k];mb+=x[L+k];}ma/=m;mb/=m;let d=0,a=0,b=0;
  for(let k=0;k<m;k++){const u=seg[k]-ma,w=x[L+k]-mb;d+=u*w;a+=u*u;b+=w*w;}return a>0&&b>0?d/Math.sqrt(a*b):0;}
onmessage=e=>{const{id,A,V,sr,VA,VV}=e.data;const t0=Date.now();
  const hop=Math.round(sr/R),FA=bandFeats(A,sr,hop),FV=bandFeats(V,sr,hop),CA=chroma(A,sr,hop),CV=chroma(V,sr,hop);
  const W=8*R,H=2*R,K=4;
  if(FA.n<W+H||FV.n<W){postMessage({id,ok:false,why:"too short"});return;}
  const wins=[];const tmpA=new Float32Array(FV.n),tmpB=new Float32Array(FV.n),tmpC=new Float32Array(FV.n);
  for(let s=0;s+W<=FA.n;s+=H){
    const segOn=FA.on.subarray(s,s+W),segMid=FA.mid.subarray(s,s+W);
    tmpA.fill(0);tmpB.fill(0);
    const e1=nccScan(segOn,FV.on,0,FV.n-W,tmpA);nccScan(segMid,FV.mid,0,FV.n-W,tmpB);chromaScan(CA,s,W,CV,tmpC);
    let hv=0;for(let k=0;k<W;k++){const p=(s+k)*12;for(let b=0;b<12;b++)hv+=Math.abs(CA.c[p+b]);}const tonal=Math.min(1,hv/W/2.2);  // unpitched windows (drums only) lean on rhythm
    const wc=0.62*tonal,cs=L=>wc*tmpC[L]+(1-wc)*(0.55*tmpA[L]+0.45*tmpB[L]);
    const info=Math.min(1,e1/Math.sqrt(W)/0.9);               // quiet or static windows carry little evidence
    const cand=[];
    for(let L=0;L<=FV.n-W;L++){const c=cs(L);if(c<0.2)continue;
      let isMax=true;for(let k=Math.max(0,L-12);k<=Math.min(FV.n-W,L+12);k++){if(cs(k)>c){isMax=false;break;}}
      if(isMax)cand.push([L,c]);}
    cand.sort((a,b)=>b[1]-a[1]);const picks=[];
    for(const c of cand){if(picks.every(p=>Math.abs(p[0]-c[0])>=R)){picks.push(c);if(picks.length>=K)break;}}
    // rescore with all four bands at the exact lags
    const rs=picks.map(([L])=>{const en=0.35*nccAt(segOn,FV.on,L)+0.25*nccAt(segMid,FV.mid,L)+0.2*nccAt(FA.low.subarray(s,s+W),FV.low,L)+0.2*nccAt(FA.high.subarray(s,s+W),FV.high,L);
      let sc=wc*tmpC[L]+(1-wc)*en;
      // the sung melody + where singing happens: robust to remasters, sound effects and dialogue
      if(VA&&VV){let both=0,ms=0;for(let k=0;k<W;k++){const a=VA.pc[s+k],b=L+k<VV.pc.length?VV.pc[L+k]:-1;if(a<0||b<0)continue;both++;const d=Math.min((a-b+12)%12,(b-a+12)%12);ms+=d===0?1:d===1?0.4:-0.35;}
        const bf=both/W;if(bf>0.08){const mel=ms/both,pr=s+W<=VA.pres.length&&L+W<=VV.pres.length?nccAt(VA.pres.subarray(s,s+W),VV.pres,L):0;
          const wv=0.32*Math.min(1,bf*3);sc=(1-wv)*sc+wv*(0.65*mel+0.35*pr);}}
      return{L,sc:sc*(0.6+0.4*info)};});
    wins.push({s,c:(s+W/2)/R,rs});}
  // Viterbi over windows: states = candidates + NULL
  const NULL_SC=0.3,JF=0.55,JB=0.9,JN=0.12,TOL=0.25,hopS=H/R;
  const N=wins.length;const dp=[],bk=[];
  for(let i=0;i<N;i++){const w=wins[i];const st=w.rs.map(r=>({v:(r.L+W/2)/R,sc:r.sc})).concat([{v:null,sc:NULL_SC}]);w.st=st;
    dp[i]=new Float64Array(st.length);bk[i]=new Int32Array(st.length);
    for(let j=0;j<st.length;j++){
      if(i===0){dp[i][j]=st[j].sc;bk[i][j]=-1;continue;}
      let best=-1e9,arg=0;const prev=wins[i-1].st;
      for(let k=0;k<prev.length;k++){let pen;
        if(st[j].v===null||prev[k].v===null)pen=(st[j].v===null&&prev[k].v===null)?0:JN;
        else{const d=st[j].v-(prev[k].v+hopS);pen=Math.abs(d)<=TOL?Math.abs(d)*0.6:(d>0?JF:JB);}
        const v=dp[i-1][k]-pen;if(v>best){best=v;arg=k;}}
      dp[i][j]=best+st[j].sc;bk[i][j]=arg;}}
  let j=0,bv=-1e9;for(let k=0;k<dp[N-1].length;k++)if(dp[N-1][k]>bv){bv=dp[N-1][k];j=k;}
  const path=new Array(N);for(let i=N-1;i>=0;i--){path[i]=j;j=bk[i][j];}
  // continuous runs → segments
  const runs=[];let cur=null;
  for(let i=0;i<N;i++){const s=wins[i].st[path[i]];
    if(s.v===null){cur=null;continue;}
    if(cur&&Math.abs(s.v-(cur.pts[cur.pts.length-1][1]+hopS))<=TOL){cur.pts.push([wins[i].c,s.v,s.sc]);cur.last=i;}
    else{cur={first:i,last:i,pts:[[wins[i].c,s.v,s.sc]]};runs.push(cur);}}
  const on100A=onset100(A,sr),on100V=onset100(V,sr),durA=A.length/sr,durV=V.length/sr;
  const fit=pts=>{const n=pts.length;let sa=0,sv=0;for(const p of pts){sa+=p[0];sv+=p[1];}const ma=sa/n,mv=sv/n;let num=0,den=0;
    for(const p of pts){num+=(p[0]-ma)*(p[1]-mv);den+=(p[0]-ma)**2;}let r=den>1e-6?num/den:1;if(!(r>0.94&&r<1.06))r=1;return{ma,mv,r};};
  const segs=[];
  for(const run of runs){
    if(run.pts.length<2)continue;
    let{ma,mv,r}=fit(run.pts);
    const a0=run.first===0?0:run.pts[0][0]-hopS/2,a1=run.last===N-1?durA:run.pts[run.pts.length-1][0]+hopS/2;
    // refine at 100 Hz on anchors spread across the segment, then refit offset + drift
    const anchors=[];const span=a1-a0,nA=Math.max(1,Math.min(5,Math.floor(span/12)));
    for(let q=0;q<nA;q++){const ac=a0+span*(q+0.5)/nA,s0=Math.round((ac-3)*100);if(s0<0||s0+600>on100A.length)continue;
      const seg=on100A.subarray(s0,s0+600),pv=mv+r*(ac-ma),L0=Math.round((pv-3)*100);let best=-1,bl=L0;
      for(let L=L0-25;L<=L0+25;L++){const v=nccAt(seg,on100V,L);if(v>best){best=v;bl=L;}}
      if(best>0.35)anchors.push([ac,bl/100+3,best]);}
    if(anchors.length>=2){const f2=fit(anchors);ma=f2.ma;mv=f2.mv;r=f2.r;}
    else if(anchors.length===1){mv=anchors[0][1];ma=anchors[0][0];}
    // sample-level touch-up where the two really are the same recording
    const amid=(a0+a1)/2,n8=Math.floor(sr*0.5),sA=Math.floor(amid*sr);
    if(sA+n8<A.length){const pv=mv+r*(amid-ma),base=Math.floor(pv*sr);let best=-1,bl=base;
      for(let L=base-120;L<=base+120;L+=2){const v=nccAt(A.subarray(sA,sA+n8),V,L);if(v>best){best=v;bl=L;}}
      if(best>0.55){mv+=(bl-base)/sr;ma=amid;}}
    const conf=run.pts.reduce((s,p)=>s+p[2],0)/run.pts.length;
    // edges: 8 s windows blur where a section stops matching, so walk each inner boundary with a
    // short 2 s similarity probe along the fitted line until the two recordings stop agreeing
    const PW=Math.round(1.2*R),THR=0.62;
    const ok=(t0)=>{const a=Math.round(t0*R),v=Math.round((mv+r*(t0-ma))*R);if(a<0||v<0||a+PW>FA.n||v+PW>FV.n)return false;
      let d=0;for(let k=0;k<PW;k++){const p=(a+k)*12,q=(v+k)*12;for(let b=0;b<12;b++)d+=CA.c[p+b]*CV.c[q+b];}
      return 0.6*d/PW+0.4*nccAt(FA.on.subarray(a,a+PW),FV.on,v)>=THR;};
    const pw=PW/R;let A0=a0,A1=a1;
    if(run.first>0){let x=a0;                                    // content from x onward must match: probe [x, x+1.2]
      if(ok(x)){for(let i=0;i<20&&x>0.2&&ok(x-0.2);i++)x-=0.2;}else{for(let i=0;i<25&&!ok(x);i++)x+=0.2;}
      A0=Math.max(0,x+0.25);}
    if(run.last<N-1){let x=a1;                                   // content up to x must match: probe [x-1.2, x]
      if(ok(x-pw)){for(let i=0;i<20&&x+0.2<durA&&ok(x+0.2-pw);i++)x+=0.2;}else{for(let i=0;i<25&&!ok(x-pw);i++)x-=0.2;}
      A1=Math.min(durA,x-0.25);}
    const v0=mv+r*(A0-ma);
    if(A1-A0>=6&&run.pts.length>=3&&conf>=0.72&&v0>-0.5&&mv+r*(A1-ma)<durV+0.5)segs.push({a0:+A0.toFixed(3),a1:+A1.toFixed(3),v0:+v0.toFixed(4),r:+r.toFixed(5),conf:+conf.toFixed(3)});}
  segs.sort((x,y)=>x.a0-y.a0);for(let i=1;i<segs.length;i++)if(segs[i].a0<segs[i-1].a1){const m=(segs[i].a0+segs[i-1].a1)/2;segs[i-1].a1=+m.toFixed(3);const g=segs[i];g.v0=+(g.v0+g.r*(m-g.a0)).toFixed(4);g.a0=+m.toFixed(3);}
  const covered=segs.reduce((s,g)=>s+(g.a1-g.a0),0),coverage=covered/durA;
  const conf=segs.length?segs.reduce((s,g)=>s+g.conf*(g.a1-g.a0),0)/(covered||1):0;
  const dbg=e.data.debug?wins.map((w,i)=>({c:w.c,pick:w.st[path[i]].v,sc:+w.st[path[i]].sc.toFixed(2),cands:w.st.map(s=>s.v==null?null:[+s.v.toFixed(2),+s.sc.toFixed(2)])})):undefined;
  postMessage({id,ok:true,dbg,segments:segs,coverage:+coverage.toFixed(3),conf:+conf.toFixed(3),ms:Date.now()-t0,windows:N});};`;
let pworker = null;
function piecewiseAlign(masterBuf, videoBuf, debug = false, vocal = null) {
  const A = monoAt(masterBuf, 8000), Vv = monoAt(videoBuf, 8000);
  pworker = pworker || new Worker(URL.createObjectURL(new Blob([PW_SRC], { type: "text/javascript" })));
  return new Promise(res => {
    const id = Math.random();
    const h = e => { if (e.data.id !== id) return; pworker.removeEventListener("message", h); res(e.data); };
    pworker.addEventListener("message", h);
    pworker.postMessage({ id, A, V: Vv, sr: 8000, debug, VA: vocal && vocal.A, VV: vocal && vocal.V }, [A.buffer, Vv.buffer]);
  });
}
V._piecewiseAlign = piecewiseAlign;   // exposed for tests

/* ================================================================ state */
const MODES = ["artwork", "inspector", "ambient", "cinema", "performance"];
const MODE_LABEL = { artwork: "Artwork", inspector: "Inspector", ambient: "Ambient", cinema: "Cinema", performance: "Performance" };
const P = () => S.prefs;
const VS = {
  tok: 0, key: null, track: null, status: null, map: null, prevOff: null, offsetMs: 0,
  syncState: "none",            // none | analyzing | synced | partial | unsynced | identity
  vbufKey: null, vbuf: null, srcFor: null, ready: false, visible: 0, aspect: 16 / 9, crop: [0, 0, 0, 0],
  lastSeek: 0, pollT: 0, lyr: null, lyrKey: null,
};
const mode = () => P().videoMode || "artwork";

/* ================================================================ DOM */
const IC2 = {
  artwork: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r=".8" fill="currentColor"/></svg>',
  inspector: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><rect x="13" y="7" width="5" height="4" rx="1" fill="currentColor"/></svg>',
  ambient: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 15h7M6 11h4" /></svg>',
  cinema: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 7h20v10H2z"/><path d="M2 4h20M2 20h20"/></svg>',
  performance: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 18h3M9 18h3M14 18h6"/><path d="M4 13h9M15 13h5"/><path d="M4 8h5"/><path d="M3 21V3"/></svg>',
  film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5v5l4-2.5z" fill="currentColor"/></svg>',
};
document.body.insertAdjacentHTML("beforeend", `
<div id="vlights" aria-hidden="true"><i class="l tl"></i><i class="l tr"></i><i class="l bl"></i><i class="l br"></i><i class="l lt"></i><i class="l rt"></i></div>
<div id="vart" aria-hidden="true"><img id="vartImg" alt=""><img id="vartSharp" alt=""><div class="vartmeta"><div class="t" id="vartT"></div><div class="a" id="vartA"></div></div></div>
<div id="vstage" aria-hidden="true">
  <canvas id="vglow" width="48" height="27"></canvas>
  <div class="vframe" id="vframe"><video id="mv" muted playsinline preload="auto" disablepictureinpicture></video><div class="vnote" id="vnote"></div></div>
  <div class="vscrim" id="vscrim"></div>
</div>
<div id="vperf" aria-hidden="true"><canvas id="vperfCv"></canvas><div class="plyr" id="plyr"></div><div class="ptitle" id="ptitle"></div></div>
<div id="vctl" class="idle" aria-label="Video controls">
  <div class="vtop"><span class="vsrc" id="vsrc"></span><div class="grow"></div><div class="vmodes" id="vctlModes"></div><button class="vbtn" id="vFs" title="Full screen">⤢</button><button class="vbtn" id="vExit" title="Exit (Esc)">✕</button></div>
  <div class="vbot">
    <div class="vmeta"><div class="t" id="vT"></div><div class="a" id="vA"></div></div>
    <div class="vtrans"><button class="vbtn" id="vPrev">${IC.play.replace('<path d="M7 4v16l13-8z"/>','<path d="M6 5h2v14H6zM20 5v14L9 12z"/>')}</button><button class="vbtn big" id="vPlay">${IC.pause}</button><button class="vbtn" id="vNext">${IC.play.replace('<path d="M7 4v16l13-8z"/>','<path d="M16 5h2v14h-2zM4 5v14l11-7z"/>')}</button></div>
    <div class="vscrub" id="vScrub"><div class="fill" id="vFill"></div><div class="vsegs" id="vSegs"></div></div>
    <div class="vtimes"><span id="vCur">0:00</span> / <span id="vDur">0:00</span></div>
    <div class="vsync"><button class="vbtn sm" id="vEarlier" title="Video earlier">−</button><span id="vOff">0 ms</span><button class="vbtn sm" id="vLater" title="Video later">+</button></div>
    <div class="vsync lsync" title="Lyrics timing ([ and ], Shift for 5 s)"><button class="vbtn sm" id="lEarlier">−</button><span id="lOff">lyrics 0 s</span><button class="vbtn sm" id="lLater">+</button></div>
  </div>
</div>
<div class="vwhy" id="vwhy" role="status"></div>
<aside id="vmenu" aria-label="Music video"></aside>`);
let mv = $("#mv");
const stage = $("#vstage"), frame = $("#vframe"), glow = $("#vglow"), gx = glow.getContext("2d");
mv.muted = true; mv.volume = 0;
// the dock button
$("#bQueue").insertAdjacentHTML("beforebegin", `<button class="cb" id="bVideo" aria-label="Music video (M)" title="Music video (M)">${IC2.film}<i class="vdot" id="vdot"></i></button>`);

/* ================================================================ status + discovery */
async function loadStatus(t, tok) {
  const st = await api(`video/status?key=${enc(t.key)}`).catch(() => null);
  if (tok !== VS.tok || !st) return;
  applyStatus(st, tok);
  if (st.state === "none" && P().videoAuto !== false) {
    const r = await post("video/start", { key: t.key, artist: t.artist, title: t.titleShort || t.title, duration: t.duration }).catch(() => null);
    if (tok === VS.tok && r) applyStatus(r, tok);
  }
}
function applyStatus(st, tok) {
  if (tok !== VS.tok) return;
  const was = VS.status && VS.status.state, prevRev = VS.status && VS.status.rev;
  VS.status = st;
  clearTimeout(VS.pollT);
  if (["queued", "searching", "downloading", "downloading audio"].includes(st.state)) {
    VS.pollT = setTimeout(async () => { const s2 = await api(`video/status?key=${enc(VS.key)}`).catch(() => null); if (s2) applyStatus(s2, tok); }, 1200);
  }
  if (st.state === "ready") {
    VS.offsetMs = st.offsetMs || 0;
    const prevVid = VS.vid, sameVideo = was === "ready" && st.video && prevVid && st.video.id === prevVid && st.video.id !== "import";
    VS.vid = st.video && st.video.id;
    if (st.rev !== prevRev && sameVideo) { VS.vbufKey = st.rev; hotSwap(); }     // HQ upgrade: same timeline, keep the sync
    else if (st.rev !== prevRev || was !== "ready") { VS.map = null; VS.prevOff = null; VS.vbuf = null; VS.vbufKey = null; VS.syncState = "none"; prepareSync(tok); }
    if (st.hq) VS.pollT = setTimeout(async () => { const s2 = await api(`video/status?key=${enc(VS.key)}`).catch(() => null); if (s2) applyStatus(s2, tok); }, 2000);
    else VS.pollT = setTimeout(async () => {      // notice an HQ upgrade that starts later (cheap: local request, only while watching)
      if (tok !== VS.tok) return;
      if (!wantDecoding()) { applyStatus(VS.status, tok); return; }
      const s2 = await api(`video/status?key=${enc(VS.key)}`).catch(() => null); if (s2) applyStatus(s2, tok);
    }, VS.hqWas ? 1500 : 8000);
    VS.hqWas = !!st.hq;
  }
  ensureSrc(); updateUI();
}
/* ================================================================ sync preparation */
const masterInfo = () => {
  const F = S.full;
  if (F && F.fullBuf && (!F.fullBuf._native || F.fullBuf._pcm) && F.key === VS.key) return { kind: "full", buf: F.fullBuf, rev: F.rev || "full" };
  return null;
};
async function getVideoAudio(tok) {
  if (VS.vbuf && VS.vbufKey === VS.status.rev) return VS.vbuf;
  const r = await fetch(`/api/video/afile?key=${enc(VS.key)}&v=${enc(VS.status.rev)}`);
  if (!r.ok) throw new Error("no video audio");
  const ab = await r.arrayBuffer();
  if (tok !== VS.tok) throw new Error("stale");
  E.init();
  const buf = await E.ctx.decodeAudioData(ab);
  if (tok !== VS.tok) throw new Error("stale");
  VS.vbuf = buf; VS.vbufKey = VS.status.rev;
  return buf;
}
let prepBusy = 0;
async function prepareSync(tok, force = false) {
  const st = VS.status; if (!st || st.state !== "ready" || tok !== VS.tok) return;
  const m = masterInfo();
  if (st.sameSource && m) { VS.map = { segments: [{ a0: 0, a1: 1e9, v0: 0, r: 1, conf: 1 }], coverage: 1, conf: 1, arev: m.rev }; VS.syncState = "identity"; updateUI(); return; }
  if (!force && st.map && m && st.map.arev === m.rev) { VS.map = st.map; VS.syncState = classify(st.map); updateUI(); return; }
  if (!m) {   // still on the preview: a single offset (preview → video) is enough until the full track lands
    if (S.full && S.full.prevBuf && S.full.key === VS.key && VS.prevOff == null && mode() !== "artwork") {
      try {
        const vb = await getVideoAudio(tok); if (tok !== VS.tok) return;
        const a = await alignBuffers(S.full.prevBuf, vb); if (tok !== VS.tok) return;
        if (a.ok) { VS.prevOff = a.offset; VS.syncState = "synced"; updateUI(); }
      } catch (e) { /* wait for the full track */ }
    }
    return;
  }
  if (prepBusy === tok) return; prepBusy = tok;
  VS.syncState = "analyzing"; updateUI();
  try {
    const vb = await getVideoAudio(tok);
    if (tok !== VS.tok) return;
    let vocal = null;
    try {                                        // vocal features for both soundtracks (shared with the lyric aligner)
      const [fa, fv] = await Promise.all([VOC.features(m.buf, "m:" + VS.key + ":" + m.rev), VOC.features(vb, "v:" + VS.key + ":" + st.rev)]);
      if (fa.coverage > 0.05 && fv.coverage > 0.05) vocal = { A: VOC.at25(fa), V: VOC.at25(fv) };
    } catch (e) { /* no vocal evidence; waveform + chroma alone */ }
    if (tok !== VS.tok) return;
    const res = await piecewiseAlign(m.buf, vb, false, vocal);
    if (tok !== VS.tok) return;
    if (!res.ok) { VS.map = null; VS.syncState = "unsynced"; updateUI(); return; }
    VS.map = { segments: res.segments, coverage: res.coverage, conf: res.conf, arev: m.rev, ms: res.ms };
    VS.syncState = classify(VS.map);
    post("video/map", { key: VS.key, rev: st.rev, map: VS.map }).catch(() => {});
    if (VS.syncState === "unsynced") {
      const t = VS.track;
      if (st.source === "yt" && !st.chosen) {          // an auto pick that turned out to be another recording
        toast("That video is a different recording of the song. Trying the next match…");
        const r = await post("video/reject", { key: VS.key, rev: st.rev, artist: t.artist, title: t.titleShort || t.title, duration: t.duration }).catch(() => null);
        if (tok === VS.tok && r) { VS.status = null; applyStatus(r, tok); }
        return;
      }
      toast("This video doesn't line up with this recording. Showing artwork; you can still play it unsynced.");
    }
  } catch (e) { if (tok === VS.tok) { VS.syncState = "unsynced"; } }
  finally { if (prepBusy === tok) prepBusy = 0; updateUI(); }
}
const classify = m => !m || !m.segments || !m.segments.length ? "unsynced" : m.coverage >= 0.6 && m.conf >= 0.5 ? "synced" : m.coverage >= 0.25 ? "partial" : "unsynced";

/* ================================================================ clock + map */
function songTime() {
  if (!E.layer || VS.key !== (S.cur && S.cur.key)) return null;
  const F = S.full;
  if (E.kind === "full") return { t: E.pos(), kind: "full" };
  if (E.kind === "preview" && F && F.align && F.align.ok) return { t: F.align.offset + E.pos(), kind: "full" };
  if (E.kind === "preview" && VS.prevOff != null) return { t: E.pos(), kind: "prev" };
  return null;
}
function videoTarget() {
  const st = songTime(); if (!st) return null;
  const lat = E.ctx ? (E.ctx.outputLatency || E.ctx.baseLatency || 0) : 0;
  const t = st.t - lat, off = VS.offsetMs / 1000;
  if (st.kind === "prev") return { v: VS.prevOff + t + off, r: 1 };
  if (!VS.map) return null;
  const segs = VS.map.segments;
  for (const g of segs) if (t >= g.a0 - 0.05 && t < g.a1) return { v: g.v0 + g.r * (t - g.a0) + off, r: g.r, seg: g };
  return null;      // the song is in a part the video doesn't contain
}

/* ================================================================ video element lifecycle */
const pageVisible = () => document.visibilityState === "visible";
function wantDecoding() {
  return mode() !== "artwork" && VS.status && VS.status.state === "ready" && pageVisible() && VS.key === (S.cur && S.cur.key);
}
function ensureSrc() {
  const want = wantDecoding() ? `/api/video/file?key=${enc(VS.key)}&v=${enc(VS.status.rev)}` : null;
  if (want === VS.srcFor) return;
  VS.srcFor = want; VS.ready = false;
  if (!want) { mv.pause(); mv.removeAttribute("src"); mv.load(); return; }   // free the decoder entirely
  mv.src = want; mv.load();
}
function bindVideo(el) {
  el.addEventListener("loadedmetadata", () => { if (el === mv && el.videoWidth) VS.aspect = el.videoWidth / el.videoHeight; });
  el.addEventListener("canplay", () => { if (el === mv) VS.ready = true; });
  el.addEventListener("error", () => { if (el === mv && VS.srcFor) { VS.ready = false; VS.srcFor = null; } });
}
bindVideo(mv);
/* the high-quality file replaced the quick one: load it in a second element, line it up with the
   song, then crossfade, so the picture sharpens without a flash or a jump */
let swapTok = 0;
function hotSwap() {
  const url = `/api/video/file?key=${enc(VS.key)}&v=${enc(VS.status.rev)}`;
  if (!VS.srcFor || !wantDecoding()) { VS.srcFor = VS.srcFor ? null : VS.srcFor; ensureSrc(); return; }
  const my = ++swapTok, v2 = document.createElement("video");
  v2.muted = true; v2.playsInline = true; v2.preload = "auto"; v2.disablePictureInPicture = true;
  v2.className = "incoming"; v2.style.objectViewBox = mv.style.objectViewBox; bindVideo(v2);
  frame.appendChild(v2); v2.src = url;
  const abort = () => { v2.remove(); };
  v2.addEventListener("canplay", function once() {
    v2.removeEventListener("canplay", once);
    if (my !== swapTok || VS.srcFor == null) return abort();
    const t = videoTarget(); v2.currentTime = t ? t.v + 0.15 : mv.currentTime + 0.15;
    v2.addEventListener("seeked", () => {
      if (my !== swapTok) return abort();
      const go = () => {
        v2.classList.add("in");
        setTimeout(() => {
          if (my !== swapTok) return abort();
          const old = mv; mv = v2; mv.id = "mv"; v2.classList.remove("incoming", "in");
          old.pause(); old.removeAttribute("src"); old.load(); old.remove();
          VS.srcFor = url; VS.ready = true; if (mv.videoWidth) VS.aspect = mv.videoWidth / mv.videoHeight;
          toast(`Video sharpened to ${VS.status.h || "HD"}p`);
        }, 520);
      };
      if (S.playing) v2.play().then(go).catch(go); else go();
    }, { once: true });
  });
  setTimeout(() => { if (my === swapTok && v2.parentNode && v2.classList.contains("incoming") && !v2.classList.contains("in")) abort(); }, 20000);
}
document.addEventListener("visibilitychange", () => { ensureSrc(); if (!pageVisible()) mv.pause(); });

/* ================================================================ sync loop (runs every frame while the picture is in use) */
function syncStep(now) {
  const tgt = videoTarget(), loose = (mode() === "ambient" || VS.forceLoose === VS.key) && !tgt && VS.syncState === "unsynced";
  const showable = VS.ready && (tgt || loose);
  VS.wantVisible = !!showable;
  if (!VS.ready) return;
  if (!tgt) {                                         // unmapped: hold (or drift freely, blurred, in ambient)
    if (loose && S.playing) { if (mv.paused) mv.play().catch(() => {}); mv.playbackRate = 1; }
    else if (!mv.paused) mv.pause();
    return;
  }
  const v = clamp(tgt.v, 0, (mv.duration || 1e9) - 0.05), drift = mv.currentTime - v;
  if (!S.playing || E.waiting) {
    if (!mv.paused) mv.pause();
    if (Math.abs(drift) > 0.05 && !mv.seeking && now - VS.lastSeek > 150) { mv.currentTime = v; VS.lastSeek = now; }
    return;
  }
  if (Math.abs(drift) > 0.3) {                        // a seek, a song-structure jump, or startup
    if (!mv.seeking && now - VS.lastSeek > 300) { mv.currentTime = v + 0.06; VS.lastSeek = now; }
    if (mv.playbackRate !== tgt.r) mv.playbackRate = tgt.r;
  } else {                                           // small drift: steer the rate instead of jumping
    // currentTime is quantized to presented frames, so ignore errors under ~a frame (deadband)
    const e = Math.abs(drift) < 0.03 ? 0 : drift - Math.sign(drift) * 0.03;
    const r = tgt.r * (1 + clamp(-e * 1.5, -0.06, 0.06));
    if (Math.abs(mv.playbackRate - r) > 0.004) mv.playbackRate = r;
  }
  if (mv.paused) mv.play().catch(() => {});
}

/* ================================================================ presentation: one video element, animated between modes */
const G = { x: 0, y: 0, w: 0, h: 0, r: 0, o: 0, vx: 0, vy: 0, vw: 0, vh: 0, vr: 0, vo: 0, init: false };
function springTo(k, target, stiff = 0.16, damp = 0.74) {
  const vk = "v" + k; G[vk] = ((G[vk] || 0) + (target - G[k]) * stiff) * damp; G[k] += G[vk];
}
const fitRect = (box, aspect, cover) => {
  let w = box.w, h = w / aspect;
  if (cover ? h < box.h : h > box.h) { h = box.h; w = h * aspect; }
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
};
function inspectorBox() {
  const d = $("#dcov"), showingNow = S.sel && S.cur && S.sel.t.key === S.cur.key && body.classList.contains("has-sel");
  if (!d || !showingNow) return null;
  const r = d.getBoundingClientRect(), inner = $("#detailInner").getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height, clip: inner };
}
function layout(now) {
  const m = mode(), vw = innerWidth, vh = innerHeight, a = activeAspect();
  let box, cover = true, radius = 0, alpha = VS.wantVisible ? 1 : 0, clip = null;
  if (m === "inspector") {
    const ib = inspectorBox();
    sizeInspector(ib && VS.wantVisible ? a : 1);
    if (ib) { box = ib; clip = ib.clip; radius = 6; } else { box = { x: vw - 300, y: 120, w: 280, h: 280 / a }; alpha = 0; }
  } else if (m === "ambient") box = { x: 0, y: 0, w: vw, h: vh };
  else if (m === "cinema") { box = { x: 0, y: 0, w: vw, h: vh }; cover = false; }
  else if (m === "performance") box = { x: 0, y: 0, w: vw, h: vh };
  else { const ib = inspectorBox(); box = ib || { x: vw / 2 - 150, y: vh / 2 - 84, w: 300, h: 168 }; alpha = 0; radius = 6; }
  if (m !== "inspector") sizeInspector(1);
  const fr = m === "inspector" || m === "artwork" ? box : fitRect(box, a, cover);
  if (!G.init) { Object.assign(G, { x: fr.x, y: fr.y, w: fr.w, h: fr.h, r: radius, o: 0, init: true }); }
  const st = S.motion === 0 ? 1 : 0.16;
  springTo("x", fr.x, st); springTo("y", fr.y, st); springTo("w", fr.w, st); springTo("h", fr.h, st); springTo("r", radius, st);
  G.o += (alpha - G.o) * (S.motion === 0 ? 1 : 0.12);
  frame.style.cssText = `left:${G.x.toFixed(1)}px;top:${G.y.toFixed(1)}px;width:${Math.max(1, G.w).toFixed(1)}px;height:${Math.max(1, G.h).toFixed(1)}px;border-radius:${G.r.toFixed(1)}px;opacity:${G.o.toFixed(3)}`
    + (clip ? `;clip-path:inset(${Math.max(0, clip.top - G.y).toFixed(1)}px ${Math.max(0, G.x + G.w - clip.right).toFixed(1)}px ${Math.max(0, G.y + G.h - clip.bottom).toFixed(1)}px ${Math.max(0, clip.left - G.x).toFixed(1)}px round ${G.r.toFixed(1)}px)` : "");
  // the glow (ambilight) behind the picture
  const gs = m === "inspector" ? 1.32 : m === "cinema" ? 1 : 0;
  if (gs) {
    const gw = m === "cinema" ? vw : G.w * gs, gh = m === "cinema" ? vh : G.h * gs * 1.1;
    glow.style.cssText = `left:${(m === "cinema" ? 0 : G.x - (gw - G.w) / 2).toFixed(1)}px;top:${(m === "cinema" ? 0 : G.y - (gh - G.h) / 2).toFixed(1)}px;width:${gw.toFixed(1)}px;height:${gh.toFixed(1)}px;opacity:${(G.o * (m === "cinema" ? 0.9 : 0.75 * themeAmt())).toFixed(3)}`;
  } else glow.style.opacity = "0";
  body.classList.toggle("v-live", m === "inspector" && G.o > 0.6);
  frame.classList.toggle("loose", VS.syncState === "unsynced" && (mode() === "ambient" || VS.forceLoose === VS.key));
  // nothing showable in a full-screen mode: fall back to the artwork, never a black screen
  const artOn = (m === "cinema" || m === "performance") && G.o < 0.5;
  body.classList.toggle("v-art", artOn);
}
function activeAspect() {
  const [t, r, b, l] = VS.crop; const w = 1 - l - r, h = 1 - t - b;
  return clamp(VS.aspect * (w / (h || 1)), 0.5, 3);
}
let lastInspAspect = 0;
function sizeInspector(aspect) {
  const d = $("#dcov"); if (!d) return;
  const want = Math.abs(aspect - 1) < 0.01 ? "" : `${(1 / aspect * 100).toFixed(2)}%`;
  if (lastInspAspect === aspect && d.dataset.vh === want) return;
  lastInspAspect = aspect; d.dataset.vh = want;
  d.style.aspectRatio = want ? `${aspect}` : "";
}

/* ================================================================ video-derived color: smoothing, scene cuts, spatial light */
const toLin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const fromLin = c => Math.round(255 * clamp(c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055, 0, 1));
function rgb2oklab([r, g, b]) {
  r = toLin(r); g = toLin(g); b = toLin(b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function oklab2hex([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const r = fromLin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), g = fromLin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), b = fromLin(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
  return "#" + [r, g, b].map(x => x.toString(16).padStart(2, "0")).join("");
}
const withLC = (lab, L, Cmax, Cmin = 0) => { const C = Math.hypot(lab[1], lab[2]) || 1e-6, c2 = clamp(C, Cmin, Cmax); return [L, lab[1] / C * c2, lab[2] / C * c2]; };
const relLum = hex => { const v = [1, 3, 5].map(i => toLin(parseInt(hex.slice(i, i + 2), 16))); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
const contrast = (a, b) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const SC = document.createElement("canvas"); SC.width = 64; SC.height = 36; const sx = SC.getContext("2d", { willReadFrequently: true });
const TH = { last: 0, prevLuma: null, cutUntil: 0, cur: null, regions: null, owns: false, album: null, releaseAt: 0 };
const themeAmt = () => clamp((P().vtheme ?? 70) / 100, 0, 1);
V.albumPalette = p => { TH.album = p; };
V.ownsTheme = () => TH.owns;
function sampleFrame(now) {
  if (now - TH.last < (S.motion === 0 ? 400 : 110) || mv.readyState < 2 || !VS.wantVisible) return;
  const dt = (now - TH.last) / 1000; TH.last = now;
  sx.drawImage(mv, 0, 0, 64, 36);
  let d; try { d = sx.getImageData(0, 0, 64, 36).data; } catch (e) { return; }
  // black-bar detection (letterboxed / pillarboxed videos)
  const rowL = y => { let s = 0; for (let x = 0; x < 64; x++) { const i = (y * 64 + x) * 4; s += d[i] + d[i + 1] + d[i + 2]; } return s / 192; };
  const colL = x => { let s = 0; for (let y = 0; y < 36; y++) { const i = (y * 64 + x) * 4; s += d[i] + d[i + 1] + d[i + 2]; } return s / 108; };
  let top = 0, bot = 0, lef = 0, rig = 0;
  while (top < 12 && rowL(top) < 14) top++; while (bot < 12 && rowL(35 - bot) < 14) bot++;
  while (lef < 20 && colL(lef) < 14) lef++; while (rig < 20 && colL(63 - rig) < 14) rig++;
  const avgL = (rowL(18) + colL(32)) / 2;
  if (avgL > 25) { const nc = [top ? (top + 0.6) / 36 : 0, rig ? (rig + 0.6) / 64 : 0, bot ? (bot + 0.6) / 36 : 0, lef ? (lef + 0.6) / 64 : 0].map(v => +v.toFixed(3)); if (nc.some((v, i) => Math.abs(v - VS.crop[i]) > 0.02)) { VS.crop = nc; applyCrop(); } }
  // regions (3×3) + global, over the active picture only
  const reg = Array.from({ length: 9 }, () => [0, 0, 0, 0]); let luma = new Float32Array(16 * 9), li = 0;
  const x0 = lef, x1 = 64 - rig, y0 = top, y1 = 36 - bot;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * 64 + x) * 4, rx = Math.min(2, Math.floor((x - x0) / ((x1 - x0) / 3))), ry = Math.min(2, Math.floor((y - y0) / ((y1 - y0) / 3))), R = reg[ry * 3 + rx];
    const sat = Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]), w = 1 + sat / 64;
    R[0] += d[i] * w; R[1] += d[i + 1] * w; R[2] += d[i + 2] * w; R[3] += w;
  }
  for (let y = 0; y < 36; y += 4) for (let x = 0; x < 64; x += 4) { const i = (y * 64 + x) * 4; luma[li++] = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; }
  // scene-cut detection: big frame-to-frame change → move fast for a moment, then settle
  if (TH.prevLuma) { let diff = 0; for (let k = 0; k < li; k++) diff += Math.abs(luma[k] - TH.prevLuma[k]); diff /= li * 255; if (diff > 0.16) TH.cutUntil = now + 450; }
  TH.prevLuma = luma;
  const labs = reg.map(R => R[3] ? rgb2oklab([R[0] / R[3], R[1] / R[3], R[2] / R[3]]) : [0, 0, 0]);
  const motion = M(), tau = now < TH.cutUntil ? 0.28 : 1.4 + (1 - motion) * 2.5, k = 1 - Math.exp(-dt / tau);
  if (!TH.regions) TH.regions = labs.map(x => x.slice());
  else TH.regions.forEach((c, i) => { for (let j = 0; j < 3; j++) c[j] += (labs[i][j] - c[j]) * k; });
  // glow canvas (cheap: tiny frame, softened, scaled up by the compositor)
  gx.filter = "blur(1.2px) saturate(1.25)"; gx.drawImage(SC, lef, top, Math.max(1, 64 - lef - rig), Math.max(1, 36 - top - bot), 0, 0, 48, 27);
  applyTheme();
}
function applyCrop() {
  const [t, r, b, l] = VS.crop;
  if (CSS.supports("object-view-box", "inset(0% 0% 0% 0%)")) mv.style.objectViewBox = `inset(${(t * 100).toFixed(1)}% ${(r * 100).toFixed(1)}% ${(b * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%)`;
}
function applyTheme() {
  const amt = themeAmt(), R = TH.regions; if (!R || !amt) { releaseTheme(); return; }
  // global = saturation-weighted mean of regions; accent = most chromatic region, lifted for contrast
  const g = [0, 0, 0]; R.forEach(c => { for (let j = 0; j < 3; j++) g[j] += c[j] / 9; });
  const chroma = c => Math.hypot(c[1], c[2]);
  const acc = R.slice().sort((a, b) => chroma(b) * (0.4 + b[0]) - chroma(a) * (0.4 + a[0]))[0];
  let bg = oklab2hex(withLC(g, 0.17, 0.05)), bg2 = oklab2hex(withLC(g, 0.215, 0.06)), surface = oklab2hex(withLC(g, 0.2, 0.045));
  let accent = oklab2hex(withLC(acc, clamp(acc[0], 0.7, 0.82), 0.17, 0.08));
  for (let i = 0; i < 6 && contrast(accent, bg) < 4.5; i++) accent = oklab2hex(withLC(rgb2oklab(hexRGB(accent)), Math.min(0.92, rgb2oklab(hexRGB(accent))[0] + 0.05), 0.17, 0.06));
  const al = TH.album || {};
  const mix = (a, b) => a && b ? mixHex(a, b, amt) : (b || a);
  setVars({ bg: mix(al.bg, bg), bg2: mix(al.bg2, bg2), surface: mix(al.surface, surface), accent: mix(al.accent, accent), onAccent: oklab2hex(withLC(rgb2oklab(hexRGB(accent)), 0.18, 0.04)) });
  // spatial light: corners and sides take their own region's color
  const L = (i, a) => { const c = R[i]; const h = oklab2hex(withLC(c, clamp(c[0] * 0.9 + 0.15, 0.35, 0.7), 0.16)); return hexA(h, a); };
  const li = amt * (mode() === "ambient" || mode() === "cinema" || mode() === "performance" ? 0 : 0.55);
  const vl = $("#vlights").style;
  vl.setProperty("--ltl", L(0, li)); vl.setProperty("--ltr", L(2, li)); vl.setProperty("--lbl", L(6, li)); vl.setProperty("--lbr", L(8, li)); vl.setProperty("--llt", L(3, li * 0.7)); vl.setProperty("--lrt", L(5, li * 0.7));
  TH.owns = true; TH.releaseAt = 0;
}
const hexRGB = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const hexA = (h, a) => { const [r, g, b] = hexRGB(h); return `rgba(${r},${g},${b},${a.toFixed(3)})`; };
const mixHex = (a, b, t) => oklab2hex(rgb2oklab(hexRGB(a)).map((v, i) => v + (rgb2oklab(hexRGB(b))[i] - v) * t));
function setVars(p) {
  root.classList.add("live-theme");
  root.style.setProperty("--bg", p.bg); root.style.setProperty("--bg2", p.bg2); root.style.setProperty("--surface", p.surface);
  root.style.setProperty("--accent", p.accent); root.style.setProperty("--on-accent", p.onAccent);
  VIZC = [p.accent, mixHex(p.accent, "#ffffff", 0.45), "#f3efe8"];
}
function releaseTheme() {
  if (!TH.owns) return;
  TH.owns = false; root.classList.remove("live-theme");
  const vl = $("#vlights").style; ["--ltl", "--ltr", "--lbl", "--lbr", "--llt", "--lrt"].forEach(k => vl.setProperty(k, "transparent"));
  if (TH.album) { const p = TH.album; root.style.setProperty("--bg", p.bg); root.style.setProperty("--bg2", p.bg2); root.style.setProperty("--surface", p.surface); root.style.setProperty("--accent", p.accent); root.style.setProperty("--on-accent", p.onAccent); VIZC = [p.accent, p.accent2, "#f3efe8"]; }
}

/* ================================================================ performance mode: video + synced lyrics + visualizer */
function parseLRC(txt) {
  const out = [];
  for (const line of (txt || "").split("\n")) {
    const tags = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)], text = line.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of tags) out.push({ t: +m[1] * 60 + +m[2], text });
  }
  return out.sort((a, b) => a.t - b.t);
}
async function loadPerfLyrics(t, tok) {
  if (VS.lyrKey === t.key) return;
  VS.lyrKey = t.key; VS.lyr = null; VS.lyrIdx = -2;
  const r = await getLyrics(t);
  if (tok !== VS.tok) return;
  VS.lyr = r.synced ? parseLRC(r.synced) : null;
  VS.lyrPlain = r.plain || "";
  VS.lyrIdx = -2; renderLyricLines(-1, true);
  $("#vperf").classList.toggle("nolyr", !VS.lyr && !VS.lyrPlain);
  VS.lyrRaw = { key: t.key, r }; VS.lyrAligned = null; VS.lyrBusy = 0;
  refineLyrics(tok);
}
/* line + word timings from the vocals (cached once per song + recording) */
async function refineLyrics(tok) {
  const raw = VS.lyrRaw, m = masterInfo();
  // the lyrics must belong to the song that's playing (they arrive separately from its audio)
  if (!raw || raw.key !== VS.key || !m || VS.lyrAligned === m.rev + "|" + raw.key || VS.lyrBusy === raw) return;
  const r = raw.r;
  const lines = r.synced ? parseLRC(r.synced).map(l => ({ t: l.t, text: l.text })) : (r.plain || "").split("\n").map(x => x.trim()).filter(Boolean).map(text => ({ t: null, text }));
  if (!lines.length) return;
  VS.lyrBusy = raw;
  try {
    const res = await VOC.alignLyrics({ key: raw.key, arev: m.rev, buf: m.buf, lines, mode: r.synced ? "lrc" : "plain", lrcDur: r.duration || 0 });
    if (tok !== VS.tok || !res || VS.lyrRaw !== raw || raw.key !== VS.key) return;     // a newer song or newer lyrics won
    VS.lyrAligned = m.rev + "|" + raw.key;
    if (!res.usable) return;
    VS.lyr = res.lines.filter(l => l.t != null).map(l => ({ t: l.t, text: l.text, words: l.words, conf: l.conf, src: l.src }));
    VS.lyrInfo = res; VS.lyrIdx = -2; renderLyricLines(-1, true);
    $("#vperf").classList.remove("nolyr");
    const n = VS.lyr.filter(l => l.src === "vocal").length;
    if (mode() === "performance" && n) toast(r.synced ? `Lyrics lined up with the vocals (${n} of ${VS.lyr.length} lines)` : `Synced the lyrics to the vocals (${n} lines)`);
  } catch (e) { /* keep LRCLIB timing */ }
  finally { if (VS.lyrBusy === raw) VS.lyrBusy = 0; }
}
function setPerfTitle(t) {
  const el = $("#ptitle"); if (!t) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="pt">${t.title.split(/(\s+)/).map((w, k) => /^\s+$/.test(w) ? w : `<span class="w" style="--i:${k >> 1}">${esc(w)}</span>`).join("")}</div><div class="pa">${esc(t.artist)}</div>`;
}
function lyricIndex(t) { const L = VS.lyr; if (!L) return -1; let lo = 0, hi = L.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (L[m].t <= t) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; }
function renderLyricLines(i, force) {
  const box = $("#plyr"); if (!box) return;
  if (!VS.lyr) {
    box.innerHTML = VS.lyrPlain ? `<div class="pl-plain">${esc(VS.lyrPlain.split("\n").slice(0, 8).join("\n"))}</div>` : "";
    return;
  }
  if (i === VS.lyrIdx && !force) return;
  VS.lyrIdx = i;
  const L = VS.lyr, line = k => (L[k] && L[k].text) || (L[k] ? "♪" : "");
  box.innerHTML = `<div class="pl prev">${esc(line(i - 1))}</div>
    <div class="pl cur" id="plCur">${(line(i) || " ").split(/(\s+)/).map((w, k) => /^\s+$/.test(w) ? w : `<span class="w${/\p{L}/u.test(w) ? "" : " nx"}" style="--i:${k >> 1}">${esc(w)}</span>`).join("")}</div>
    <div class="pl next">${esc(line(i + 1))}</div><div class="pl next2">${esc(line(i + 2))}</div>`;
}
const pcv = $("#vperfCv"), pcx = pcv.getContext("2d");
function drawPerf(now) {
  const st = songTime();
  const T = st && st.kind === "full" ? st.t + lyrOff() : null;
  if (T != null && VS.lyr) {
    const i = lyricIndex(T + 0.15); renderLyricLines(i);
    const L = VS.lyr, cur = $("#plCur");
    if (cur && L[i]) {
      const ws = [...cur.querySelectorAll(".w")], timed = ws.filter(w => !w.classList.contains("nx"));
      const W = L[i].words;
      if (W && W.length === timed.length) {
        // word times from the vocals. Numbers and symbols ("310", "&") have no syllables for the
        // aligner to hear, so they light halfway between the sung words around them.
        let k = 0;
        ws.forEach(w => {
          if (!w.classList.contains("nx")) { w.classList.toggle("on", W[k] <= T + 0.05); k++; return; }
          const a = k ? W[k - 1] : L[i].t, b = k < W.length ? W[k] : a + 0.6;
          w.classList.toggle("on", T + 0.05 >= a + (b - a) * 0.5);
        });
      } else {
        const t0 = L[i].t, t1 = L[i + 1] ? L[i + 1].t : t0 + 4, p = clamp((T - t0) / Math.max(0.3, Math.min(t1 - t0, 8) * 0.85), 0, 1), lit = Math.ceil(p * ws.length);
        ws.forEach((w, k) => w.classList.toggle("on", k < lit));
      }
    }
  }
  const d = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  if (pcv.width !== Math.round(W * d)) { pcv.width = Math.round(W * d); pcv.height = Math.round(H * d); }
  pcx.setTransform(d, 0, 0, d, 0, 0); pcx.clearRect(0, 0, W, H);
  if (!AU.freq) return;
  const n = 120, base = H - 4, c1 = VIZC[0];
  pcx.globalCompositeOperation = "lighter";
  for (let i = 0; i < n; i++) {
    const bin = Math.floor(Math.pow(i / n, 1.7) * 380) + 2, v = S.playing ? AU.freq[bin] / 255 : 0.02, h = 4 + v * H * 0.22;
    pcx.fillStyle = withAlpha(c1, 0.18 + v * 0.55); pcx.fillRect(i * W / n + 1, base - h, W / n - 2, h);
  }
  const b = AU.beat * M();
  if (b > 0.05) { const g = pcx.createRadialGradient(W / 2, H, 0, W / 2, H, H * 0.9); g.addColorStop(0, withAlpha(c1, 0.22 * b)); g.addColorStop(1, "rgba(0,0,0,0)"); pcx.fillStyle = g; pcx.fillRect(0, 0, W, H); }
  pcx.globalCompositeOperation = "source-over";
}

/* manual lyric offset, per song (for the cases the vocal aligner won't decide) */
const lyrOff = () => ((P().lyrOff || {})[VS.key] || 0);
function nudgeLyrics(d) {
  if (!VS.key) return;
  const m = P().lyrOff = P().lyrOff || {}, v = Math.round(((m[VS.key] || 0) - d) * 10) / 10;   // "earlier" shows lines sooner
  if (Math.abs(v) < 0.05) delete m[VS.key]; else m[VS.key] = Math.max(-60, Math.min(60, v));
  const ks = Object.keys(m); if (ks.length > 500) delete m[ks[0]];
  save(); VS.lyrIdx = -2; showLyrOff(true);
}
function showLyrOff(pulse) {
  const v = lyrOff(), el = $("#lOff"); if (!el) return;
  el.textContent = `lyrics ${v > 0 ? "−" : v < 0 ? "+" : ""}${Math.abs(v).toFixed(Math.abs(v) % 1 ? 1 : 0)} s`;
  if (pulse) el.animate([{ transform: "scale(1.25)" }, { transform: "none" }], { duration: 300, easing: SPR.easing });
}
$("#lEarlier").onclick = e => nudgeLyrics(e.shiftKey ? -5 : -0.5);
$("#lLater").onclick = e => nudgeLyrics(e.shiftKey ? 5 : 0.5);
addEventListener("keydown", e => {
  if (mode() !== "performance" || /INPUT|TEXTAREA/.test(document.activeElement.tagName) || e.metaKey || e.ctrlKey) return;
  if (e.code === "BracketLeft") { e.preventDefault(); nudgeLyrics(e.shiftKey ? -5 : -0.5); poke(); }
  else if (e.code === "BracketRight") { e.preventDefault(); nudgeLyrics(e.shiftKey ? 5 : 0.5); poke(); }
});

/* ================================================================ cinema / performance controls */
let idleT = 0;
function poke() {
  const c = $("#vctl"); c.classList.remove("idle"); body.classList.remove("v-idle");
  clearTimeout(idleT); idleT = setTimeout(() => { c.classList.add("idle"); body.classList.add("v-idle"); }, 2600);
}
["pointermove", "pointerdown", "keydown"].forEach(ev => addEventListener(ev, () => { if (isFull()) poke(); }, { passive: true }));
const isFull = () => mode() === "cinema" || mode() === "performance";
$("#vPlay").onclick = () => togglePlay();
$("#vPrev").onclick = () => prev(); $("#vNext").onclick = () => next();
$("#vExit").onclick = () => setMode(P().videoLastWindowed || "inspector");
$("#vFs").onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {}); };
$("#vEarlier").onclick = () => nudge(-40); $("#vLater").onclick = () => nudge(40);
$("#vScrub").addEventListener("pointerdown", e => {
  const el = e.currentTarget, go = ev => { const r = el.getBoundingClientRect(); if (E.dur) E.seek(clamp((ev.clientX - r.left) / r.width, 0, 1) * E.dur); };
  go(e); el.setPointerCapture(e.pointerId); el.onpointermove = ev => ev.buttons && go(ev); el.onpointerup = () => (el.onpointermove = null);
});
let nudgeT = 0;
function nudge(ms) {
  VS.offsetMs = clamp(VS.offsetMs + ms, -3000, 3000);
  $("#vOff").textContent = `${VS.offsetMs > 0 ? "+" : ""}${VS.offsetMs} ms`;
  $("#vOff").animate([{ transform: "scale(1.25)" }, { transform: "none" }], { duration: 300, easing: SPR.easing });
  clearTimeout(nudgeT); const k = VS.key;
  nudgeT = setTimeout(() => post("video/offset", { key: k, offsetMs: VS.offsetMs }).catch(() => {}), 600);
  renderMenu();
}
function drawControls() {
  const c = $("#vctl"); if (!isFull()) return;
  const t = S.cur; if (!t) return;
  if ($("#vT").textContent !== t.title) { $("#vT").textContent = t.title; $("#vA").textContent = t.artist; }
  const p = E.dur ? E.pos() / E.dur : 0; $("#vFill").style.width = (p * 100).toFixed(2) + "%";
  roll($("#vCur"), fmt(E.pos())); roll($("#vDur"), fmt(E.dur));
  // only when it changes: replacing the icon every frame removed the element under your finger
  // mid-press, and WebKit then drops the click (pause "worked sometimes")
  const vp = $("#vPlay"), want = S.playing ? "pause" : "play";
  if (vp.dataset.s !== want) { vp.dataset.s = want; vp.innerHTML = S.playing ? IC.pause : IC.play; }
  const src = VS.status && VS.status.video ? VS.status.video.title : "";
  if ($("#vsrc").textContent !== src) $("#vsrc").textContent = src;
  void c;
}
function drawSegs() {
  const box = $("#vSegs"); if (!box) return;
  const m = VS.map, F = S.full;
  if (!m || E.kind !== "full" || !E.dur) { box.innerHTML = ""; return; }
  box.innerHTML = m.segments.map(g => `<i style="left:${(g.a0 / E.dur * 100).toFixed(2)}%;width:${(Math.min(g.a1, E.dur) - g.a0) / E.dur * 100}%"></i>`).join("");
  void F;
}

/* ================================================================ modes */
function setMode(m, opts = {}) {
  if (!MODES.includes(m)) return;
  const prevM = mode();
  if (m === prevM && !opts.force) return;
  if (m !== "cinema" && m !== "performance") P().videoLastWindowed = m;
  P().videoMode = m; save();
  MODES.forEach(x => body.classList.toggle("vm-" + x, x === m));
  // leaving Cinema/Performance: take down the full-screen artwork fallback now (the frame loop
  // stops early in Artwork mode, so it would otherwise stay over everything), and leave full screen
  if (!isFull()) { body.classList.remove("v-art", "v-idle"); $("#vctl").classList.add("idle"); }
  if (isFull()) { poke(); drawSegs(); } else if ((document.fullscreenElement || window.RESONANCE_NATIVE) && !opts.keepFs) document.exitFullscreen().catch(() => {});
  if (m === "performance" && S.cur) { loadPerfLyrics(S.cur, VS.tok); refineLyrics(VS.tok); }
  ensureSrc();
  if (m !== "artwork" && VS.status && VS.status.state === "ready" && !VS.map && VS.syncState !== "analyzing") prepareSync(VS.tok);
  if (m === "artwork") { releaseTheme(); TH.regions = null; }
  updateUI();
  if (!opts.silent && prevM !== m) toast(`${MODE_LABEL[m]} mode`);
}
V.setMode = setMode;
V.cycleMode = () => setMode(MODES[(MODES.indexOf(mode()) + 1) % MODES.length]);
V.exitFull = () => { if (isFull()) { setMode(P().videoLastWindowed || "inspector"); return true; } return false; };

/* ================================================================ menu + status UI */
const statusText = () => {
  const st = VS.status, s = st && st.state;
  if (!S.cur) return "Play a song to load its video.";
  if (!st) return "Checking for a video…";
  if (s === "unavailable") return st.msg || "Video downloads unavailable.";
  if (s === "off") return "Automatic video search is off.";
  if (s === "queued") return "Waiting until audio downloads finish…";
  if (s === "searching") return "Looking for the official video…";
  if (s === "downloading" || s === "downloading audio") return `Downloading video ${Math.round(st.pct || 0)}%`;
  if (s === "uncertain") return "No confident match. Pick the right video below.";
  if (s === "none_chosen") return "You chose no video for this song.";
  if (s === "error") return st.msg || "The video couldn't be downloaded.";
  if (s === "ready") {
    const src = st.source === "import" ? "Imported file" : `${st.video ? st.video.channel : ""}`;
    const sy = VS.syncState === "identity" ? "same recording as the audio" : VS.syncState === "analyzing" ? "analysing sync…" : VS.syncState === "synced" ? `synced · ${Math.round((VS.map.coverage || 0) * 100)}% of the song` : VS.syncState === "partial" ? `partly synced · ${Math.round((VS.map.coverage || 0) * 100)}% of the song` : VS.syncState === "unsynced" ? "couldn't sync reliably" : masterInfo() ? "ready" : "syncs once the full track loads";
    const res = st.hq ? ` · sharpening to ${st.hq.target}p ${Math.round(st.hq.pct || 0)}%` : st.h ? ` · ${st.h}p` : "";
    return `${src}${st.conf != null && st.source !== "import" && !st.chosen ? ` · ${Math.round(st.conf * 100)}% match` : ""} · ${sy}${res}`;
  }
  return "";
};
function renderMenu() {
  const box = $("#vmenu"); if (!box.classList.contains("open")) return;
  const st = VS.status || {}, cands = (st.candidates || []).filter(c => !st.video || c.id !== st.video.id).slice(0, 6), m = mode();
  box.innerHTML = `
    <div class="vmh"><b>Music video</b><button class="ib" id="vmClose" aria-label="Close">${IC.x}</button></div>
    <div class="vmstatus">${esc(statusText())}</div>
    <div class="vmmodes">${MODES.map(x => `<button class="vmmode${x === m ? " on" : ""}" data-m="${x}">${IC2[x]}<span>${MODE_LABEL[x]}</span></button>`).join("")}</div>
    <label class="vmrow"><span>Color from video</span><input type="range" min="0" max="100" value="${P().vtheme ?? 70}" id="vmTheme"><output>${P().vtheme ?? 70}%</output></label>
    <label class="vmrow"><span>Ambient dimming</span><input type="range" min="15" max="90" value="${P().vdim ?? 55}" id="vmDim"><output>${P().vdim ?? 55}%</output></label>
    <label class="vmrow"><span>Ambient blur</span><input type="range" min="0" max="30" value="${P().vblur ?? 6}" id="vmBlur"><output>${P().vblur ?? 6}px</output></label>
    <div class="vmrow"><span>Sync</span><div class="vmsync"><button class="rbtn" data-n="-40">−40 ms</button><b id="vmOff">${VS.offsetMs > 0 ? "+" : ""}${VS.offsetMs} ms</b><button class="rbtn" data-n="40">+40 ms</button></div></div>
    <div class="vmacts">
      ${st.state === "ready" && st.source !== "import" && !st.sameSource ? `<button class="rbtn" id="vmResync">Re-analyse sync</button>` : ""}
      ${["none", "uncertain", "error", "none_chosen", "off"].includes(st.state) ? `<button class="rbtn" id="vmFind">Find video</button>` : ""}
      <button class="rbtn" id="vmImport">Import a video file…</button>
      ${st.state !== "none_chosen" ? `<button class="rbtn" id="vmNone">No video for this song</button>` : ""}
      ${st.video && st.video.id !== "import" ? `<a class="rbtn" target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=${esc(st.video.id)}">Open on YouTube</a>` : ""}
    </div>
    ${cands.length ? `<h4>Other candidates</h4>${cands.map(c => `<button class="vmcand" data-id="${esc(c.id)}"><span class="cf" style="--c:${Math.round(c.conf * 100)}%">${Math.round(c.conf * 100)}%</span><span class="ct">${esc(c.title)}</span><span class="cc">${esc(c.channel)} · ${fmt(c.duration)}</span></button>`).join("")}` : ""}
    <p class="vmnote">Videos are kept on this computer for personal playback. The song's own audio always plays; the video is muted.</p>`;
  $("#vmClose").onclick = () => toggleMenu(false);
  box.querySelectorAll(".vmmode").forEach(b => b.onclick = () => setMode(b.dataset.m));
  const rng = (id, key, suf) => { const el = $(id); el.oninput = () => { P()[key] = +el.value; el.nextElementSibling.textContent = el.value + suf; applyAmbientVars(); }; el.onchange = save; };
  rng("#vmTheme", "vtheme", "%"); rng("#vmDim", "vdim", "%"); rng("#vmBlur", "vblur", "px");
  box.querySelectorAll("[data-n]").forEach(b => b.onclick = () => nudge(+b.dataset.n));
  const t = S.cur;
  const start = (extra = {}) => t && post("video/start", { key: t.key, artist: t.artist, title: t.titleShort || t.title, duration: t.duration, ...extra }).then(r => applyStatus(r, VS.tok)).catch(() => {});
  if ($("#vmFind")) $("#vmFind").onclick = () => start({ force: true });
  if ($("#vmResync")) $("#vmResync").onclick = () => { VS.map = null; prepareSync(VS.tok, true); };
  if ($("#vmNone")) $("#vmNone").onclick = () => t && post("video/none", { key: t.key }).then(r => { applyStatus(r, VS.tok); toast("No video for this song"); });
  $("#vmImport").onclick = () => importVideo();
  box.querySelectorAll(".vmcand").forEach(b => b.onclick = () => { start({ videoId: b.dataset.id }); toast("Downloading that video instead"); });
}
function toggleMenu(force) {
  const box = $("#vmenu"), open = force ?? !box.classList.contains("open");
  box.classList.toggle("open", open); if (open) renderMenu();
}
$("#bVideo").onclick = () => toggleMenu();
V.toggleMenu = toggleMenu;
function importVideo() {
  const t = S.cur; if (!t) { toast("Play the song first, then import its video."); return; }
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = "video/mp4,video/webm,video/quicktime,.mkv,.m4v";
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    toast(`Importing ${f.name}…`);
    const r = await fetch(`/api/video/import?key=${enc(t.key)}&name=${enc(f.name)}`, { method: "POST", body: f }).then(x => x.json()).catch(() => null);
    if (!r || r.error) { toast(r && r.error ? r.error : "Import failed"); return; }
    if (S.cur && S.cur.key === t.key) applyStatus(r, VS.tok);
    toast("Video imported. Lining it up with the song…");
    if (mode() === "artwork") setMode("inspector");
  };
  inp.click();
}
function applyAmbientVars() {
  root.style.setProperty("--vdim", ((P().vdim ?? 55) / 100).toFixed(2));
  root.style.setProperty("--vblur", (P().vblur ?? 6) + "px");
}
function updateUI() {
  const dot = $("#vdot"), st = VS.status && VS.status.state;
  dot.className = "vdot " + (st === "ready" ? (VS.syncState === "unsynced" ? "warn" : "ok") : ["queued", "searching", "downloading", "downloading audio"].includes(st) || VS.syncState === "analyzing" ? "busy" : st === "uncertain" ? "warn" : "");
  $("#bVideo").classList.toggle("on", mode() !== "artwork");
  const vm = $("#vctlModes");
  if (vm) vm.innerHTML = MODES.map(x => `<button class="vbtn sm${x === mode() ? " on" : ""}" data-m="${x}" title="${MODE_LABEL[x]}">${IC2[x]}</button>`).join("");
  vm && vm.querySelectorAll("button").forEach(b => b.onclick = () => setMode(b.dataset.m));
  const dv = $("#dVid"); if (dv) dv.textContent = S.sel && S.cur && S.sel.t.key === S.cur.key ? statusText() : "";
  const why = $("#vwhy"), st2 = VS.status, s2 = st2 && st2.state;
  let msg = "", acts = "";
  if (isFull() && !VS.wantVisible) {
    if (s2 === "ready" && VS.syncState === "unsynced" && VS.forceLoose !== VS.key) { msg = "This video is a different recording, so it can't be synced."; acts = `<button data-a="loose">Play it unsynced</button><button data-a="pick">Choose another</button>`; }
    else if (s2 === "ready" && VS.syncState === "analyzing") msg = "Lining the video up with the song…";
    else if (s2 === "ready" && VS.syncState === "partial") msg = "The video doesn't include this part of the song.";
    else if (["queued", "searching", "downloading", "downloading audio"].includes(s2) || (s2 === "ready" && !VS.ready)) msg = statusText();
    else if (s2 === "uncertain") { msg = "No official video found for this song."; acts = `<button data-a="pick">Choose a video</button>`; }
    else if (s2 === "none_chosen" || s2 === "off" || s2 === "unavailable" || s2 === "error") msg = statusText();
  }
  const html = msg ? `<span>${esc(msg)}</span>${acts}` : "";
  if (why.dataset.h !== html) {
    why.dataset.h = html; why.innerHTML = html; why.classList.toggle("on", !!msg);
    why.querySelectorAll("button").forEach(b => b.onclick = () => {
      if (b.dataset.a === "loose") { VS.forceLoose = VS.key; mv.currentTime = 0; updateUI(); }
      else toggleMenu(true);
    });
  }
  const art = VS.track && img(VS.track.coverXL || VS.track.cover);
  if ((art || "") !== ($("#vartImg").dataset.u || "")) {
    $("#vartImg").dataset.u = art || "";
    ["#vartImg", "#vartSharp"].forEach(q => { const im = $(q); im.style.display = art ? "" : "none"; if (art) { im.onerror = () => (im.style.display = "none"); im.src = art; } });
  }
  if (VS.track && $("#vartT").textContent !== VS.track.title) { $("#vartT").textContent = VS.track.title; $("#vartA").textContent = VS.track.artist; }
  $("#vOff").textContent = `${VS.offsetMs > 0 ? "+" : ""}${VS.offsetMs} ms`;
  renderMenu();
}

/* ================================================================ hooks from the main app */
V.track = t => {
  VS.tok++; const tok = VS.tok;
  VS.lyrRaw = null; VS.lyrAligned = null; VS.lyrBusy = 0; VS.lyr = null; VS.lyrPlain = ""; VS.lyrKey = null; VS.lyrIdx = -2;
  VS.key = t.key; VS.track = t; VS.status = null; VS.vid = null; VS.hqWas = false; swapTok++; frame.querySelectorAll("video.incoming").forEach(v => v.remove()); VS.map = null; VS.prevOff = null; VS.syncState = "none"; VS.offsetMs = 0;
  VS.vbuf = null; VS.vbufKey = null; VS.crop = [0, 0, 0, 0]; TH.regions = null; TH.prevLuma = null; VS.wantVisible = false;
  clearTimeout(VS.pollT);
  if (mv.style.objectViewBox) mv.style.objectViewBox = "";
  ensureSrc(); updateUI();
  loadStatus(t, tok);
  renderLyricLines(-1, true);                     // never leave the previous song's lines on screen
  if (mode() === "performance") loadPerfLyrics(t, tok);
  setPerfTitle(t); showLyrOff();
};
V.master = () => {               // full track decoded (or preview aligned): (re)compute sync if needed
  if (mode() === "performance") refineLyrics(VS.tok);
  if (VS.status && VS.status.state === "ready" && (!VS.map || (masterInfo() && VS.map.arev !== masterInfo().rev))) prepareSync(VS.tok);
};
V.playstate = () => { if (!S.playing && !mv.paused) mv.pause(); };
V.detail = t => {
  const dc = $("#dcov"); if (!dc) return;
  if (!$("#dVid")) dc.parentElement.insertAdjacentHTML("afterend", `<div class="dvid" id="dVid"></div>`);
  updateUI(); void t;
};
V.frame = now => {
  const m = mode();
  if (m === "artwork" && G.o < 0.002) { if (TH.owns) releaseTheme(); body.classList.remove("v-art"); return; }
  if (VS.ready) syncStep(now);
  layout(now);
  if (VS.wantVisible && pageVisible()) sampleFrame(now); else if (TH.owns && !VS.wantVisible) { TH.releaseAt = TH.releaseAt || now + 1200; if (now > TH.releaseAt) releaseTheme(); }
  if (m === "performance") drawPerf(now);
  if (isFull()) { drawControls(); if ((VS.uiT = (VS.uiT || 0) + 1) % 20 === 0) updateUI(); }
};
V.ownsTheme = () => TH.owns;
V._dbg = () => ({ lat: E.ctx ? (E.ctx.outputLatency || E.ctx.baseLatency || 0) : 0, mode: mode(), sync: VS.syncState, state: VS.status && VS.status.state, map: VS.map, ready: VS.ready, visible: !!VS.wantVisible, opacity: +G.o.toFixed(2),
  vt: mv.currentTime, vpaused: mv.paused, rate: mv.playbackRate, src: !!VS.srcFor, crop: VS.crop, owns: TH.owns, key: VS.key });
V.boot = () => {
  applyAmbientVars();
  const t = document.createElement("video");
  const can = c => !!(t.canPlayType(c) || (window.MediaSource && MediaSource.isTypeSupported && MediaSource.isTypeSupported(c)));
  post("video/caps", { vp9: can('video/webm; codecs="vp09.00.10.08"') || can('video/webm; codecs="vp9"'), av1: can('video/mp4; codecs="av01.0.08M.08"') }).catch(() => {});
  setMode(mode(), { force: true, silent: true });
};
addEventListener("keydown", e => {
  if (/INPUT|TEXTAREA/.test(document.activeElement.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() === "m") { e.preventDefault(); V.cycleMode(); }
}, true);
addEventListener("pointerdown", e => { const b = $("#vmenu"); if (b.classList.contains("open") && !b.contains(e.target) && !e.target.closest("#bVideo")) toggleMenu(false); });
})();
