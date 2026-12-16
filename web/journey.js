/* RESONANCE — "Change me": a journey that meets your mood and moves it, song by song.
   Music therapy calls this the iso principle: start with music that matches how you feel, then shift
   gradually toward where you want to be. Each candidate's mood (valence = sad↔happy, energy = calm↔intense)
   is estimated from its 30-second preview, and blended with the mood of the playlists it came from.     */
"use strict";
(() => {
const JRN = window.JRN = {};

/* ================================================================ mood estimation (worker) */
const MOOD_SRC = `
function fft(re,im){const n=re.length;for(let i=1,j=0;i<n;i++){let b=n>>1;for(;j&b;b>>=1)j^=b;j^=b;if(i<j){let t=re[i];re[i]=re[j];re[j]=t;t=im[i];im[i]=im[j];im[j]=t;}}
  for(let len=2;len<=n;len<<=1){const a=-2*Math.PI/len,wr=Math.cos(a),wi=Math.sin(a);for(let i=0;i<n;i+=len){let cr=1,ci=0;for(let j=0;j<len/2;j++){const u=i+j,v=u+len/2,tr=re[v]*cr-im[v]*ci,ti=re[v]*ci+im[v]*cr;re[v]=re[u]-tr;im[v]=im[u]-ti;re[u]+=tr;im[u]+=ti;const nr=cr*wr-ci*wi;ci=cr*wi+ci*wr;cr=nr;}}}}
// Krumhansl–Kessler key profiles
const MAJ=[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],MIN=[6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
function corr(a,b){const n=a.length;let ma=0,mb=0;for(let i=0;i<n;i++){ma+=a[i];mb+=b[i];}ma/=n;mb/=n;let d=0,x=0,y=0;for(let i=0;i<n;i++){const u=a[i]-ma,v=b[i]-mb;d+=u*v;x+=u*u;y+=v*v;}return x&&y?d/Math.sqrt(x*y):0;}
const sig=x=>1/(1+Math.exp(-x));
function analyse(x,sr){
  const N=2048,H=1024,B=N/2,n=Math.floor((x.length-N)/H);
  if(n<40)return null;
  const win=new Float32Array(N);for(let i=0;i<N;i++)win[i]=0.5-0.5*Math.cos(2*Math.PI*i/N);
  const re=new Float32Array(N),im=new Float32Array(N),prev=new Float32Array(B);
  const rms=new Float32Array(n),cent=new Float32Array(n),flux=new Float32Array(n),hiflux=new Float32Array(n),chroma=new Float64Array(12);
  const bin=hz=>Math.round(hz*N/sr),b4k=bin(4000),b10k=Math.min(B-1,bin(10000));
  const pc=new Int8Array(B);for(let k=0;k<B;k++){const f=k*sr/N;pc[k]=f<65||f>2100?-1:((Math.round(12*Math.log2(f/261.63))%12)+12)%12;}
  for(let f=0;f<n;f++){const o=f*H;let s=0;for(let k=0;k<N;k++){const v=x[o+k];s+=v*v;re[k]=v*win[k];im[k]=0;}rms[f]=Math.sqrt(s/N);
    fft(re,im);let num=0,den=0,fl=0,hf=0;const fc=new Float64Array(12);let ftot=0;
    for(let k=1;k<B;k++){const m=Math.sqrt(re[k]*re[k]+im[k]*im[k]),lm=Math.log(1+100*m);num+=k*m;den+=m;
      const d=lm-prev[k];if(d>0){fl+=d;if(k>=b4k&&k<=b10k)hf+=d;}prev[k]=lm;if(pc[k]>=0){fc[pc[k]]+=m;ftot+=m;}}
    cent[f]=den?num/den*sr/N:0;flux[f]=fl;hiflux[f]=hf;
    if(ftot>0&&rms[f]>1e-3)for(let c=0;c<12;c++)chroma[c]+=Math.sqrt(fc[c]/ftot)*rms[f];}
  // loudness of the music (ignore silence and the quietest frames)
  const db=Array.from(rms).map(r=>20*Math.log10(r+1e-9)).sort((a,b)=>a-b);const loud=db[Math.floor(db.length*0.7)];
  const dyn=db[Math.floor(db.length*0.95)]-db[Math.floor(db.length*0.3)];
  let cs=0,cw=0;for(let f=0;f<n;f++){cs+=cent[f]*rms[f];cw+=rms[f];}const centroid=cw?cs/cw:0;
  // onsets: adaptive threshold on spectral flux
  const fps=sr/H;let onsets=0;for(let f=2;f<n-2;f++){let m=0;for(let d=-8;d<=8;d++){const g=f+d;if(g>=0&&g<n)m+=flux[g];}m/=17;if(flux[f]>m*1.5&&flux[f]>=flux[f-1]&&flux[f]>flux[f+1])onsets++;}
  const onsetRate=onsets/(n/fps);
  // tempo + beat strength from the autocorrelation of the onset envelope
  const env=new Float32Array(n);let em=0;for(let f=0;f<n;f++){env[f]=flux[f];em+=flux[f];}em/=n;for(let f=0;f<n;f++)env[f]-=em;
  let e0=0;for(let f=0;f<n;f++)e0+=env[f]*env[f];
  let best=0,bl=0;const lo=Math.round(fps*60/190),hi=Math.round(fps*60/58);
  for(let L=lo;L<=hi;L++){let s=0;for(let f=0;f+L<n;f++)s+=env[f]*env[f+L];const bpm=60*fps/L,w=Math.exp(-0.5*Math.pow(Math.log2(bpm/118)/0.9,2));const v=s/(e0||1)*w;if(v>best){best=v;bl=L;}}
  let bpm=bl?60*fps/bl:100;const beat=Math.min(1,best*2.2);
  if(bpm<75&&beat>0.25)bpm*=2;                       // half-time reads of dance tracks
  let hs=0,ts=0;for(let f=0;f<n;f++){hs+=hiflux[f];ts+=flux[f];}const perc=ts?hs/ts:0;
  // key and mode
  const ch=Array.from(chroma);let bm=-2,bmi=-2,key=0,mkey=0;
  for(let k=0;k<12;k++){const rot=ch.slice(k).concat(ch.slice(0,k));const a=corr(rot,MAJ),b=corr(rot,MIN);if(a>bm){bm=a;key=k;}if(b>bmi){bmi=b;mkey=k;}}
  const major=bm-bmi;                                 // > 0 leans major
  // the mood model (fixed scales, so moods compare across sessions)
  const zL=(loud+14)/4,zO=(onsetRate-2.8)/0.6,zC=(centroid-2000)/400,zB=(beat-0.6)/0.3,zT=(bpm-112)/24;
  const energy=sig(0.9*zC+0.8*zO+0.4*zL+0.25*zB);
  // valence from audio alone is weak (a sad song can be in a major key); it only nudges the playlist-based mood
  const valence=sig(2.5*major+0.35*zT+0.4*zC);
  return{valence,energy,bpm:Math.round(bpm),major:+major.toFixed(3),loud:+loud.toFixed(1),centroid:Math.round(centroid),onsetRate:+onsetRate.toFixed(2),beat:+beat.toFixed(2),perc:+perc.toFixed(3),key:bm>=bmi?key:mkey,mode:bm>=bmi?"major":"minor"};}
onmessage=e=>{const{id,x,sr}=e.data;let r=null;try{r=analyse(x,sr);}catch(err){}postMessage({id,r});};`;
let worker = null;
const call = (x, sr) => {
  worker = worker || new Worker(URL.createObjectURL(new Blob([MOOD_SRC], { type: "text/javascript" })));
  return new Promise(res => { const id = Math.random(); const h = e => { if (e.data.id !== id) return; worker.removeEventListener("message", h); res(e.data.r); }; worker.addEventListener("message", h); worker.postMessage({ id, x, sr }, [x.buffer]); });
};
const MOODS = new Map();          // key -> mood (memory); persisted server-side too
let moodCtx = null;
async function moodOf(t) {
  if (MOODS.has(t.key)) return MOODS.get(t.key);
  if (!t.preview) return null;
  try {
    const r = await fetch(`/api/audio?u=${enc(t.preview)}`); if (!r.ok) return null;
    const ab = await r.arrayBuffer();
    moodCtx = moodCtx || new OfflineAudioContext(1, 1, 22050);
    const buf = await moodCtx.decodeAudioData(ab);
    // mono at 22.05 kHz through the browser's resampler
    const oc = new OfflineAudioContext(1, Math.ceil(buf.duration * 22050), 22050), s = oc.createBufferSource();
    s.buffer = buf; s.connect(oc.destination); s.start();
    const mono = (await oc.startRendering()).getChannelData(0).slice();
    const m = await call(mono, 22050);
    if (m) MOODS.set(t.key, m);
    return m;
  } catch (e) { return null; }
}
JRN._mood = moodOf;            // tests
JRN._moods = MOODS;

/* ================================================================ moods on the map */
const ANCHOR_LABEL = { sad: "Sad", heartbreak: "Heartbroken", lonely: "Lonely", angry: "Angry", anxious: "Anxious", tired: "Tired", melancholy: "Melancholy",
  mellow: "Mellow", calm: "Calm", hopeful: "Hopeful", feelgood: "Feel good", confident: "Confident", happy: "Happy", party: "Party", hyped: "Hyped" };
const FROM_CHIPS = ["sad", "heartbreak", "lonely", "anxious", "angry", "tired"], TO_CHIPS = ["happy", "party", "confident", "hyped", "calm"];
let ANCH = null;                                   // anchor -> {v, e}
const anchors = async () => ANCH || (ANCH = await api("moods"));
const POOLS = new Map();
const pool = a => POOLS.get(a) || (POOLS.set(a, api(`moodpool?anchor=${a}`).then(r => r.tracks || []).catch(() => [])), POOLS.get(a));
const clamp01 = x => Math.max(0, Math.min(1, x));
const ease = t => { const u = clamp01((t - 0.12) / 0.8); return u * u * (3 - 2 * u); };   // hold where you are for a song or two, then move
function waypoints(from, to, n) {
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 1 : i / (n - 1), s = ease(t);
    return { v: from.v + (to.v - from.v) * s, e: from.e + (to.e - from.e) * Math.pow(s, 1.35) };   // feel better first, then get moving
  });
}
const dist = (a, b) => Math.hypot((a.v - b.v) * 1.4, a.e - b.e);
function nearest(w, k = 2) { return Object.entries(ANCH).map(([a, p]) => [a, dist(w, p)]).sort((x, y) => x[1] - y[1]).slice(0, k).map(x => x[0]); }
/* mood of a candidate: valence from the playlists it was found in (people's judgement), energy mostly measured */
function blend(t, m) {
  const src = (t._anchors || []).map(a => ANCH[a]).filter(Boolean);
  const pv = src.length ? src.reduce((s, p) => s + p.v, 0) / src.length : null, pe = src.length ? src.reduce((s, p) => s + p.e, 0) / src.length : null;
  if (!m) return pv == null ? null : { v: pv, e: pe, bpm: 0 };
  // how it sounds: harmony, tempo and brightness, plus a little of its energy (lively songs rarely feel sad)
  const sound = clamp01(0.5 + 0.9 * (m.valence - 0.5) + 0.3 * (m.energy - 0.5));
  // trust the playlists in proportion to how many agree; lyric-themed moods ("overthinking", "late night")
  // collect upbeat songs with sad words, and there the sound should decide
  const c = t.mcount || 1, w = pv == null ? 0 : c >= 4 ? 0.85 : c === 3 ? 0.7 : 0.55;
  return { v: pv == null ? sound : clamp01(w * pv + (1 - w) * sound), e: pe == null ? m.energy : clamp01(0.7 * m.energy + 0.3 * pe), bpm: m.bpm, outlier: pe != null ? m.energy - pe : 0 };
}
async function loadMoodCache(keys) {
  const need = keys.filter(k => !MOODS.has(k)); if (!need.length) return;
  const r = await post("moodcache", { get: need }).catch(() => ({})); Object.entries(r || {}).forEach(([k, m]) => MOODS.set(k, m));
}
const toSave = {}; let saveT = 0;
function remember(t, m) { toSave[t.key] = m; clearTimeout(saveT); saveT = setTimeout(() => { const put = { ...toSave }; Object.keys(toSave).forEach(k => delete toSave[k]); post("moodcache", { put }).catch(() => {}); }, 1500); }
async function measure(t) { if (MOODS.has(t.key)) return MOODS.get(t.key); const m = await moodOf(t); if (m) remember(t, m); return m; }

/* ================================================================ the planner */
const J = { on: false, gen: 0 };
JRN.state = () => J;
async function plan(opts) {
  const gen = ++J.gen;
  await anchors();
  const from = opts.from, to = opts.to, n = opts.n;
  const W = waypoints(from, to, n);
  Object.assign(J, { on: true, from, to, n, W, picks: [], moods: [], fromLabel: opts.fromLabel, toLabel: opts.toLabel, endSong: opts.endSong || null, list: null, done: false });
  const used = new Set(), artists = [];
  const lastPick = () => J.picks[J.picks.length - 1];
  const steps = opts.endSong ? n - 1 : n;
  if (opts.startWith) { J.picks.push(opts.startWith); J.moods.push(blend(opts.startWith, await measure(opts.startWith)) || W[0]); used.add(opts.startWith.key); artists.push(opts.startWith.artist); }
  // pre-warm the pools along the route
  const need = [...new Set(W.flatMap(w => nearest(w, 2)))]; need.slice(0, 3).forEach(pool);
  for (let i = J.picks.length; i < steps; i++) {
    if (gen !== J.gen) return;
    const w = W[i], near = nearest(w, i === steps - 1 && !opts.endSong ? 1 : 2);
    near.forEach(a => pool(a)); need.slice(i + 2, i + 4).forEach(a => pool(a));
    const lists = await Promise.all(near.map(pool));
    const cands = new Map();
    lists.forEach((lst, k) => lst.forEach(t => { const c = cands.get(t.key) || { ...t, _anchors: [] }; c._anchors.push(near[k]); cands.set(t.key, c); }));
    let cs = [...cands.values()].filter(t => !used.has(t.key) && !artists.slice(-6).some(a => a === t.artist) && t.preview && !(window.TASTE && TASTE.blocked(t)));
    if (!cs.length) continue;
    await loadMoodCache(cs.slice(0, 40).map(t => t.key));
    // rough pass on playlist mood + popularity, then measure the best few
    const mine = t => window.TASTE ? TASTE.journey(t, w) : 0;     // your own skips/finishes at this mood beat strangers' playlist labels
    const prior = t => dist(blend(t, null), w) - 0.02 * (t.mcount || 0) - 0.01 * Math.log((t.rank || 0) + 1) + 0.5 * mine(t);
    cs.sort((a, b) => prior(a) - prior(b));
    const short = cs.slice(0, i === 0 ? 6 : i === steps - 1 ? 14 : 9);
    for (let k = 0; k < short.length; k += 3) { await Promise.all(short.slice(k, k + 3).map(measure)); if (gen !== J.gen) return; }
    const prev = J.moods[J.moods.length - 1], pb = prev && prev.bpm;
    const finale = i === steps - 1 && !opts.endSong;
    const score = t => {
      const m = blend(t, MOODS.get(t.key)); if (!m) return 9;
      let s = dist(m, w) * 2.2;
      // the opening has to sound like where you are: no lively outliers from a low-energy mood's playlists
      const early = i / Math.max(1, steps - 1) < 0.4;
      if (early) s += Math.abs(m.e - w.e) * 1.2 + (m.outlier > 0.25 ? 0.6 : 0);
      else s += Math.abs(m.e - w.e) * 0.7;                                          // every step should feel like its point on the route
      if (finale) s += Math.abs(m.e - to.e) * 1.2 + Math.abs(m.v - to.v) * 0.8;    // and the last one like the goal
      if (pb && m.bpm) { const r = m.bpm / pb, d = Math.min(Math.abs(Math.log2(r)), Math.abs(Math.log2(r * 2)), Math.abs(Math.log2(r / 2))); s += d * 1.4; }   // easy tempo hand-off
      if (prev && Math.sign(to.v - from.v) * (m.v - prev.v) < -0.04) s += 0.6;      // don't slide back
      s -= 0.05 * (t.mcount || 0) + (finale ? 0.045 : 0.025) * Math.log((t.rank || 0) + 1);   // the last song should be one people know, but it has to fit
      s += mine(t);
      return s;
    };
    short.sort((a, b) => score(a) - score(b));
    // noisy pool: if nothing measured so far fits this step's energy, measure more before settling
    for (let round = 0, at = short.length; round < 2 && at < cs.length; round++, at += 9) {
      const b0 = blend(short[0], MOODS.get(short[0].key));
      if (b0 && Math.abs(b0.e - w.e) <= 0.25) break;
      const more = cs.slice(at, at + 9);
      for (let k = 0; k < more.length; k += 3) { await Promise.all(more.slice(k, k + 3).map(measure)); if (gen !== J.gen) return; }
      short.push(...more); short.sort((a, b) => score(a) - score(b));
    }
    const pick = short[0];
    used.add(pick.key); artists.push(pick.artist);
    J.picks.push(pick); J.moods.push(blend(pick, MOODS.get(pick.key)));
    onPicked(pick, gen);
  }
  if (opts.endSong && gen === J.gen) {
    const e = opts.endSong, m = await measure(e);
    J.picks.push(e); J.moods.push(m ? { v: Math.max(m.valence, to.v * 0.9), e: m.energy, bpm: m.bpm } : { ...to, bpm: 0 }); onPicked(e, gen);
  }
  if (gen === J.gen) { J.done = true; drawMap(); renderStatus(); }
}
/* the queue grows as the plan does; the first pick starts playing right away */
const jctx = () => ({ kind: "journey", label: `Change me: ${J.fromLabel} → ${J.toLabel}` });
function onPicked(t, gen) {
  if (gen !== J.gen) return;
  if (!J.list) {
    if (J.startWith) {
      if (t.key === J.startWith.key) return;
      J.list = [J.startWith, t];
      if (S.cur && S.cur.key === J.startWith.key) {          // keep the current song playing; the journey is what comes next
        S.queue = J.list; S.qi = 0; S.ctx = jctx(); S.inAuto = false; S.auto = []; S.autoGen = (S.autoGen || 0) + 1; autoReq = null;
      } else playList(J.list, 1, jctx());
    } else { J.list = [t]; playList(J.list, 0, jctx()); }
  } else if (S.queue === J.list) {
    if (!J.list.some(x => x.key === t.key)) J.list.push(t);
  } else { J.gen++; J.on = false; return; }                 // you played something else: the journey steps aside
  renderUpNext(); drawMap(); renderStatus();
}

/* ================================================================ UI */
document.body.insertAdjacentHTML("beforeend", `
<div class="ovl modal" id="jsheet" role="dialog" aria-label="Change me"><div class="card jcard">
  <div class="jh"><div><h3>Change me</h3><p>Start where you are. Each song moves you a little.</p></div><button class="ib" id="jX">${IC.x}</button></div>
  <div class="jbody">
    <div class="jmapwrap"><svg id="jmap" viewBox="0 0 400 400" aria-label="Mood map"></svg>
      <div class="jax jx1">sad</div><div class="jax jx2">happy</div><div class="jax jy1">calm</div><div class="jax jy2">intense</div></div>
    <div class="jside">
      <label class="jl">I feel</label><div class="jchips" id="jFrom"></div>
      <label class="jl">Take me to</label><div class="jchips" id="jTo"></div>
      <label class="jl">How long</label><div class="sel-row" id="jLen"><button data-n="6">6 songs</button><button data-n="10">10 songs</button><button data-n="15">15 songs</button></div>
      <label class="jl">End on <span>(optional)</span></label>
      <div class="jend"><input id="jEnd" placeholder="A song to land on, e.g. APT." spellcheck="false" autocomplete="off"><div class="jendres" id="jEndRes"></div></div>
      <label class="jnow" id="jNowRow"><input type="checkbox" id="jNow"> <span>Start from the song that's playing</span></label>
      <div class="jstatus" id="jStatus"></div>
      <div class="jgo"><button class="rbtn" id="jStop">Stop journey</button><div class="grow"></div><button class="pbtn" id="jStart">${IC.play}Start</button></div>
    </div>
  </div></div></div>`);
const UI = { from: "sad", to: "happy", n: 10, end: null, fromP: null, toP: null };
const sheet = $("#jsheet");
JRN.open = async () => {
  await anchors();
  UI.fromP = UI.fromP || { ...ANCH[UI.from] }; UI.toP = UI.toP || { ...ANCH[UI.to] };
  $("#jFrom").innerHTML = FROM_CHIPS.map(a => `<button data-a="${a}" class="${UI.from === a ? "on" : ""}">${ANCHOR_LABEL[a]}</button>`).join("");
  $("#jTo").innerHTML = TO_CHIPS.map(a => `<button data-a="${a}" class="${UI.to === a ? "on" : ""}">${ANCHOR_LABEL[a]}</button>`).join("");
  $$("#jLen button").forEach(b => b.classList.toggle("on", +b.dataset.n === UI.n));
  $("#jNowRow").style.display = S.cur ? "" : "none";
  sheet.classList.add("open"); drawMap(); renderStatus();
};
const close = () => sheet.classList.remove("open");
$("#jX").onclick = close;
sheet.addEventListener("pointerdown", e => { if (e.target === sheet) close(); });
$("#jFrom").onclick = e => { const b = e.target.closest("button"); if (!b) return; UI.from = b.dataset.a; UI.fromP = { ...ANCH[UI.from] }; $$("#jFrom button").forEach(x => x.classList.toggle("on", x === b)); drawMap(true); };
$("#jTo").onclick = e => { const b = e.target.closest("button"); if (!b) return; UI.to = b.dataset.a; UI.toP = { ...ANCH[UI.to] }; $$("#jTo button").forEach(x => x.classList.toggle("on", x === b)); drawMap(true); };
$("#jLen").onclick = e => { const b = e.target.closest("button"); if (!b) return; UI.n = +b.dataset.n; $$("#jLen button").forEach(x => x.classList.toggle("on", x === b)); drawMap(true); };
let endT = 0;
$("#jEnd").oninput = () => {
  UI.end = null; clearTimeout(endT); const q = $("#jEnd").value.trim(); if (!q) { $("#jEndRes").innerHTML = ""; return; }
  endT = setTimeout(async () => {
    const r = await api(`search?q=${enc(q)}`).catch(() => null); if (!r) return;
    // the real song first: the search's top result, then songs that aren't karaoke / remakes / parodies
    const bad = /karaoke|カラオケ|instrumental|cover|tribute|parod|remix|slowed|sped up|made famous|in the style/i;
    const lead = r.top && r.top.kind === "track" ? [r.top.track] : r.top && r.top.lead ? r.top.lead.slice(0, 1) : [];
    const seen = new Set(), opts = [...lead, ...(r.tracks || []).filter(t => !t.vof && !bad.test(t.title + " " + t.artist + " " + (t.album || "")))]
      .filter(t => t && !seen.has(t.key) && seen.add(t.key)).slice(0, 5);
    $("#jEndRes").innerHTML = opts.map((t, i) => `<button data-i="${i}"><img src="${img(t.cover)}" alt=""><span><b>${esc(t.title)}</b><small>${esc(t.artist)}</small></span></button>`).join("");
    $$("#jEndRes button").forEach(b => b.onclick = () => { UI.end = opts[+b.dataset.i]; $("#jEnd").value = `${UI.end.title} · ${UI.end.artist}`; $("#jEndRes").innerHTML = ""; });
  }, 300);
};
$("#jStart").onclick = () => {
  const startWith = $("#jNow").checked && S.cur ? S.cur : null;
  J.startWith = startWith;
  plan({ from: UI.fromP, to: UI.toP, n: UI.n, endSong: UI.end, startWith, fromLabel: ANCHOR_LABEL[UI.from] || "here", toLabel: ANCHOR_LABEL[UI.to] || "there" });
  toast(`Change me: ${ANCHOR_LABEL[UI.from]} → ${ANCHOR_LABEL[UI.to]}, ${UI.n} songs`);
  renderStatus(); drawMap();
};
$("#jStop").onclick = () => { J.gen++; J.on = false; renderStatus(); drawMap(); toast("Journey stopped. Autoplay carries on as usual."); };

/* the map: drag "from" and "to", watch the route fill in */
const X = v => 30 + v * 340, Y = e => 370 - e * 340, V = x => clamp01((x - 30) / 340), En = y => clamp01((370 - y) / 340);
const moodColor = v => `hsl(${Math.round(222 - v * 182)} ${Math.round(55 + v * 30)}% ${Math.round(58 + v * 6)}%)`;
let drag = null;
function drawMap(anim) {
  const svg = $("#jmap"); if (!svg || !ANCH || !sheet.classList.contains("open")) return;
  const showPlan = J.on && J.W, W = showPlan ? J.W : waypoints(UI.fromP, UI.toP, UI.n);
  const path = W.map((w, i) => `${i ? "L" : "M"}${X(w.v).toFixed(1)},${Y(w.e).toFixed(1)}`).join(" ");
  const curIx = J.on && J.list && S.cur ? J.list.findIndex(t => t.key === S.cur.key) : -1;
  svg.innerHTML = `<defs><linearGradient id="jg" x1="0" x2="1"><stop offset="0" stop-color="${moodColor(0.1)}"/><stop offset="1" stop-color="${moodColor(0.95)}"/></linearGradient>
      <radialGradient id="jbg" cx=".5" cy=".5" r=".75"><stop offset="0" stop-color="rgba(255,255,255,.05)"/><stop offset="1" stop-color="rgba(255,255,255,0)"/></radialGradient></defs>
    <rect x="30" y="30" width="340" height="340" rx="14" fill="url(#jbg)" stroke="var(--line)"/>
    <line x1="200" y1="36" x2="200" y2="364" stroke="var(--line)" stroke-dasharray="3 6"/><line x1="36" y1="200" x2="364" y2="200" stroke="var(--line)" stroke-dasharray="3 6"/>
    ${Object.entries(ANCH).map(([a, p]) => `<g class="janc${!showPlan && [UI.fromP, UI.toP].some(h => { const dx = X(p.v) - X(h.v), dy = Y(p.e) - Y(h.e); return Math.hypot(dx, dy) < 30 || (Math.abs(dx + 20) < 62 && dy > -36 && dy < 14); }) ? " near" : ""}"><circle cx="${X(p.v)}" cy="${Y(p.e)}" r="3"/><text x="${X(p.v) + 6}" y="${Y(p.e) + 4}">${ANCHOR_LABEL[a]}</text></g>`).join("")}
    <path d="${path}" class="jroute${anim ? " draw" : ""}" stroke="url(#jg)"/>
    ${(showPlan ? J.moods : W).map((m, i) => m ? `<circle class="jstep${i === curIx ? " cur" : ""}${showPlan ? " real" : ""}" cx="${X(m.v)}" cy="${Y(m.e)}" r="${i === curIx ? 9 : showPlan ? 6 : 4}" fill="${moodColor(m.v)}" style="--d:${i * 60}ms"><title>${showPlan && J.picks[i] ? esc(J.picks[i].title + " · " + J.picks[i].artist) : ""}</title></circle>` : "").join("")}
    ${showPlan ? "" : `<g class="jh0" data-h="from"><circle cx="${X(UI.fromP.v)}" cy="${Y(UI.fromP.e)}" r="13"/><text x="${X(UI.fromP.v)}" y="${Y(UI.fromP.e) - 20}">you</text></g>
    <g class="jh1" data-h="to"><circle cx="${X(UI.toP.v)}" cy="${Y(UI.toP.e)}" r="13"/><text x="${X(UI.toP.v)}" y="${Y(UI.toP.e) - 20}">${UI.end ? esc(UI.end.title) : "goal"}</text></g>`}`;
}
$("#jmap").addEventListener("pointerdown", e => {
  const h = e.target.closest("[data-h]"); if (!h) return;
  e.preventDefault();                                   // dragging a point must not start a text selection
  drag = h.dataset.h; $("#jmap").setPointerCapture(e.pointerId);
});
$("#jmap").addEventListener("pointermove", e => {
  if (!drag) return; const r = $("#jmap").getBoundingClientRect(), x = (e.clientX - r.left) * 400 / r.width, y = (e.clientY - r.top) * 400 / r.height;
  const p = { v: V(x), e: En(y) }; if (drag === "from") { UI.fromP = p; UI.from = nearest(p, 1)[0]; } else { UI.toP = p; UI.to = nearest(p, 1)[0]; }
  $$("#jFrom button").forEach(b => b.classList.toggle("on", b.dataset.a === UI.from)); $$("#jTo button").forEach(b => b.classList.toggle("on", b.dataset.a === UI.to));
  drawMap();
});
$("#jmap").addEventListener("pointerup", () => { drag = null; });
function renderStatus() {
  const box = $("#jStatus"); if (!box) return;
  $("#jStop").style.display = J.on ? "" : "none";
  $("#jStart").innerHTML = `${IC.play}${J.on ? "Start over" : "Start"}`;
  if (!J.on) { box.innerHTML = ""; updateBadge(); return; }
  const cur = J.list && S.cur ? J.list.findIndex(t => t.key === S.cur.key) : -1;
  box.innerHTML = `<b>${esc(J.fromLabel)} → ${esc(J.toLabel)}</b> · ${J.done ? `${J.picks.length} songs planned` : `planning ${J.picks.length} / ${J.n}…`}${cur >= 0 ? ` · now song ${cur + 1}` : ""}
    <div class="jlist">${J.picks.map((t, i) => `<div class="${i === cur ? "cur" : i < cur ? "past" : ""}"><i style="background:${J.moods[i] ? moodColor(J.moods[i].v) : "var(--faint)"}"></i>${esc(t.title)} <small>${esc(t.artist)}</small></div>`).join("")}</div>`;
  updateBadge();
}
function updateBadge() {
  const b = $("#bJourney"); if (!b) return;
  const cur = J.on && J.list && S.cur ? J.list.findIndex(t => t.key === S.cur.key) : -1, n = J.on ? J.n : 0;
  b.classList.toggle("on", J.on);
  b.style.setProperty("--jp", n && cur >= 0 ? ((cur + 1) / n * 100).toFixed(1) + "%" : "0%");
  b.style.setProperty("--jc", J.on && J.moods[cur] ? moodColor(J.moods[cur].v) : "var(--accent)");
}
JRN.trackChanged = () => {
  if (J.on && S.queue !== J.list && J.list) { J.on = false; J.gen++; }      // you moved on to something else
  if (J.on) { renderStatus(); drawMap(); }
  updateBadge();
};
$("#bQueue").insertAdjacentHTML("beforebegin", `<button class="cb" id="bJourney" aria-label="Change me (J)" title="Change me (J): music that meets your mood and moves it"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 18c4 0 5-9 9-9s5 6 9 4"/><circle cx="3" cy="18" r="1.6" fill="currentColor"/><path d="M19 4v3M21.5 6.5l-2 .5M16.5 6.5l2 .5"/></svg></button>`);
$("#bJourney").onclick = () => JRN.open();
addEventListener("keydown", e => {
  if (/INPUT|TEXTAREA/.test(document.activeElement.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "Escape" && sheet.classList.contains("open")) { e.preventDefault(); e.stopImmediatePropagation(); close(); }
  else if (e.key.toLowerCase() === "j" && !sheet.classList.contains("open")) { e.preventDefault(); JRN.open(); }
}, true);
})();
