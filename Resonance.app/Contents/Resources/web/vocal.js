/* RESONANCE — vocal layer.
   1. Vocal isolation (DSP): vocals are mixed to the center, so keep what's identical in both channels
      (level + phase), keep the harmonic part (drums are percussive), keep the vocal band.
   2. Vocal features at 50 fps: voicing + sung pitch (subharmonic summation), vowel energy,
      fricative hiss, consonant bursts, singing presence, melody pitch class.
   3. Lyric alignment: lyrics → syllables → broad phonetic classes (vowel / fricative / plosive /
      nasal / liquid) aligned to the vocal features with a left-to-right Viterbi pass. With LRCLIB
      timestamps, they're used as priors (after a global offset); without, the whole song is aligned.
   4. Confidence per line; weak lines keep their (offset-corrected) LRCLIB time instead.          */
"use strict";
(() => {
const VOC = window.VOC = {};
const ALGO = 6;

const SRC = `
const FPS=50;let VOCALNESS=null;
function fft(re,im){const n=re.length;for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t;}}
  for(let len=2;len<=n;len<<=1){const a=-2*Math.PI/len,wr=Math.cos(a),wi=Math.sin(a);for(let i=0;i<n;i+=len){let cr=1,ci=0;for(let j=0;j<len/2;j++){const u=i+j,v=u+len/2,tr=re[v]*cr-im[v]*ci,ti=re[v]*ci+im[v]*cr;re[v]=re[u]-tr;im[v]=im[u]-ti;re[u]+=tr;im[u]+=ti;const nr=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=nr;}}}}
function pct(arr,p){const a=Float32Array.from(arr).sort();return a[Math.min(a.length-1,Math.floor(p*a.length))]||0;}
function norm01(x,lo,hi){const a=pct(x,lo),b=pct(x,hi),d=(b-a)||1,o=new Float32Array(x.length);for(let i=0;i<x.length;i++)o[i]=Math.min(1,Math.max(0,(x[i]-a)/d));return o;}

/* ---------- features ---------- */
function features(L,R,sr){
  const N=1024,H=Math.round(sr/FPS),B=N/2,n=Math.max(0,Math.floor((L.length-N)/H));
  const win=new Float32Array(N);for(let i=0;i<N;i++)win[i]=0.5-0.5*Math.cos(2*Math.PI*i/N);
  const C=new Float32Array(n*B);              // center-extracted magnitude
  const lr=new Float32Array(N),li=new Float32Array(N),rr=new Float32Array(N),ri=new Float32Array(N);
  let stereo=0;
  for(let f=0;f<n;f++){const o=f*H;
    for(let k=0;k<N;k++){lr[k]=L[o+k]*win[k];rr[k]=R[o+k]*win[k];li[k]=0;ri[k]=0;}
    fft(lr,li);fft(rr,ri);
    for(let b=1;b<B;b++){const ml=Math.hypot(lr[b],li[b]),mr=Math.hypot(rr[b],ri[b]);
      if(ml+mr<1e-9)continue;
      const psi=2*ml*mr/(ml*ml+mr*mr+1e-12),coh=(lr[b]*rr[b]+li[b]*ri[b])/(ml*mr+1e-12);
      const c=Math.pow(Math.max(0,psi*Math.max(0,coh)),3);
      stereo+=1-psi;
      C[f*B+b]=Math.hypot(lr[b]+rr[b],li[b]+ri[b])*0.5*c;}}
  // harmonic / percussive by min-filters (cheap stand-in for median HPSS)
  const Hm=new Float32Array(n*B),Pm=new Float32Array(n*B),W=3;
  for(let f=0;f<n;f++)for(let b=1;b<B;b++){let h=1e9,p=1e9;
    for(let d=-W;d<=W;d++){const ff=f+d;if(ff>=0&&ff<n){const v=C[ff*B+b];if(v<h)h=v;}const bb=b+d;if(bb>0&&bb<B){const v=C[f*B+bb];if(v<p)p=v;}}
    Hm[f*B+b]=h;Pm[f*B+b]=p;}
  const bin=hz=>Math.round(hz*N/sr);
  const b150=bin(150),b200=bin(200),b3k=bin(3000),b5k=bin(5000),b4k=bin(4000),b8k=Math.min(B-1,bin(7800));
  const ev=new Float32Array(n),ef=new Float32Array(n),sal=new Float32Array(n),f0=new Float32Array(n),tot=new Float32Array(n);
  const spec=new Float32Array(B);
  // f0 candidates: 80–900 Hz in half-semitone steps
  const cands=[];for(let m=0;;m++){const hz=80*Math.pow(2,m/24);if(hz>900)break;cands.push(hz);}
  for(let f=0;f<n;f++){
    let e=0,fr=0,t=0;
    for(let b=1;b<B;b++){const c=C[f*B+b],h=Hm[f*B+b],p=Pm[f*B+b],hm=h*h/(h*h+p*p+1e-12);
      const v=b>=b150&&b<=b5k?c*hm:0;spec[b]=Math.log(1+40*v);
      if(b>=b200&&b<=b3k)e+=v*v;
      if(b>=b4k&&b<=b8k)fr+=(c*(1-hm))**2;
      t+=c*c;}
    ev[f]=Math.log(1e-9+e);ef[f]=Math.log(1e-9+fr);tot[f]=t;
    // subharmonic summation on the vocal harmonic spectrum
    let best=0,bh=0,sum=0;for(let b=b150;b<=b5k;b++)sum+=spec[b];
    const ssum=hz=>{let s=0,w=1;for(let h=1;h<=8;h++){const x=hz*h*N/sr;if(x>=b5k)break;const i=Math.floor(x),a=x-i;s+=w*Math.max(spec[i]*(1-a)+spec[i+1]*a,Math.max(spec[i-1]||0,spec[i+2]||0)*0.6);w*=0.84;}return s;};
    for(const hz of cands){const s=ssum(hz);if(s>best){best=s;bh=hz;}}
    // refine to 1/16 semitone with exact (non-max) interpolation so pitch wobble is measurable
    if(bh){let fb=bh,fs=-1;for(let k=-8;k<=8;k++){const hz=bh*Math.pow(2,k/192);let s=0,w=1;for(let h=1;h<=10;h++){const x=hz*h*N/sr;if(x>=b5k)break;const i=Math.floor(x),a=x-i;s+=w*(spec[i]*(1-a)+spec[i+1]*a);w*=0.84;}if(s>fs){fs=s;fb=hz;}}bh=fb;}
    sal[f]=sum>0?best/(Math.sqrt(sum)*3+1e-6):0;f0[f]=bh;}
  // normalize per song
  const efs=new Float32Array(n);for(let f=0;f<n;f++)efs[f]=Math.min(ef[f],f>0?ef[f-1]:ef[f],f+1<n?ef[f+1]:ef[f]);   // sustained hiss: s/sh/f last 60 ms+, hi-hats don't
  // relative to the local noise floor (cymbals, room, reverb): only hiss that rises above the band counts
  {const Wn=38,flo=new Float32Array(n);for(let f=0;f<n;f++){let m=1e9;for(let d=-Wn;d<=Wn;d+=2){const g=f+d;if(g>=0&&g<n&&efs[g]<m)m=efs[g];}flo[f]=m;}
   const fl2=new Float32Array(n);for(let f=0;f<n;f++){let s2=0,c=0;for(let d=-10;d<=10;d++){const g=f+d;if(g>=0&&g<n){s2+=flo[g];c++;}}fl2[f]=s2/c;}
   for(let f=0;f<n;f++)efs[f]=Math.max(0,efs[f]-fl2[f]-0.5);}
  const e01=norm01(ev,0.15,0.97),f01=norm01(efs,0.55,0.995),v01=norm01(sal,0.25,0.95);
  // what makes it a voice: pitch that wobbles (vibrato, scoops, glides) on notes that are held.
  // Pianos, guitars and synths in the middle of the mix are harmonic too, but their pitch is steady
  // and their notes decay right after the attack.
  {const cents=new Float32Array(n);for(let f=0;f<n;f++)cents[f]=f0[f]>0?1200*Math.log2(f0[f]/100):0;
   const wob=new Float32Array(n),hold=new Float32Array(n),K=6;
   for(let f=0;f<n;f++){if(v01[f]<0.3){continue;}
     let s=0,s2=0,c=0;for(let d=-K;d<=K;d++){const g=f+d;if(g<0||g>=n||v01[g]<0.3)continue;const x=cents[g]-cents[f];if(Math.abs(x)>120)continue;s+=x;s2+=x*x;c++;}
     if(c>=5){const m=s/c,sd=Math.sqrt(Math.max(0,s2/c-m*m));wob[f]=Math.min(1,Math.max(0,(sd-4)/12));}
     // held: harmonic energy 120 ms later hasn't collapsed (a struck note loses ~1+ log-units by then)
     const g=Math.min(n-1,f+6);hold[f]=Math.min(1,Math.max(0,1+(ev[g]-ev[f])/1.2));}
   const vocal=new Float32Array(n);for(let f=0;f<n;f++){let m=0;for(let d=-8;d<=8;d++){const g=f+d;if(g>=0&&g<n&&wob[g]>m)m=wob[g];}vocal[f]=m*(0.5+0.5*hold[f]);}
   for(let f=0;f<n;f++)v01[f]*=0.22+0.78*vocal[f];
   VOCALNESS=vocal;}
  const on=new Float32Array(n);for(let f=2;f<n;f++)on[f]=Math.max(0,e01[f]-Math.min(e01[f-1],e01[f-2]));
  const o01=norm01(on,0.5,0.995);
  // singing presence: voiced + energetic, smoothed (~200 ms), with hysteresis
  const pres=new Float32Array(n);let st=0;
  for(let f=0;f<n;f++){let s=0,c=0;for(let d=-5;d<=5;d++){const ff=f+d;if(ff>=0&&ff<n){s+=v01[ff]*e01[ff];c++;}}const x=s/c;st=st?(x>0.12?1:0):(x>0.22?1:0);pres[f]=0.35*x/0.3+0.65*st;if(pres[f]>1)pres[f]=1;}
  const pc=new Int8Array(n);for(let f=0;f<n;f++)pc[f]=v01[f]>0.45&&e01[f]>0.25?((Math.round(12*Math.log2(f0[f]/261.63))%12)+12)%12:-1;
  let cov=0;for(let f=0;f<n;f++)cov+=pres[f];
  return{fps:FPS,n,v:v01,e:e01,f:f01,o:o01,pres,pc,coverage:n?cov/n:0,stereo:n?stereo/(n*B):0};}

/* ---------- lyrics → phonetic units ---------- */
const VOW=/[aeiouyàáâãäåæèéêëìíîïòóôõöøùúûüýÿœ]/;
const CJK=/[\\u3040-\\u30ff\\u3400-\\u9fff\\uac00-\\ud7af]/;
function consClass(cl){if(!cl)return null;const c=cl.toLowerCase();
  if(/^(sh|ch|th|ph|s|z|f|v|h|x|j|ç|ß)/.test(c))return"F";
  if(/^(c[eiy]|sc)/.test(c))return"F";
  if(/^[pbtdkgcq]/.test(c))return"P";
  if(/^[mnñ]/.test(c))return"N";
  if(/^[lrwy]/.test(c))return"L";
  return"P";}
function syllables(word){
  const w=word.toLowerCase().normalize("NFC");
  if(CJK.test(w))return[...w].filter(ch=>CJK.test(ch)).map(()=>({on:null,coda:null}));
  const letters=w.replace(/[^\\p{L}']/gu,"");if(!letters)return[];
  const parts=[];let i=0,cur="";
  while(i<letters.length){const ch=letters[i];
    if(VOW.test(ch)&&!(ch==="y"&&i===0&&letters.length>1&&VOW.test(letters[1]))){let v="";while(i<letters.length&&VOW.test(letters[i]))v+=letters[i++];parts.push({on:cur,v});cur="";}
    else{cur+=ch;i++;}}
  if(!parts.length)return[{on:null,coda:letters}];
  parts[parts.length-1].coda=cur||null;
  // silent final e ("love", "time"): merge into the previous syllable
  if(parts.length>1){const last=parts[parts.length-1];if(last.v==="e"&&!last.coda&&last.on&&last.on.length===1){parts.pop();parts[parts.length-1].coda=last.on;}}
  // "-ed" after t/d is its own syllable, otherwise silent
  if(parts.length>1){const last=parts[parts.length-1];if(last.v==="e"&&last.coda==="d"&&!/[td]$/.test(last.on||"")){parts.pop();parts[parts.length-1].coda=(last.on||"")+"d";}}
  return parts.map(p=>({on:p.on||null,coda:p.coda||null}));}
const DUR={V:3,F:2,P:1,N:2,L:1,G:1,Q:1};
function buildUnits(lines){
  const units=[{cls:"G",line:-1,word:-1,skip:false}];  // intro
  const words=[];
  lines.forEach((ln,li)=>{
    const ws=ln.text.split(/\\s+/).filter(Boolean);let first=true;
    ws.forEach(wd=>{const syl=syllables(wd);if(!syl.length)return;
      const wi=words.length;words.push({line:li,text:wd});
      if(!first)units.push({cls:"Q",line:li,word:wi,skip:true});     // optional short pause between words
      first=false;
      syl.forEach((s,k)=>{
        const oc=consClass(s.on);if(oc)units.push({cls:oc,line:li,word:wi,skip:true,wstart:k===0});
        units.push({cls:"V",line:li,word:wi,skip:false,wstart:k===0&&!oc,nuc:true});
        const cc=consClass(s.coda);if(cc&&cc!=="L")units.push({cls:cc,line:li,word:wi,skip:true});});});
    units.push({cls:"G",line:li,word:-1,skip:true,gap:true});});         // between lines: any length of no singing
  return{units,words};}

/* ---------- emissions ---------- */
function emissions(F){
  const n=F.n,E={},eps=0.03,cls=["V","F","P","N","L","G","Q"];
  for(const c of cls)E[c]=new Float32Array(n);
  for(let f=0;f<n;f++){const v=F.v[f],e=F.e[f],fr=F.f[f],o=F.o[f],p=F.pres[f];
    const sc={V:Math.log(eps+v*e),N:Math.log(eps+v*(0.3+0.7*(1-e))*0.85),L:Math.log(eps+v*0.7),
      F:Math.log(eps+fr*(1-0.6*v)),P:Math.log(eps+o*0.9),G:Math.log(eps+(1-p)*0.9),Q:Math.log(eps+(1-v*e)*0.6)};
    let mx=-1e9;for(const c of cls)if(sc[c]>mx)mx=sc[c];
    for(const c of cls)E[c][f]=sc[c]-mx;}
  return E;}

/* ---------- global offset (LRC priors vs vocal syllable nuclei) ---------- */
function globalOffset(F,lines,syl,hint){
  const n=F.n,nuc=new Float32Array(n);
  for(let f=1;f<n;f++)nuc[f]=Math.max(0,F.v[f]*F.e[f]-F.v[f-1]*F.e[f-1])+0.25*F.pres[f]*F.v[f];
  const imp=new Float32Array(n);
  lines.forEach((ln,i)=>{if(ln.t==null)return;const k=syl[i]||1,next=lines[i+1]&&lines[i+1].t!=null?lines[i+1].t:ln.t+k*0.35;
    const span=Math.min(next-ln.t,k*0.32)*0.95;for(let j=0;j<k;j++){const f=Math.round((ln.t+span*j/k)*FPS);if(f>=0&&f<n){imp[f]+=1;if(f+1<n)imp[f+1]+=0.5;}}});
  const R=40*FPS;let best=-1e9,bo=0,second=-1e9;const sc=new Float32Array(2*R+1);
  for(let d=-R;d<=R;d++){let s=0;for(let f=0;f<n;f++){if(!imp[f])continue;const g=f+d;if(g>=0&&g<n)s+=imp[f]*nuc[g];}sc[d+R]=s;}
  for(let i=0;i<sc.length;i++)if(sc[i]>best){best=sc[i];bo=i-R;}
  for(let i=0;i<sc.length;i++)if(Math.abs(i-R-bo)>FPS*0.6&&sc[i]>second)second=sc[i];
  const peaks=[];const idx=[...sc.keys()].sort((a,b)=>sc[b]-sc[a]);
  for(const i of idx){if(peaks.every(p=>Math.abs(p-(i-R))>FPS*0.8))peaks.push(i-R);if(peaks.length>=4)break;}
  // the recording is longer/shorter than the version LRCLIB timed: an intro of that length is likely
  if(hint&&Math.abs(hint)>1.2&&Math.abs(hint)<40){const h=Math.round(hint*FPS);if(peaks.every(p=>Math.abs(p-h)>FPS*0.8))peaks.push(h);}
  return{offset:bo/FPS,peak:second>0?best/second:2,peaks:peaks.map(p=>p/FPS)};}

/* ---------- Viterbi over expanded states ---------- */
let SCORES=null;
function alignBest(F,lines,mode,hint){SCORES=[];
  const E=emissions(F),{units,words}=buildUnits(lines);
  const sylPerLine=lines.map(()=>0);units.forEach(u=>{if(u.nuc)sylPerLine[u.line]++;});
  const tries=[{off:0,band:Infinity}];
  let g=null;
  if(mode==="lrc"){tries.push({off:0,band:1.8,asIs:true});g=globalOffset(F,lines,sylPerLine,hint);for(const o of g.peaks)if(Math.abs(o)>0.5)tries.push({off:o,band:1.8});}
  let best=null;const results=[];
  for(const t of tries){const r=align(F,lines,E,units,words,sylPerLine,t.off,t.band);
    r.score=r.lines.reduce((s,l)=>s+l.conf,0)/(r.lines.length||1);r.try=t;
    // effective shift of this result relative to the timestamps (for the unconstrained try too)
    const ds=r.lines.map((l,i)=>l.t!=null&&lines[i].t!=null?l.t-lines[i].t:null).filter(x=>x!=null).sort((a,b)=>a-b);
    r.shift=ds.length?ds[ds.length>>1]:t.off;results.push(r);
    SCORES.push([+r.shift.toFixed(2),isFinite(t.band)?t.band:null,+r.score.toFixed(3),+(r.ll*1000).toFixed(1)]);
    if(!best||r.ll>best.ll)best=r;}
  // Decisive or nothing. In dense mixes (a piano under the voice) every placement fits about equally
  // well; then the timestamps are left exactly as they are instead of being moved by noise.
  // Decisive or nothing, judged on the whole-song likelihood (every candidate covers the same frames).
  // Clear singing gives a good absolute fit and one placement that clearly wins; in dense mixes (a
  // piano under the voice) every placement fits about equally badly, and the timestamps stay as they are.
  let rival=-Infinity;
  if(mode==="lrc"){for(const r of results)if(r!==best&&Math.abs(r.shift-best.shift)>1)rival=Math.max(rival,r.ll);}
  best.quality=+(best.ll*1000).toFixed(1);
  best.margin=isFinite(rival)?+((best.ll-rival)*1000).toFixed(1):99;
  best.decisive=best.ll>-0.125&&best.margin>=12;
  if(!best.decisive)best.lines.forEach(l=>{l.conf=Math.min(l.conf,0.2);});
  // LRC: a line's shift from its timestamp should agree with its neighbours' (a consistent local shift
  // is a version difference or a late LRC; one line jumping on its own is a misalignment)
  if(mode==="lrc"){const d=best.lines.map((l,i)=>l.t!=null&&lines[i].t!=null?l.t-lines[i].t:null);
    best.lines.forEach((l,i)=>{if(d[i]==null)return;const nb=[];for(let k=i-2;k<=i+2;k++)if(k!==i&&d[k]!=null)nb.push(d[k]);
      if(nb.length<2)return;nb.sort((a,b)=>a-b);const med=nb[nb.length>>1],a=Math.exp(-(((d[i]-med)/0.8)**2));
      l.conf=+(0.7*l.conf+0.3*a).toFixed(3);l.agree=+a.toFixed(2);});}
  // the offset that matters downstream: how far LRCLIB's times were from where the lines really are
  // many lines agreeing on one shift is strong evidence even when each line is only moderately sure
  if(mode==="lrc"){const d=best.lines.map((l,i)=>l.t!=null&&lines[i].t!=null&&l.conf>0.38?l.t-lines[i].t:null).filter(x=>x!=null).sort((a,b)=>a-b);
    const med=d.length?d[d.length>>1]:0,q1=d.length?d[Math.floor(d.length*0.25)]:0,q3=d.length?d[Math.floor(d.length*0.75)]:0;
    const consistent=best.decisive&&d.length>=3&&d.length>=0.3*lines.length&&q3-q1<1.2;
    best.offset=consistent?med:0;best.peak=consistent?2:0;best.consistent=consistent;}
  best.tries=tries.length;best.scores=SCORES;return best;}
function align(F,lines,E,units,words,sylPerLine,off,band){
  const n=F.n,peak=0;
  // expand units into chained sub-states
  const S=[];units.forEach((u,ui)=>{const d=DUR[u.cls];for(let j=0;j<d;j++)S.push({u:ui,cls:u.cls,self:j===d-1,first:j===0,last:j===d-1});});
  const NS=S.length,first=new Int32Array(units.length),lastS=new Int32Array(units.length);
  S.forEach((s,i)=>{if(s.first)first[s.u]=i;if(s.last)lastS[s.u]=i;});
  // allowed frame window per state (LRC band)
  const lo=new Int32Array(NS),hi=new Int32Array(NS).fill(n-1);
  if(isFinite(band)){
    const pri=lines.map(l=>l.t==null?null:l.t+off);
    for(let i=0;i<NS;i++){const li=units[S[i].u].line;if(li<0){hi[i]=pri[0]!=null?Math.round((pri[0]+band)*FPS):n-1;continue;}
      const a=pri[li],b=li+1<lines.length&&pri[li+1]!=null?pri[li+1]:(a!=null?a+12:null);
      if(a!=null)lo[i]=Math.max(0,Math.round((a-band)*FPS));
      if(b!=null&&!units[S[i].u].gap)hi[i]=Math.min(n-1,Math.round((b+band)*FPS));}}
  const NEG=-1e30;let prev=new Float32Array(NS).fill(NEG),cur=new Float32Array(NS);
  const bp=new Uint8Array(NS*n);   // 0 stay, k = came from state i-k
  prev[0]=E.G[0];
  const skipCost={F:-0.6,P:-0.25,N:-0.6,L:-0.3,Q:0,G:0};
  for(let f=1;f<n;f++){
    cur.fill(NEG);
    for(let i=0;i<NS;i++){if(f<lo[i]||f>hi[i])continue;const s=S[i];
      let best=NEG,arg=0;
      if(s.self&&prev[i]>best){best=prev[i];arg=0;}
      if(i>0&&prev[i-1]>NEG){const v=prev[i-1];if(v>best){best=v;arg=1;}}
      if(s.first&&s.u>=2&&units[s.u-1].skip){       // skip the previous (optional) unit
        const j=lastS[s.u-2],k=i-j;if(k<=3&&prev[j]>NEG){const v=prev[j]+skipCost[units[s.u-1].cls];if(v>best){best=v;arg=k;}}}
      if(best<=NEG)continue;
      cur[i]=best+E[s.cls][f];bp[f*NS+i]=arg;}
    const t=prev;prev=cur;cur=t;}
  // end in the final gap
  let i=NS-1;if(prev[i]<=NEG){let b=NEG;for(let k=0;k<NS;k++)if(prev[k]>b){b=prev[k];i=k;}}
  const LL=prev[i]/n;
  const path=new Int32Array(n);
  for(let f=n-1;f>=0;f--){path[f]=i;if(f>0){const k=bp[f*NS+i];i-=k;}}
  // read out times + confidence
  const lineT=lines.map(()=>null),lineEnd=lines.map(()=>null),wordT=words.map(()=>null);
  const lsum=lines.map(()=>0),lcnt=lines.map(()=>0),lvoc=lines.map(()=>0),lvn=lines.map(()=>0);
  let prevU=-1;
  const uA=new Int32Array(units.length).fill(-1),uB=new Int32Array(units.length).fill(-1);
  for(let f=0;f<n;f++){const ui=S[path[f]].u;if(uA[ui]<0)uA[ui]=f;uB[ui]=f;}
  for(let f=0;f<n;f++){const s=S[path[f]],u=units[s.u];
    if(s.u!==prevU){if(u.line>=0&&!u.gap&&u.cls!=="Q"){if(lineT[u.line]==null)lineT[u.line]=f/FPS;if(u.word>=0&&wordT[u.word]==null)wordT[u.word]=f/FPS;}prevU=s.u;}
    if(u.line>=0&&!u.gap){lineEnd[u.line]=f/FPS;lsum[u.line]+=E[s.cls][f];lcnt[u.line]++;if(u.cls==="V"){lvn[u.line]++;if(F.v[f]>0.35&&F.e[f]>0.2)lvoc[u.line]++;}}}
  // fricative agreement: the lyric's s/sh/f sounds should sit on sustained hiss, and hiss in the
  // line should be explained by them. This is what separates the right words from merely similar rhythm.
  const fexp=lines.map(()=>0),fhit=lines.map(()=>0),hiss=lines.map(()=>0),hissOk=lines.map(()=>0);
  units.forEach((u,ui)=>{if(u.cls!=="F"||u.line<0)return;fexp[u.line]++;if(uA[ui]>=0){let m=0;for(let f=uA[ui];f<=uB[ui];f++)m+=F.f[f];if(m/(uB[ui]-uA[ui]+1)>0.3)fhit[u.line]++;}});
  for(let f=0;f<n;f++){const u=units[S[path[f]].u];if(u.line<0||u.gap)continue;if(F.f[f]>0.5&&F.v[f]<0.4){hiss[u.line]++;if(u.cls==="F")hissOk[u.line]++;}}
  const out=lines.map((ln,li)=>{
    const fit=lcnt[li]?Math.exp(lsum[li]/lcnt[li]*0.9):0,voc=lvn[li]?lvoc[li]/lvn[li]:0;
    const fr=fexp[li]+hiss[li]>=2?0.5*(fexp[li]?fhit[li]/fexp[li]:0.5)+0.5*(hiss[li]?hissOk[li]/hiss[li]:0.5):0.6;
    const dur=lineEnd[li]!=null&&lineT[li]!=null?lineEnd[li]-lineT[li]:0,expect=sylPerLine[li]*0.28;
    const pace=expect?Math.min(1,Math.min(dur,expect*2.5)/Math.max(dur,expect*0.35,0.01)):0;
    const conf=+(0.35*fit+0.35*voc+0.1*pace+0.2*fr).toFixed(3);
    const ws=words.map((w,wi)=>w.line===li?wordT[wi]:undefined).filter(x=>x!==undefined);
    return{t:lineT[li],end:lineEnd[li],words:ws,conf};});
  return{lines:out,offset:off,peak,band:isFinite(band)?band:null,ll:LL};}

onmessage=e=>{const d=e.data,t0=Date.now();
  try{
    if(d.type==="features"){const F=features(d.L,d.R||d.L,d.sr);postMessage({id:d.id,ok:true,F,ms:Date.now()-t0},[F.v.buffer,F.e.buffer,F.f.buffer,F.o.buffer,F.pres.buffer,F.pc.buffer]);}
    else if(d.type==="align"){const r=alignBest(d.F,d.lines,d.mode,d.hint||0);postMessage({id:d.id,ok:true,...r,ms:Date.now()-t0});}
    else if(d.type==="units"){postMessage({id:d.id,ok:true,...buildUnits(d.lines)});}
  }catch(err){postMessage({id:d.id,ok:false,why:String(err&&err.stack||err)});}};`;

let worker = null;
const call = (msg, transfer = []) => {
  worker = worker || new Worker(URL.createObjectURL(new Blob([SRC], { type: "text/javascript" })));
  return new Promise(res => {
    const id = Math.random();
    const h = e => { if (e.data.id !== id) return; worker.removeEventListener("message", h); res(e.data); };
    worker.addEventListener("message", h);
    worker.postMessage({ ...msg, id }, transfer);
  });
};

/* stereo at 16 kHz via the browser's resampler */
async function to16k(buf) {
  const len = Math.ceil(buf.duration * 16000), ch = Math.min(2, buf.numberOfChannels);
  const oc = new OfflineAudioContext(ch, len, 16000), src = oc.createBufferSource();
  src.buffer = buf; src.connect(oc.destination); src.start();
  const r = await oc.startRendering();
  return { L: r.getChannelData(0).slice(), R: ch > 1 ? r.getChannelData(1).slice() : null };
}

/* features are cached per decoded buffer (in memory) so lyrics + video share one analysis */
const FCACHE = new Map();
VOC.features = async (buf, key) => {
  if (key && FCACHE.has(key)) return FCACHE.get(key);
  const p = (async () => {
    const { L, R } = await to16k(buf);
    const r = await call({ type: "features", L, R, sr: 16000 }, R ? [L.buffer, R.buffer] : [L.buffer]);
    if (!r.ok) throw new Error(r.why);
    return r.F;
  })();
  if (key) { FCACHE.set(key, p); if (FCACHE.size > 4) FCACHE.delete(FCACHE.keys().next().value); p.catch(() => FCACHE.delete(key)); }
  return p;
};

/* 50 fps → 25 fps, for the video aligner */
VOC.at25 = F => {
  const n = Math.floor(F.n / 2), pres = new Float32Array(n), pc = new Int8Array(n);
  for (let i = 0; i < n; i++) { pres[i] = (F.pres[2 * i] + F.pres[2 * i + 1]) / 2; pc[i] = F.pc[2 * i] >= 0 ? F.pc[2 * i] : F.pc[2 * i + 1]; }
  return { pres, pc, coverage: F.coverage };
};

const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

/* Lines in: [{t|null, text}]. Out: [{t, text, words:[t...], conf, src}] with LRC fallback per line. */
VOC.alignLyrics = async ({ key, arev, buf, lines, mode, lrcDur = 0 }) => {
  const sig = hash(ALGO + "|" + mode + "|" + lrcDur + "|" + lines.map(l => (l.t ?? "") + "~" + l.text).join("\n"));
  const cached = await api(`lyrics/align?key=${enc(key)}&arev=${enc(arev)}&h=${sig}`).catch(() => null);
  if (cached && cached.lines) return cached;
  const sung = lines.map((l, i) => ({ ...l, i })).filter(l => l.text && !/^[♪\s]*$/.test(l.text));
  if (!sung.length) return null;
  const F = await VOC.features(buf, "m:" + key + ":" + arev);
  const hint = lrcDur > 20 ? buf.duration - lrcDur : 0;
  const r = await call({ type: "align", F, lines: sung.map(l => ({ t: l.t, text: l.text })), mode, hint });
  if (!r.ok) throw new Error(r.why);
  const MIN = mode === "lrc" ? 0.5 : 0.56;
  let good = 0;
  const out = lines.map(l => ({ t: l.t, text: l.text, words: null, conf: 0, src: "lrc" }));
  sung.forEach((l, k) => {
    const a = r.lines[k], o = out[l.i];
    if (a.t != null && a.conf >= MIN) { o.t = a.t; o.words = a.words; o.conf = a.conf; o.src = "vocal"; good++; }
    else if (mode === "lrc" && l.t != null) { o.t = l.t + (r.peak > 1.25 ? r.offset : 0); o.src = "lrc"; o.conf = a.conf; }
    else { o.t = null; o.conf = a.conf; }
  });
  // keep it monotonic: a line can't start before the one above it
  for (let i = 1; i < out.length; i++) if (out[i].t != null && out[i - 1].t != null && out[i].t < out[i - 1].t + 0.2) { out[i].t = out[i - 1].t + 0.2; out[i].words = null; out[i].src = "lrc"; }
  const frac = good / sung.length;
  if (!r.decisive) out.forEach((o, k) => { if (o.src !== "vocal" && o.t != null) o.t = lines[k].t; });
  const res = { lines: out, offset: r.offset, consistent: !!r.consistent, decisive: !!r.decisive, margin: r.margin, hint, frac: +frac.toFixed(3), mode, ms: r.ms, usable: mode === "lrc" || frac >= 0.6, vocalCoverage: +F.coverage.toFixed(3) };
  post("lyrics/align", { key, arev, h: sig, data: res }).catch(() => {});
  return res;
};
VOC._call = call;      // tests
VOC._to16k = to16k;
})();
