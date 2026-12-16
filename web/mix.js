/* RESONANCE · songs that mix into each other
   ~50 s before the end of a full track, the next song's full track is loaded and both are
   analysed: tempo and beat grid (onset autocorrelation), bars (which beat of four carries the
   most weight), where the current song stops being loud (its outro), and where the next one
   actually starts. Then the next song starts on a downbeat, lined up with a downbeat of this one,
   and the two crossfade over 16 beats when their tempos agree (within 4%), or over ~3 s on a
   bar line when they don't. No time-stretching, so nothing ever changes pitch.
   It uses the same E.handoff the preview→full swap uses, so the browser (Web Audio) and the
   iPhone app (AVAudioEngine) both schedule it on their sample clock. */
(() => {
"use strict";
const mixOn = () => S.prefs.mix !== false;

/* ================================================================ analysis */
function grid(buf, t0, t1) {
  const sr = buf.sampleRate, a = buf.getChannelData(0), b = buf.numberOfChannels > 1 ? buf.getChannelData(1) : a;
  const hop = Math.round(sr * 0.01), fd = hop / sr, win = hop * 2, s0 = Math.max(0, Math.floor(t0 * sr)), s1 = Math.min(a.length, Math.floor(t1 * sr));
  const n = Math.floor((s1 - s0 - win) / hop); if (n < 400) return null;
  const en = new Float32Array(n), on = new Float32Array(n);
  for (let i = 0; i < n; i++) { let acc = 0; const o = s0 + i * hop; for (let k = 0; k < win; k += 2) { const v = a[o + k] + b[o + k]; acc += v * v; } en[i] = acc / (win / 2); }
  let prev = Math.log(1e-9 + en[0]);
  for (let i = 1; i < n; i++) { const l = Math.log(1e-9 + en[i]); on[i] = Math.max(0, l - prev); prev = l; }
  for (let i = n - 2; i > 0; i--) on[i] = (on[i - 1] + 2 * on[i] + on[i + 1]) / 4;
  // tempo: autocorrelation over 60–180 BPM (frames at 100/s), with a mild preference near 120
  let best = -1, bl = 0; const ac = [];
  for (let L = 33; L <= 100; L++) {
    let s = 0; for (let i = 0; i + L < n; i++) s += on[i] * on[i + L];
    const bpm = 60 / (L * fd), w = Math.exp(-0.5 * (Math.log2(bpm / 120) / 1.1) ** 2);
    ac[L] = s; if (s * w > best) { best = s * w; bl = L; }
  }
  const mean = ac.slice(33).reduce((x, y) => x + y, 0) / 68 || 1;
  const y0 = ac[bl - 1] || ac[bl], y1 = ac[bl], y2 = ac[bl + 1] || ac[bl];
  const P = bl + (y0 - y2) / (2 * (y0 - 2 * y1 + y2) || 1) * 1;     // parabolic refinement
  const per = clamp(isFinite(P) ? P : bl, 33, 100);
  let ph = 0, phv = -1;
  for (let o = 0; o < per; o++) { let s = 0; for (let x = o; x < n; x += per) s += on[Math.round(x)] || 0; if (s > phv) { phv = s; ph = o; } }
  const beats = [], beatE = [], beatO = [];
  const reach = Math.max(2, Math.round(per / 6));
  for (let x = ph; x + per < n; x += per) {
    // the grid says "about here"; the actual hit decides exactly where (tempo estimates drift over 45 s)
    let i0 = Math.round(x), pk = 0, at = i0;
    for (let i = Math.max(0, i0 - reach); i <= Math.min(n - 1, i0 + reach); i++) if (on[i] > pk) { pk = on[i]; at = i; }
    if (pk < 0.3 * phv / Math.max(1, n / per)) at = i0;                // no clear hit (a break): stay on the grid
    const i1 = Math.round(x + per); let e = 0; for (let i = i0; i < i1; i++) e += en[i];
    beats.push(t0 + at * fd + 0.015); beatE.push(e / Math.max(1, i1 - i0)); beatO.push(pk);   // +15 ms: a frame starts just before the attack it hears
  }
  // bars: the beat of four that lands hardest is the downbeat
  const bar = [0, 1, 2, 3].map(m => beatO.reduce((s, v, i) => s + (i % 4 === m ? v : 0), 0));
  const down = bar.indexOf(Math.max(...bar));
  return { bpm: 60 / (per * fd), period: per * fd, beats, beatE, down, conf: (ac[bl] || 0) / mean, en, fd };
}
const median = xs => { const s = [...xs].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

function planMix(A, B) {
  const Da = A.duration, Db = B.duration;
  const gA = grid(A, Math.max(0, Da - 45), Da), gB = grid(B, 0, Math.min(32, Db));
  // where the next song really starts (skip silence / a breath of room tone)
  let startB = 0;
  if (gB) { const ref = median(gB.beatE) || 1e-9; const k = gB.en.findIndex(v => v > 0.08 * ref); startB = Math.max(0, k * gB.fd - 0.02); }
  if (!gA || !gB) return { mixAt: Math.max(0, Da - 3.4), nOff: startB, fade: 3, compat: false };
  let r = gB.bpm / gA.bpm; while (r > 1.41) r /= 2; while (r < 0.71) r *= 2;
  const compat = Math.abs(r - 1) <= 0.04 && gA.conf > 1.25 && gB.conf > 1.25;
  // fade length: 16 beats when tempos agree, but short enough that they can't drift a 1/16 apart
  let fade = compat ? Math.min(16 * gA.period, 0.06 / Math.max(1e-3, Math.abs(1 - r))) : 3;
  if (compat) fade = clamp(Math.round(fade / (4 * gA.period)) * 4 * gA.period, 4 * gA.period, 12);
  // the outro: where this song stops being as loud as its body
  const ref = median(gA.beatE.slice(0, Math.max(4, Math.floor(gA.beatE.length * 0.6)))) || 1e-9;
  let hot = gA.beats.length - 1; while (hot > 0 && gA.beatE[hot] < 0.42 * ref) hot--;
  const endHot = gA.beats[hot] || Da - 1;
  let target = Math.min(endHot - fade * 0.5, Da - fade - 0.15);
  // snap to a downbeat of A
  const downs = gA.beats.filter((_, i) => i % 4 === gA.down);
  let mixAt = downs.length ? downs.reduce((m, b) => Math.abs(b - target) < Math.abs(m - target) ? b : m, downs[0]) : target;
  if (mixAt + fade > Da - 0.05) mixAt = Math.max(0, Da - fade - 0.1);
  // B starts on its first downbeat at or after its real start
  const dB = gB.beats.filter((b, i) => i % 4 === gB.down && b >= startB - 0.03);
  const nOff = compat && dB.length && dB[0] < startB + 6 ? dB[0] : startB;
  return { mixAt, nOff, fade, compat, bpmA: Math.round(gA.bpm), bpmB: Math.round(gB.bpm) };
}

/* ================================================================ running it */
const X = { key: null, state: "idle" };
async function prepare() {
  const myKey = S.cur.key; X.state = "preparing";
  let nx = peekNext();
  if (!nx && autoOn()) { await refillAuto(); nx = peekNext(); }
  if (!nx || S.cur.key !== myKey) { X.state = "none"; return; }
  let st = null; try { st = await api(`full/status?key=${enc(nx.key)}`); } catch (e) { /* retry */ }
  if (!st || st.state !== "ready") {
    if (!st || st.state === "none") post("full/start", { key: nx.key, artist: nx.artist, title: nx.titleShort || nx.title, duration: nx.duration, background: true }).catch(() => {});
    X.state = "waiting"; setTimeout(() => { if (X.key === myKey && X.state === "waiting") X.state = "idle"; }, 5000);
    return;
  }
  const tok = loadToken;
  try {
    const B = await fetchDecode(fullUrl(nx.key, st.rev), tok, true);
    let A = S.full && S.full.fullBuf;
    if (A && A._native && !A._pcm && window.NativeEngine) A = await NativeEngine.pcmLater(A, () => tok !== loadToken);
    if (!A || !A.getChannelData || tok !== loadToken || S.cur.key !== myKey) { X.state = "none"; return; }
    const plan = planMix(A, B);
    Object.assign(X, { state: "ready", plan, nx, buf: B, rev: st.rev });
    window.MIX._last = { ...plan, a: S.cur.title, b: nx.title };
  } catch (e) { X.state = e.message === "stale" ? "none" : "idle"; }
}
setInterval(() => {
  if (!mixOn() || !S.cur || E.kind !== "full" || E.paused || E.waiting || S.repeat === "one" || (S.shuffle && !S.inAuto) || !E.dur) return;
  if (X.key !== S.cur.key) { X.key = S.cur.key; X.state = "idle"; X.plan = null; }
  const pos = E.pos(), left = E.dur - pos;
  if (X.state === "idle" && left < 55 && left > 9) prepare();
  if (X.state !== "ready") return;
  const nx = peekNext();
  if (!nx || nx.key !== X.nx.key) { X.state = "idle"; return; }      // the queue changed: plan again
  if (pos > X.plan.mixAt + 1.5) { X.state = "missed"; return; }       // you seeked past it: a plain change at the end
  // get close with the coarse timer, then land the switch on the bar line with a precise one
  // (the handoff schedules 80 ms ahead and maps from the old song's exact position then)
  if (pos >= X.plan.mixAt - 0.45) {
    X.state = "armed";
    const nx2 = X.nx, buf = X.buf, plan = X.plan, rev = X.rev, key = S.cur.key;
    setTimeout(() => { if (S.cur && S.cur.key === key && !E.paused && X.state === "armed") { X.state = "fired"; mixNext(nx2, buf, plan, rev); } },
      Math.max(0, (plan.mixAt - E.pos() - 0.075) * 1000));
  }
}, 120);

/* the page's side of the switch (queue pointer, now-playing state) lives in app.js scope */
window.MIX = { plan: planMix, grid, state: () => X };
function syncMix() { const b = $("#swMix"); if (b) b.classList.toggle("on", mixOn()); }
$("#swMix").onclick = () => { S.prefs.mix = !mixOn(); syncMix(); save(); };
$("#btnSettings").addEventListener("click", syncMix);
setTimeout(syncMix, 0);
})();
