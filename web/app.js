/* RESONANCE front end — vanilla JS, no dependencies. */
"use strict";
const VERSION = "1.9.8";

/* ================================================================ utils */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const root = document.documentElement, body = document.body;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = a => a[(Math.random() * a.length) | 0];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const enc = encodeURIComponent;
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const img = u => (u ? `/api/img?u=${enc(u)}` : "");
const uid = () => Math.random().toString(36).slice(2, 9);
const raf = () => new Promise(r => requestAnimationFrame(r));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path, opts) {
  const r = await fetch("/api/" + path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const post = (path, data) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });

const IC = {
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  grip: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
  spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg>',
  yt: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M23 7.2a3 3 0 0 0-2.1-2.1C19 4.6 12 4.6 12 4.6s-7 0-8.9.5A3 3 0 0 0 1 7.2 31 31 0 0 0 .5 12 31 31 0 0 0 1 16.8a3 3 0 0 0 2.1 2.1c1.9.5 8.9.5 8.9.5s7 0 8.9-.5a3 3 0 0 0 2.1-2.1 31 31 0 0 0 .5-4.8 31 31 0 0 0-.5-4.8zM9.7 15V9l5.8 3z"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
};

/* ================================================================ springs → CSS linear() */
function springCurve(stiffness = 170, damping = 13, mass = 1) {
  let x = 0, v = 0, t = 0; const dt = 1 / 240, pts = [];
  while (t < 3) {
    const a = (-stiffness * (x - 1) - damping * v) / mass;
    v += a * dt; x += v * dt; t += dt; pts.push(x);
    if (t > 0.25 && Math.abs(x - 1) < 0.0008 && Math.abs(v) < 0.008) break;
  }
  const n = 48, out = [];
  for (let i = 0; i <= n; i++) out.push(pts[Math.min(pts.length - 1, Math.round((i / n) * (pts.length - 1)))].toFixed(4));
  out[0] = "0"; out[n] = "1";
  return { easing: `linear(${out.join(",")})`, ms: Math.round(t * 1000) };
}
const HAS_LINEAR = window.CSS && CSS.supports("animation-timing-function", "linear(0, 0.5, 1)");
const SPR = HAS_LINEAR ? springCurve(190, 14) : { easing: "cubic-bezier(.2,1.4,.3,1)", ms: 700 };
const SPR_SOFT = HAS_LINEAR ? springCurve(120, 15) : { easing: "cubic-bezier(.2,1.15,.35,1)", ms: 800 };
const SPR_WOBBLE = HAS_LINEAR ? springCurve(260, 9) : { easing: "cubic-bezier(.2,1.6,.3,1)", ms: 900 };
if (HAS_LINEAR) { root.style.setProperty("--spring", SPR.easing); root.style.setProperty("--spring-soft", SPR_SOFT.easing); }

/* ================================================================ state */
const S = {
  lib: null, motion: 11, prefs: { vizRandom: true, viz: "halo", vol: 0.8, full: true, fullPlaylist: true, autoplay: true },
  lists: new Map(), listMeta: new Map(), sel: null, queue: [], qi: -1, ctx: null, auto: [], inAuto: false, hist: [], skipped: new Set(), autoSeed: "", cur: null, playing: false, shuffle: false, repeat: "off",
  tagCache: new Map(), lyrCache: new Map(), lastfm: false, mode: "search", busy: false,
};
const M = () => S.motion / 11;
const EMPTY_PL = { id: "", name: "", tracks: [] };
const activePl = () => (S.lib && S.lib.playlists && (S.lib.playlists.find(p => p.id === S.lib.active) || S.lib.playlists[0])) || EMPTY_PL;
const inActive = key => activePl().tracks.some(t => t.key === key);

/* ================================================================ persistence */
let saveTimer = 0;
function save() {
  $("#saved").classList.add("busy"); $("#saved span").textContent = "Saving…";
  S.lib.prefs = { ...S.prefs, motion: S.motion };
  try { localStorage.setItem("resonance-backup", JSON.stringify(S.lib)); } catch (e) { /* quota */ }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await post("library", S.lib);
      $("#saved").classList.remove("busy"); $("#saved span").textContent = "Saved";
    } catch (e) {
      $("#saved span").textContent = "Not saved";
      toast("Couldn't save to disk. Is the server running? A browser backup was kept.");
    }
  }, 350);
}
function slimTrack(t) {
  const { key, src, id, title, titleShort, artist, artistId, album, albumId, cover, coverXL, preview, duration, explicit, link, genre, year } = t;
  return { key, src, id, title, titleShort, artist, artistId, album, albumId, cover, coverXL, preview, duration, explicit, link, genre, year, added: Date.now() };
}

/* ================================================================ motion dial */
function setMotion(v, persist = true) {
  S.motion = v;
  root.style.setProperty("--m", (v / 11).toFixed(3));
  body.classList.toggle("still", v === 0);
  $("#motion").value = v; roll($("#motionOut"), v);
  if (persist) save();
}

/* ================================================================ palette
   One dominant color (the background), one accent, one neutral (text), all from the cover. */
const IMG_CACHE = new Map(), PAL_CACHE = new Map();
function loadImg(url) {
  if (!url) return Promise.reject(new Error("no url"));
  if (IMG_CACHE.has(url)) return IMG_CACHE.get(url);
  const p = new Promise((res, rej) => { const im = new Image(); im.decoding = "async"; im.onload = () => res(im); im.onerror = rej; im.src = url; });
  IMG_CACHE.set(url, p); p.catch(() => IMG_CACHE.delete(url));
  return p;
}
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6;
  }
  return [h, s, l];
}
function hsl2hex(h, s, l) {
  h = ((h % 1) + 1) % 1;
  const f = n => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0"); };
  return `#${f(0)}${f(8)}${f(4)}`;
}
const DEFAULT_PAL = { bg: "#161412", bg2: "#221d19", surface: "#1e1a17", accent: "#f0763c", onAccent: "#1a120d", accent2: "#f6ab86" };
async function paletteFrom(url) {
  if (PAL_CACHE.has(url)) return PAL_CACHE.get(url);
  const im = await loadImg(url);
  const c = document.createElement("canvas"); c.width = c.height = 40;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(im, 0, 0, 40, 40);
  const d = x.getImageData(0, 0, 40, 40).data, bk = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    const e = bk.get(k) || { r: 0, g: 0, b: 0, n: 0 }; e.r += d[i]; e.g += d[i + 1]; e.b += d[i + 2]; e.n++; bk.set(k, e);
  }
  const cand = [...bk.values()].map(e => { const [h, s, l] = rgb2hsl(e.r / e.n, e.g / e.n, e.b / e.n); return { h, s, l, n: e.n }; });
  // dominant = most area among colors with some chroma; accent = most saturated, reasonably common
  const dom = [...cand].sort((a, b) => b.n * (0.15 + a.s) - a.n * (0.15 + b.s))[0] || { h: 0.07, s: 0.2, l: 0.2 };
  const acc = [...cand].filter(c2 => c2.l > 0.25 && c2.l < 0.88 && c2.n > 6).sort((a, b) => b.n * b.s * b.s - a.n * a.s * a.s)[0];
  const chroma = dom.s < 0.12 ? 0.03 : clamp(dom.s * 0.55, 0.1, 0.36);
  const pal = {
    bg: hsl2hex(dom.h, chroma, 0.105), bg2: hsl2hex(dom.h + 0.02, chroma * 1.1, 0.155), surface: hsl2hex(dom.h, chroma * 0.9, 0.14),
    accent: acc && acc.s > 0.25 ? hsl2hex(acc.h, clamp(acc.s, 0.55, 0.88), clamp(acc.l, 0.6, 0.7)) : DEFAULT_PAL.accent,
  };
  const ah = acc && acc.s > 0.25 ? acc.h : 0.055;
  pal.onAccent = hsl2hex(ah, 0.5, 0.09); pal.accent2 = hsl2hex(ah, 0.7, 0.8);
  PAL_CACHE.set(url, pal);
  return pal;
}
let VIZC = [DEFAULT_PAL.accent, DEFAULT_PAL.accent2, "#f3efe8"];
let palToken = 0;
async function applyPalette(coverUrl) {
  if (!coverUrl) return;
  const tok = ++palToken;
  try {
    const p = await paletteFrom(img(coverUrl));
    if (tok !== palToken) return;
    if (window.VID) { VID.albumPalette(p); if (VID.ownsTheme()) return; }   // the video is driving the colors right now
    root.style.setProperty("--bg", p.bg); root.style.setProperty("--bg2", p.bg2); root.style.setProperty("--surface", p.surface);
    root.style.setProperty("--accent", p.accent); root.style.setProperty("--on-accent", p.onAccent);
    VIZC = [p.accent, p.accent2, "#f3efe8"];
  } catch (e) { /* keep current palette */ }
}

/* ================================================================ audio engine */
const AU = { an: null, freq: null, wave: null, bass: 0, mid: 0, high: 0, energy: 0, beat: 0, avgBass: 0.2, lastBeat: 0 };
function analyse(now) {
  if (AU.an && S.playing) {
    AU.an.getByteFrequencyData(AU.freq); AU.an.getByteTimeDomainData(AU.wave);
    const avg = (a, b) => { let s = 0; for (let i = a; i < b; i++) s += AU.freq[i]; return s / (b - a) / 255; };
    const bass = avg(1, 12), mid = avg(12, 120), high = avg(120, 500);
    AU.bass = lerp(AU.bass, bass, 0.5); AU.mid = lerp(AU.mid, mid, 0.3); AU.high = lerp(AU.high, high, 0.3);
    AU.energy = lerp(AU.energy, (bass + mid + high) / 3, 0.15);
    AU.avgBass = lerp(AU.avgBass, bass, 0.04);
    if (bass > AU.avgBass * 1.18 && bass > 0.42 && now - AU.lastBeat > 240) { AU.beat = 1; AU.lastBeat = now; onBeat(bass); }
  } else {
    AU.bass = lerp(AU.bass, 0, 0.05); AU.mid = lerp(AU.mid, 0, 0.05); AU.high = lerp(AU.high, 0, 0.05); AU.energy = lerp(AU.energy, 0, 0.05);
  }
  AU.beat *= 0.9;
}
let lastBeatCss = -1;
function onBeat(strength) {
  if (M() > 0.6 && $("#imm").classList.contains("open") && immMode === "halo") {
    const cx = innerWidth / 2, cy = innerHeight / 2;
    FX.burst(cx, cy, { n: Math.round(14 * M()), speed: 7 * strength, life: 50, size: 2.2, glow: true, r0: Math.min(innerWidth, innerHeight) * 0.21 });
  }
}

/* ================================================================ FX canvas (particles, confetti, sparks) */
const FX = (() => {
  const cv = $("#fx"), x = cv.getContext("2d"); let P = [], dpr = 1;
  function resize() { dpr = Math.min(2, devicePixelRatio || 1); cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; x.setTransform(dpr, 0, 0, dpr, 0, 0); }
  resize();
  const colors = () => VIZC;
  function burst(cx, cy, o = {}) {
    if (S.motion === 0) return;
    const n = o.n ?? 24, cs = o.colors || colors();
    for (let i = 0; i < n; i++) {
      const a = o.angle != null ? o.angle + rand(-o.spread, o.spread) : rand(0, Math.PI * 2), sp = rand(0.4, 1) * (o.speed ?? 6);
      const r0 = o.r0 || 0;
      P.push({ x: cx + Math.cos(a) * r0, y: cy + Math.sin(a) * r0, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (o.lift || 0), g: o.gravity ?? 0, life: (o.life ?? 40) * rand(0.6, 1.2), max: 0,
        size: (o.size ?? 3) * rand(0.6, 1.4), c: pick(cs), shape: o.shape || "dot", rot: rand(0, 6.28), vr: rand(-0.3, 0.3), glow: o.glow, drag: o.drag ?? 0.95 });
      P[P.length - 1].max = P[P.length - 1].life;
    }
  }
  function confetti(cx, cy, n = 60) { burst(cx, cy, { n: Math.round(n * M()), speed: 13, gravity: 0.32, life: 90, size: 6, shape: "rect", lift: 4, drag: 0.96 }); }
  function sparks(cx, cy, n = 10) { burst(cx, cy, { n: Math.round(n * M()), speed: 5.5, life: 22, size: 1.6, shape: "line", drag: 0.88 }); }
  function trail(cx, cy) { if (S.motion === 0) return; P.push({ x: cx + rand(-5, 5), y: cy + rand(-5, 5), vx: rand(-.5, .5), vy: rand(-.5, .5), g: 0.03, life: 28, max: 28, size: rand(1.2, 2.6), c: pick(colors()), shape: "dot", glow: false, drag: 0.96, rot: 0, vr: 0 }); }
  function draw() {
    if (!P.length) { if (cv._dirty) { x.clearRect(0, 0, innerWidth, innerHeight); cv._dirty = false; } return; }
    cv._dirty = true;
    x.clearRect(0, 0, innerWidth, innerHeight);
    x.globalCompositeOperation = "source-over";
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i];
      p.vx *= p.drag; p.vy = p.vy * p.drag + p.g; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life--;
      if (p.life <= 0) { P.splice(i, 1); continue; }
      const a = p.life / p.max; x.globalAlpha = Math.min(1, a * 1.4); x.fillStyle = p.c; x.strokeStyle = p.c;
      if (p.shape === "rect") { x.globalCompositeOperation = "source-over"; x.save(); x.translate(p.x, p.y); x.rotate(p.rot); x.scale(1, Math.cos(p.rot * 2)); x.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2); x.restore(); x.globalCompositeOperation = "lighter"; }
      else if (p.shape === "line") { x.lineWidth = p.size; x.beginPath(); x.moveTo(p.x, p.y); x.lineTo(p.x - p.vx * 3, p.y - p.vy * 3); x.stroke(); }
      else { x.beginPath(); x.arc(p.x, p.y, p.size * (p.glow ? 0.6 + a * 0.6 : 1), 0, 6.283); x.fill(); if (p.glow) { x.globalAlpha = a * 0.25; x.beginPath(); x.arc(p.x, p.y, p.size * 3, 0, 6.283); x.fill(); } }
    }
    x.globalAlpha = 1; x.globalCompositeOperation = "source-over";
  }
  return { burst, confetti, sparks, trail, draw, resize };
})();

/* ================================================================ empty state */
const SUGGEST = [["song", "Teardrop"], ["genre", "#shoegaze"], ["artist", "@Khruangbin"], ["similar to", "~Midnight City"], ["genre", "#city pop"], ["song", "Hounds of Love"],
  ["similar to", "~Redbone"], ["genre", "#french house"], ["artist", "@Arca"], ["genre", "#bossa nova"], ["song", "Windowlicker"], ["song", "Pink + White"]];
function scramble(el, text) { el.textContent = text; }
function buildHero() {
  const sug = [...SUGGEST].sort(() => Math.random() - 0.5).slice(0, 5);
  $("#suggest").innerHTML = `<span class="lbl">Try</span>` + sug.map(([k, q], i) => `<button style="animation-delay:${160 + i * 50}ms" data-q="${esc(q)}">${esc(q.replace(/^[#~@]/, ""))}<small>${k}</small></button>`).join("");
}
$("#suggest").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { $("#prompt").value = b.dataset.q; submit(); } });


/* ================================================================ motion layer
   Cursor-reactive covers, magnets, ripples, rolling numbers, word reveals, placeholder typing. */
const ptr = { x: innerWidth / 2, y: innerHeight / 2 };
/* springy tilt: every tiltable element eases toward its target each frame */
const TILTS = new Set();
function makeTilt(el, { max = 14, lift = 1.03, shadow = false } = {}) {
  if (!el || el._tilt) return;
  el.classList.add("tiltable");
  if (!el.querySelector(".glare")) el.insertAdjacentHTML("beforeend", '<div class="glare"></div>');
  const st = el._tilt = { rx: 0, ry: 0, s: 1, trx: 0, try_: 0, ts: 1, max, lift, shadow, el, active: false };
  el.addEventListener("pointermove", e => {
    const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    st.try_ = x * st.max * 2; st.trx = -y * st.max * 2; st.ts = st.lift; st.active = true;
    el.style.setProperty("--gx", `${(x + 0.5) * 100}%`); el.style.setProperty("--gy", `${(y + 0.5) * 100}%`);
    TILTS.add(st);
  });
  el.addEventListener("pointerleave", () => { st.trx = 0; st.try_ = 0; st.ts = 1; st.active = false; TILTS.add(st); });
}
function stepTilts() {
  const m = M();
  for (const st of TILTS) {
    // critically-damped-ish spring toward target
    st.vx = ((st.vx || 0) + (st.trx - st.rx) * 0.16) * 0.72; st.rx += st.vx;
    st.vy = ((st.vy || 0) + (st.try_ - st.ry) * 0.16) * 0.72; st.ry += st.vy;
    st.vs = ((st.vs || 0) + (st.ts - st.s) * 0.18) * 0.7; st.s += st.vs;
    st.el.style.transform = `rotateX(${(st.rx * m).toFixed(2)}deg) rotateY(${(st.ry * m).toFixed(2)}deg) scale(${(1 + (st.s - 1) * m).toFixed(4)})`;
    if (st.shadow) st.el.style.boxShadow = `${(-st.ry * 1.2 * m).toFixed(1)}px ${(18 + st.rx * 1.2 * m).toFixed(1)}px 40px -18px rgba(0,0,0,.7)`;
    if (!st.active && Math.abs(st.rx) < 0.01 && Math.abs(st.ry) < 0.01 && Math.abs(st.s - 1) < 0.0005 && Math.abs(st.vx) < 0.01) {
      st.el.style.transform = ""; if (st.shadow) st.el.style.boxShadow = ""; TILTS.delete(st);
    }
  }
}
/* row covers turn to look at the cursor while it's over their row */
let lookRow = null;
function rowLook(e) {
  const row = e.target.closest && e.target.closest(".row");
  if (row !== lookRow) { if (lookRow) { const c = $(".cov", lookRow); if (c) c.style.transform = ""; } lookRow = row; }
  if (!row || S.motion < 2) return;
  const c = $(".cov", row); if (!c) return;
  const r = c.getBoundingClientRect(), dx = clamp((e.clientX - (r.left + r.width / 2)) / 160, -1, 1), dy = clamp((e.clientY - (r.top + r.height / 2)) / 60, -1, 1);
  c.style.transform = `rotateY(${dx * 28 * M()}deg) rotateX(${-dy * 20 * M()}deg) scale(${1 + 0.12 * M()})`;
}
/* magnetic buttons */
let magEls = [];
function magnets(e) {
  if (S.motion < 3) return;
  for (const el of magEls) {
    const r = el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, dx = e.clientX - cx, dy = e.clientY - cy;
    // pull starts within a short distance of the button's edge and never moves it more than 7px
    const ex = Math.max(0, Math.abs(dx) - r.width / 2), ey = Math.max(0, Math.abs(dy) - r.height / 2), near = Math.hypot(ex, ey) < 28;
    el.style.translate = near ? `${clamp(dx * 0.18, -7, 7) * M()}px ${clamp(dy * 0.25, -6, 6) * M()}px` : "0 0";
  }
}
addEventListener("pointermove", e => { ptr.x = e.clientX; ptr.y = e.clientY; magnets(e); rowLook(e); }, { passive: true });
/* ripples + a few sparks on every press */
addEventListener("pointerdown", e => {
  if (S.motion === 0) return;
  const host = e.target.closest("button,.row,.li,.ui,.chip,.dbtn,a.dbtn,.ptab");
  if (!host || host.closest("#cf,#imm") || host.classList.contains("sw")) return;
  // only make it a positioning context if it isn't one already (absolute buttons must stay put)
  host.classList.add(getComputedStyle(host).position === "static" ? "rh" : "rh-keep");
  const r = host.getBoundingClientRect(), size = Math.max(r.width, r.height) * 2.2, rp = document.createElement("span");
  rp.className = "ripple"; rp.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
  host.append(rp); setTimeout(() => rp.remove(), 650);
  if (host.matches("button,.chip,.dbtn")) FX.sparks(e.clientX, e.clientY, 7);
});
/* rolling numbers: changed characters slide up into place */
function roll(el, text) {
  text = String(text);
  if (!el || el._t === text) return;
  const old = el._t || ""; el._t = text;
  if (S.motion === 0 || !old) { el.textContent = text; return; }
  el.classList.add("roller");
  el.innerHTML = [...text].map((ch, i) => `<span class="d${old[i] !== ch || old.length !== text.length ? " in" : ""}">${esc(ch)}</span>`).join("");
}
/* word-by-word reveal */
function reveal(el, text, delay = 0) {
  if (!el) return;
  if (S.motion === 0) { el.textContent = text; return; }
  el.innerHTML = String(text).split(/(\s+)/).map((w, i) => /^\s+$/.test(w) ? w : `<span class="w" style="--i:${Math.floor(i / 2) + delay}">${esc(w)}</span>`).join("");
}
/* the search box types out ideas while it's empty */
const PLACEHOLDERS = { search: ["Teardrop", "Kate Bush", "Midnight City", "Nujabes", "Hounds of Love", "Bonobo"], tag: ["dream pop", "city pop", "shoegaze", "bossa nova", "french house"], like: ["Redbone", "Nights", "Archangel", "Glory Box"], artist: ["Khruangbin", "Arca", "Portishead", "Caribou"] };
let phTimer = 0;
function typePlaceholders() {
  clearTimeout(phTimer);
  const list = PLACEHOLDERS[S.mode] || PLACEHOLDERS.search; let i = 0, j = 0, del = false;
  const prefix = { search: "", tag: "Genre: ", like: "Similar to ", artist: "Artist: " }[S.mode] || "";
  const step = () => {
    if (S.motion === 0) { prompt.placeholder = { search: "Song or artist", tag: "Genre or mood", like: "A song, to find similar ones", artist: "Artist name" }[S.mode]; return; }
    const word = list[i % list.length];
    if (!del) { j++; if (j >= word.length) { del = true; phTimer = setTimeout(step, 1600); prompt.placeholder = prefix + word; return; } }
    else { j--; if (j <= 0) { del = false; i++; } }
    prompt.placeholder = prefix + word.slice(0, j) + (j < word.length ? "▍" : "");
    phTimer = setTimeout(step, del ? 35 : 75);
  };
  step();
}
/* sliding indicator under the active search mode */
function placeModePill() {
  const on = $(".mode.on"), pill = $(".mpill"); if (!on || !pill) return;
  pill.style.width = on.offsetWidth + "px"; pill.style.transform = `translateX(${on.offsetLeft}px)`;
}

/* ================================================================ composer */
const prompt = $("#prompt");
function autoGrow() { prompt.style.height = "auto"; prompt.style.height = Math.min(160, prompt.scrollHeight) + "px"; }
prompt.addEventListener("input", () => {
  autoGrow();
  const c = prompt.value.trimStart()[0];
  const m = c === "#" ? "tag" : c === "~" ? "like" : c === "@" ? "artist" : null;
  if (m) setMode(m, false);
});
prompt.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(); } if (e.key === "Escape") prompt.blur(); });
$("#send").addEventListener("click", submit);
function setMode(m, focus = true) {
  S.mode = m;
  $$(".mode").forEach(b => b.classList.toggle("on", b.dataset.mode === m));
  placeModePill(); typePlaceholders();
  if (focus) prompt.focus();
}
$("#modes").addEventListener("click", e => { const b = e.target.closest(".mode"); if (b) setMode(b.dataset.mode); });

async function leaveEmptyState() { body.classList.remove("empty"); }
function parseQuery(raw) {
  let q = raw.trim(), mode = S.mode;
  if (q[0] === "#") { mode = "tag"; q = q.slice(1).trim(); }
  else if (q[0] === "~") { mode = "like"; q = q.slice(1).trim(); }
  else if (q[0] === "@") { mode = "artist"; q = q.slice(1).trim(); }
  return { q, mode };
}
async function submit() {
  const raw = prompt.value; const { q, mode } = parseQuery(raw);
  if (!q) { prompt.animate([{ transform: "translateX(0)" }, { transform: "translateX(-10px)" }, { transform: "translateX(9px)" }, { transform: "translateX(-5px)" }, { transform: "none" }], { duration: 400 }); return; }
  const fromRect = prompt.getBoundingClientRect();
  prompt.value = ""; autoGrow();
  await leaveEmptyState();
  if (mode === "tag") runTag(q, fromRect);
  else if (mode === "like") runLikeText(q, fromRect);
  else if (mode === "artist") runArtist({ artist: q }, fromRect);
  else runSearch(q, fromRect);
  if (mode !== "search") setMode("search", false);
}

/* ================================================================ turns */
const thread = $("#thread");
// Search and artist lists are menus to pick from: a click plays that one song, then autoplay.
// Genre / similar / recommendation lists are already stations, so a click plays on through them.
const STATION_KINDS = new Set(["genre", "similar", "blend", "foryou", "album"]);
function addTurn({ kind, label, text, title, run, fromRect }) {
  body.classList.remove("empty");
  const id = uid();
  const el = document.createElement("section"); el.className = "turn"; el.dataset.id = id; el.dataset.kind = kind;
  S.listMeta.set(id, { kind, title });
  el.innerHTML = `<div class="qb-wrap"><div class="qb"><span class="k">${esc(label)}</span>${esc(text)}</div></div>
    <div class="resp"><div class="rhead"><div class="ttl"></div><div class="meta"></div><div class="grow"></div></div>
    <div class="loading-msg">Searching…</div>
    <div class="rows">${Array.from({ length: 5 }, () => '<div class="skel"><i></i><i class="c"></i><i></i><i></i></div>').join("")}</div></div>`;
  thread.append(el);
  const qb = $(".qb", el);
  if (fromRect && S.motion > 0) {
    qb.style.animation = "none";
    const last = qb.getBoundingClientRect();
    qb.animate([{ transform: `translate(${fromRect.left - last.left}px,${fromRect.top - last.top}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: SPR_SOFT.ms, easing: SPR_SOFT.easing });
  }
  reveal($(".ttl", el), title);
  requestAnimationFrame(() => thread.scrollTo({ top: thread.scrollHeight, behavior: S.motion ? "smooth" : "auto" }));
  Promise.resolve().then(run).then(res => renderTurnResult(el, id, title, res)).catch(err => {
    $(".loading-msg", el)?.remove();
    $(".rows", el).innerHTML = `<div class="err"><b>That didn't load.</b>${esc(err.message || err)}</div>`;
  });
  return el;
}
function renderTurnResult(el, id, title, res) {
  const tracks = (res && res.tracks) || [];
  S.lists.set(id, tracks);
  $(".loading-msg", el)?.remove();
  const mains = tracks.filter(t => !t.vof).length, folded = tracks.length - mains;
  $(".meta", el).textContent = `${mains} song${mains === 1 ? "" : "s"}${folded ? ` · ${folded} more version${folded === 1 ? "" : "s"} folded in` : ""}${res.via && res.via.length ? " · " + res.via.join(", ") : ""}`;
  const head = $(".rhead", el);
  if (res && res.top) renderTopResult(el, res.top);
  if (tracks.length) {
    head.insertAdjacentHTML("beforeend", `<button class="rbtn" data-act="playall">${IC.play}Play all</button><button class="rbtn" data-act="addall">${IC.plus}Add all</button>`);
    $(".rows", el).innerHTML = rowsHTML(tracks, id);
    $$(".rhead .rbtn", el).forEach((b, i) => b.animate([{ opacity: 0, transform: `translateY(${8 * M()}px) scale(.9)` }, { opacity: 1, transform: "none" }], { duration: 450, delay: 120 + i * 60, easing: SPR.easing, fill: "backwards" }));
  } else {
    $(".rows", el).innerHTML = `<div class="err"><b>No matches.</b>Try fewer words, or search by genre with #.</div>`;
  }
  requestAnimationFrame(() => thread.scrollTo({ top: el.offsetTop - (parseFloat(getComputedStyle(thread).scrollPaddingTop) || 0) - 10, behavior: S.motion ? "smooth" : "auto" }));
}
/* Spotify-style top result: the album, artist or song the search most likely meant */
function renderTopResult(el, top) {
  const kindLabel = top.kind === "album" ? (top.type === "single" ? "Single" : top.type === "ep" ? "EP" : "Album") : top.kind === "artist" ? "Artist" : "Song";
  const sub = top.kind === "artist" ? `${(top.fans || 0).toLocaleString()} fans` : [top.artist, top.year, top.kind === "album" && top.nb ? `${top.nb} songs` : ""].filter(Boolean).map(esc).join(" · ");
  const card = document.createElement("div");
  card.className = "topres" + (top.kind === "artist" ? " artist" : "");
  card.innerHTML = `<div class="tr-cov tiltable"><img src="${img(top.cover)}" alt=""><i class="glare"></i></div>
    <div class="tr-meta"><div class="tr-k">Top result · ${kindLabel}</div><div class="tr-t">${esc(top.title)}</div><div class="tr-s">${sub}</div>
      <div class="tr-acts"><button class="pbtn" data-tr="play">${IC.play}Play</button>${top.kind !== "track" ? `<button class="rbtn" data-tr="open">${top.kind === "album" ? "Open album" : "All songs"}</button>` : ""}</div></div>`;
  $(".rows", el).before(card);
  makeTilt($(".tr-cov", card), { max: 12, lift: 1.04, shadow: true });
  const open = () => top.kind === "album" ? runAlbum(top) : top.kind === "artist" ? runArtist({ artist: top.title, artistId: top.id }) : select(top.track, $(".tr-cov", card));
  card.addEventListener("click", e => { if (!e.target.closest("[data-tr]")) open(); });
  $("[data-tr=open]", card) && ($("[data-tr=open]", card).onclick = open);
  $("[data-tr=play]", card).onclick = async e => {
    e.stopPropagation();
    if (top.kind === "album") { const r = await api(`album?id=${enc(top.id)}`).catch(() => null); const tr = (r && r.tracks) || top.lead; if (tr.length) playList(tr, 0, { kind: "album", label: top.title }); }
    else if (top.kind === "artist") { const r = await api(`artist?artist=${enc(top.title)}&artistId=${enc(top.id)}`).catch(() => null); const tr = (r && r.tracks) || top.lead; if (tr.length) playList(tr, 0, { kind: "genre", label: top.title }); }
    else playList([top.track], 0, { kind: "search", label: top.title });
  };
}
function runAlbum(a, fromRect) {
  addTurn({ kind: "album", label: "Album", text: `${a.title}${a.artist ? " · " + a.artist : ""}`, title: a.title, fromRect, run: () => api(`album?id=${enc(a.id)}`) });
}
/* Rows, with each song's other versions folded into a collapsible group under its main version */
function rowsHTML(tracks, listId) {
  let html = "", n = 0, i = 0;
  while (i < tracks.length) {
    const t = tracks[i];
    if (t.vof) { i++; continue; }                 // an orphan version (its main one isn't in this list) is skipped
    html += rowHTML(t, i, listId, ++n);
    const kids = [];
    let j = i + 1;
    while (j < tracks.length && tracks[j].vof === t.key) kids.push(j++);
    if (kids.length) html += `<div class="vgrp" data-of="${esc(t.key)}"><div class="vgrp-in">${kids.map((k, m) => rowHTML(tracks[k], k, listId, 0, m)).join("")}</div></div>`;
    i = j;
  }
  return html;
}
function rowHTML(t, i, listId, num = i + 1, childIx = -1) {
  const inPl = inActive(t.key), playing = S.cur && S.cur.key === t.key, child = childIx >= 0;
  const vchip = t.versions ? `<button class="vchip" data-act="versions" aria-expanded="false" title="Other versions of this song">${t.versions} version${t.versions === 1 ? "" : "s"}<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="m6 9 6 6 6-6"/></svg></button>` : "";
  return `<div class="row${playing ? " playing" : ""}${child ? " vchild" : ""}" style="--i:${child ? childIx : Math.min(num, 24)}" data-key="${esc(t.key)}" data-list="${listId}" data-idx="${i}">
  <div class="idx">${child ? `<svg class="vtick" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 4v9a4 4 0 0 0 4 4h8"/></svg>` : num}</div>
  <div class="cov" data-act="play"><img loading="lazy" decoding="async" src="${img(t.cover)}" alt=""></div>
  <div class="tt"><div class="t${vchip ? " hasv" : ""}">${vchip ? `<span class="tx">${esc(t.title)}</span>${vchip}` : esc(t.title)}</div><div class="a">${t.explicit ? '<span class="ex">E</span>' : ""}${esc(t.artist)}</div></div>
  <div class="alb">${esc(t.album)}${t.year ? ` <span class="yr">· ${esc(t.year)}</span>` : ""}</div>
  <div class="dur">${t.duration ? fmt(t.duration) : ""}</div>
  <div class="acts"><button class="ib play" data-act="play" aria-label="Play">${IC.play}</button><button class="ib add${inPl ? " done" : ""}" data-act="add" aria-label="Add to playlist">${inPl ? IC.check : IC.plus}</button><button class="ib more" data-act="more" aria-label="More">${IC.more || "⋯"}</button></div></div>`;
}
/* Play a song the way its list implies (see STATION_KINDS). */
function toggleVersions(row) {
  const g = row.nextElementSibling; if (!g || !g.classList.contains("vgrp")) return;
  const open = !g.classList.contains("open"), chip = $(".vchip", row);
  g.classList.toggle("open", open); row.classList.toggle("vopen", open); chip && chip.setAttribute("aria-expanded", open);
  if (open && S.motion > 0) $$(".row", g).forEach((r, k) => r.animate([{ opacity: 0, transform: `translateX(${-14 * M()}px)` }, { opacity: 1, transform: "none" }], { duration: 420, delay: 40 + k * 28, easing: SPR.easing, fill: "backwards" }));
}
function playFrom(listId, list, idx) {
  const meta = S.listMeta.get(listId) || { kind: "search", title: "" };
  if (STATION_KINDS.has(meta.kind)) {          // play through main versions; a picked version plays in its song's place
    const pick = list[idx], plays = list.filter(t => !t.vof || t === pick);
    if (pick.vof) { const p = plays.findIndex(t => t.key === pick.vof); if (p >= 0) plays.splice(p, 1); }
    playList(plays, plays.indexOf(pick), { kind: "list", label: meta.title });
  }
  else playList([list[idx]], 0, { kind: "single", label: meta.title || "" });
}
document.addEventListener("load", e => { if (e.target.tagName === "IMG") e.target.classList.add("ld"); }, true);
document.addEventListener("error", e => { if (e.target.tagName === "IMG") { e.target.style.visibility = "hidden"; } }, true);

thread.addEventListener("click", e => {
  const turnEl = e.target.closest(".turn"); if (!turnEl) return;
  const list = S.lists.get(turnEl.dataset.id) || [];
  const hb = e.target.closest(".rhead [data-act]");
  if (hb) {
    const mains = list.filter(t => !t.vof);            // folded versions stay out of "all"
    if (hb.dataset.act === "playall") playList(mains, 0, { kind: "list", label: (S.listMeta.get(turnEl.dataset.id) || {}).title });
    if (hb.dataset.act === "addall") addMany(mains, hb);
    return;
  }
  const row = e.target.closest(".row"); if (!row) return;
  const t = list[+row.dataset.idx]; if (!t) return;
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "versions") { toggleVersions(row); return; }
  if (act === "play") { playFrom(turnEl.dataset.id, list, +row.dataset.idx); select(t, row, list, false, turnEl.dataset.id); }
  else if (act === "add") addToPlaylist(t, $(".cov", row));
  else if (act === "more") select(t, row, list, false, turnEl.dataset.id);
  else select(t, row, list, true, turnEl.dataset.id);
});
thread.addEventListener("dblclick", e => {
  const row = e.target.closest(".row"); if (!row || e.target.closest("button")) return;
  const list = S.lists.get(row.dataset.list) || []; playFrom(row.dataset.list, list, +row.dataset.idx);
});

/* ---- runners */
const cap = x => x ? x[0].toUpperCase() + x.slice(1) : x;
function runSearch(q, fromRect) { addTurn({ kind: "search", label: "Search", text: q, title: `Results for “${q}”`, fromRect, run: () => api(`search?q=${enc(q)}`) }); }
function runTag(tag, fromRect) { addTurn({ kind: "genre", label: "Genre", text: tag, title: cap(tag), fromRect, run: () => api(`bytag?tag=${enc(tag)}`) }); }
function runTags(tags) {
  addTurn({ kind: "blend", label: "Genres", text: tags.join(" + "), title: tags.map(cap).join(" + "), run: async () => {
    const res = await Promise.all(tags.map(t => api(`bytag?tag=${enc(t)}`).catch(() => ({ tracks: [] }))));
    // Tracks appearing under several tags go first, then a round-robin of the rest.
    const count = new Map(); res.forEach(r => r.tracks.forEach(t => count.set(t.key, (count.get(t.key) || 0) + 1)));
    const both = [], seen = new Set(), rr = [];
    res.forEach(r => r.tracks.forEach(t => { if (count.get(t.key) > 1 && !seen.has(t.key)) { seen.add(t.key); both.push(t); } }));
    for (let i = 0; i < 40; i++) res.forEach(r => { const t = r.tracks[i]; if (t && !seen.has(t.key)) { seen.add(t.key); rr.push(t); } });
    return { tracks: [...both, ...rr].slice(0, 45), via: ["mixed from each genre"] };
  } });
}
function runLike(t, fromRect) {
  addTurn({ kind: "similar", label: "Similar to", text: `${t.title} by ${t.artist}`, title: `Similar to “${t.titleShort || t.title}”`, fromRect,
    run: () => api(`similar?artist=${enc(t.artist)}&title=${enc(t.titleShort || t.title)}&artistId=${enc(t.artistId || "")}`) });
}
function runLikeText(q, fromRect) {
  addTurn({ kind: "similar", label: "Similar to", text: q, title: `Similar to “${q}”`, fromRect, run: async () => {
    const s = await api(`search?q=${enc(q)}`); const seed = s.tracks[0];
    if (!seed) return { tracks: [], via: [] };
    const r = await api(`similar?artist=${enc(seed.artist)}&title=${enc(seed.titleShort || seed.title)}&artistId=${enc(seed.artistId || "")}`);
    return { tracks: [seed, ...r.tracks], via: [`based on ${seed.artist}`, ...r.via] };
  } });
}
function runArtist(t, fromRect) {
  addTurn({ kind: "artist", label: "Artist", text: t.artist, title: t.artist, fromRect, run: () => api(`artist?artist=${enc(t.artist)}&artistId=${enc(t.artistId || "")}`) });
}
function runRecommend() {
  const pl = activePl();
  if (pl.tracks.length < 1) { toast("Add a few songs to this playlist first."); return; }
  const seeds = [...pl.tracks].sort(() => Math.random() - 0.5).slice(0, 5).map(t => ({ artist: t.artist, title: t.titleShort || t.title, artistId: t.artistId }));
  leaveEmptyState().then(() => addTurn({ kind: "foryou", label: "Recommendations", text: `from ${pl.name}`, title: "Recommended for you", run: async () => {
    const r = await post("recommend", { seeds });
    const have = new Set(pl.tracks.map(t => t.key));
    return { tracks: r.tracks.filter(t => !have.has(t.key)), via: r.via };
  } }));
}

/* ================================================================ selection + detail */
function select(t, rowEl, list, scrollRow = true, listId = null) {
  const prevSel = S.sel && S.sel.t.key;
  S.sel = { t, list, listId }; S.detailHidden = false;
  $$(".row.sel").forEach(r => r.classList.remove("sel"));
  if (rowEl) { rowEl.classList.add("sel"); if (scrollRow) rowEl.scrollIntoView({ block: "nearest", behavior: S.motion ? "smooth" : "auto" }); }
  if (!S.cur) applyPalette(t.cover);   // once something plays, the colors belong to it
  if (prevSel === t.key && body.classList.contains("has-sel")) return;
  const wasOpen = body.classList.contains("has-sel");
  body.classList.add("has-sel");
  renderDetail(t);
  if (rowEl && S.motion > 0) flyCoverToDetail(rowEl, t, wasOpen);
}
function deselect() {
  S.detailHidden = !!S.cur;   // closed on purpose: don't pop back open on the next song
  S.sel = null; body.classList.remove("has-sel"); $$(".row.sel").forEach(r => r.classList.remove("sel"));
}
/* The panel follows the song that's playing. Clicking a result shows that one instead,
   until the next song starts. */
function showNowPlaying(t = S.cur, force = false) {
  if (!t) return;
  if (S.detailHidden && !force) return;
  if (!force && innerWidth <= 980 && !body.classList.contains("has-sel")) return;   // don't cover small screens uninvited
  S.detailHidden = false;
  const alreadyShowing = S.sel && S.sel.t.key === t.key && body.classList.contains("has-sel");
  S.sel = { t, list: S.inAuto ? [t] : S.queue, listId: null, now: true };
  $$(".row.sel").forEach(r => r.classList.remove("sel"));
  $$(".row").forEach(r => { if (r.dataset.key === t.key) r.classList.add("sel"); });
  if (alreadyShowing) { refreshNowBadge(); return; }
  const wasOpen = body.classList.contains("has-sel");
  body.classList.add("has-sel");
  renderDetail(t);
  if (S.motion > 0) flyCoverToDetail($("#npSleeve"), t, wasOpen);
}
function refreshNowBadge() {
  const t = S.sel && S.sel.t, box = $("#dNow"); if (!t || !box) return;
  const isNow = S.cur && S.cur.key === t.key;
  box.innerHTML = isNow
    ? `<span class="nowlbl"><i class="eqi"></i>Now playing${S.inAuto ? " · autoplay" : S.ctx && S.ctx.label ? ` · ${esc(S.ctx.label)}` : ""}</span>`
    : S.cur ? `<button class="backnow" id="dBackNow">${IC.arrow.replace("viewBox", 'width="12" height="12" style="transform:rotate(180deg)" viewBox')}Back to now playing: ${esc(S.cur.title)}</button>` : "";
  const bn = $("#dBackNow"); if (bn) bn.onclick = () => showNowPlaying(S.cur, true);
  const pb = $("#dPlay");
  if (pb) pb.innerHTML = isNow ? (S.playing ? IC.pause + "Pause" : IC.play + "Resume") : IC.play + "Play";
}
function flyCoverToDetail(src, t, wasOpen) {
  const srcEl = src && src.classList && src.classList.contains("row") ? $(".cov", src) : src;
  if (!srcEl) return;
  const from = srcEl.getBoundingClientRect(), target = $("#dcov"); if (!target) return;
  target.style.opacity = "0";
  const g = document.createElement("img"); g.className = "ghost"; g.src = img(t.cover); document.body.append(g);
  const dur = wasOpen ? 420 : 600, t0 = performance.now(), ease = x => 1 - Math.pow(1 - x, 4);
  const step = now => {
    const k = clamp((now - t0) / dur, 0, 1), e = ease(k), to = target.getBoundingClientRect();
    g.style.cssText = `left:${lerp(from.left, to.left, e)}px;top:${lerp(from.top, to.top, e)}px;width:${lerp(from.width, to.width, e)}px;height:${lerp(from.height, to.height, e)}px;border-radius:${lerp(4, 6, e)}px`;
    if (k < 1) requestAnimationFrame(step);
    else { target.style.opacity = ""; g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150 }).finished.then(() => g.remove()); }
  };
  requestAnimationFrame(step);
}
function playSelected() {
  if (!S.sel) return;
  if (S.cur && S.sel.t.key === S.cur.key) return togglePlay();
  const i = Math.max(0, S.sel.list.findIndex(x => x.key === S.sel.t.key));
  if (S.sel.listId) playFrom(S.sel.listId, S.sel.list, i); else playList([S.sel.t], 0, { kind: "single" });
}
function renderDetail(t) {
  const inner = $("#detailInner"), inPl = inActive(t.key), ext = t.src === "it" ? "Apple Music" : "Deezer";
  inner.innerHTML = `
    <button class="dclose" id="dClose" aria-label="Close">${IC.x}</button>
    <div class="dnow" id="dNow"></div>
    <div class="dcov-wrap"><div class="dcov" id="dcov"><img src="${img(t.coverXL || t.cover)}" alt=""></div></div>
    <div class="dtitle" id="dTitle"></div>
    <button class="dartist" id="dArtist">${esc(t.artist)}</button>
    <div class="dmeta">${t.album ? `<span>${esc(t.album)}</span>` : ""}${t.year ? `<span>${esc(t.year)}</span>` : ""}${t.duration ? `<span>${fmt(t.duration)}</span>` : ""}${t.genre ? `<span>${esc(t.genre)}</span>` : ""}</div>
    <div class="dacts">
      <button class="dbtn pri" id="dPlay">${IC.play}Play</button>
      <button class="dbtn" id="dAdd">${inPl ? IC.check + "In playlist" : IC.plus + "Add to playlist"}</button>
      <button class="dbtn" id="dLike">Similar songs</button>
      <button class="dbtn" id="dMore">More by artist</button>
      <a class="dbtn" href="${esc(t.link)}" target="_blank" rel="noopener">${IC.ext}${ext}</a>
      <a class="dbtn" href="https://www.youtube.com/results?search_query=${enc(t.artist + " " + t.title)}" target="_blank" rel="noopener">${IC.ext}YouTube</a>
    </div>
    <div class="tabs" id="dTabs"><button class="on" data-tab="vibes">Tags</button><button data-tab="lyrics">Lyrics</button><button data-tab="notes">Liner notes</button><span class="pill"></span></div>
    <div id="dPane"></div>`;
  inner.scrollTop = 0;
  reveal($("#dTitle"), t.title, 2);
  $$(".dmeta span", inner).forEach((b, i) => b.style.setProperty("--i", i));
  $$(".dacts > *", inner).forEach((b, i) => b.style.setProperty("--i", i));
  makeTilt($("#dcov"), { max: 13, lift: 1.025, shadow: true });
  $("#dClose").onclick = deselect;
  $("#dPlay").onclick = playSelected;
  $("#dAdd").onclick = () => addToPlaylist(t, $("#dcov"));
  $("#dLike").onclick = () => runLike(t, $("#dLike").getBoundingClientRect());
  $("#dMore").onclick = $("#dArtist").onclick = () => runArtist(t, $("#dArtist").getBoundingClientRect());
  setTab(S.detailTab === "notes" && S.prefs.shop === false ? "vibes" : (S.detailTab || "vibes"), t);
  refreshNowBadge();
  window.VID && VID.detail(t);
  $("#dTabs").onclick = e => { const b = e.target.closest("button"); if (b) setTab(b.dataset.tab, t); };
}
function setTab(tab, t) {
  const tabs = $("#dTabs"); if (!tabs) return;
  S.detailTab = tab;
  $$("button", tabs).forEach(b => b.classList.toggle("on", b.dataset.tab === tab));
  const on = $("button.on", tabs), pill = $(".pill", tabs);
  pill.style.width = on.offsetWidth + "px"; pill.style.transform = `translateX(${on.offsetLeft}px)`;
  if (tab === "vibes") loadVibes(t); else if (tab === "notes") window.LN ? LN.load($("#dPane"), t) : null; else loadLyricsInto($("#dPane"), t);
}
async function loadVibes(t) {
  const pane = $("#dPane");
  pane.innerHTML = `<div class="dempty">Loading tags…</div>`;
  let tags = S.tagCache.get(t.key);
  if (!tags) {
    try { tags = (await api(`tags?artist=${enc(t.artist)}&title=${enc(t.titleShort || t.title)}&albumId=${enc(t.albumId || "")}&genre=${enc(t.genre || "")}`)).tags; S.tagCache.set(t.key, tags); }
    catch (e) { tags = []; }
  }
  if (!S.sel || S.sel.t.key !== t.key || !$("#dTabs button.on[data-tab=vibes]")) return;
  if (!tags.length) { pane.innerHTML = `<div class="dempty">No tags found for this song. Try “Similar songs” instead.</div>`; return; }
  const max = Math.max(...tags.map(x => x.weight)) || 1;
  pane.innerHTML = `<div class="chips" id="chips">${tags.map((x, i) => `<button class="chip${x.weight / max > 0.55 ? " strong" : ""}" data-tag="${esc(x.name)}" title="From ${esc(x.sources.join(", "))}" style="--i:${i};--w:${(x.weight / max).toFixed(2)}">${esc(x.name)}</button>`).join("")}</div>
    <div class="multi" id="multi">Click a tag to search it. Shift-click to combine several.</div>`;
  $("#chips").onclick = e => {
    const c = e.target.closest(".chip"); if (!c) return;
    if (e.shiftKey || e.metaKey || e.ctrlKey || $$(".chip.picked").length) {
      c.classList.toggle("picked");
      updateMulti();
    } else {
      const r = c.getBoundingClientRect(); FX.burst(r.left + r.width / 2, r.top + r.height / 2, { n: Math.round(14 * M()), speed: 5, life: 26 });
      runTag(c.dataset.tag, r);
    }
  };
}
function updateMulti() {
  const picked = $$(".chip.picked").map(c => c.dataset.tag), m = $("#multi");
  if (!picked.length) { m.textContent = "Click a tag to search it. Shift-click to combine several."; return; }
  m.innerHTML = `<button class="dbtn pri" id="blendGo" style="height:32px;padding:0 12px">Search ${picked.length} tag${picked.length > 1 ? "s" : ""} together</button><button class="rbtn" id="blendClr">Clear</button>`;
  $("#blendGo").onclick = () => { runTags(picked); $$(".chip.picked").forEach(c => c.classList.remove("picked")); updateMulti(); };
  $("#blendClr").onclick = () => { $$(".chip.picked").forEach(c => c.classList.remove("picked")); updateMulti(); };
}
async function getLyrics(t) {
  if (S.lyrCache.has(t.key)) return S.lyrCache.get(t.key);
  const r = await api(`lyrics?artist=${enc(t.artist)}&title=${enc(t.titleShort || t.title)}&album=${enc(t.album || "")}&duration=${t.duration || 0}`).catch(() => ({ plain: "" }));
  S.lyrCache.set(t.key, r); return r;
}
async function loadLyricsInto(pane, t, big = false) {
  if (!pane) return;
  pane.innerHTML = `<div class="dempty">Loading lyrics…</div>`;
  const r = await getLyrics(t);
  if (big ? !(S.cur && S.cur.key === t.key) : !(S.sel && S.sel.t.key === t.key)) return;
  if (!r.plain) { pane.innerHTML = `<div class="dempty">${r.instrumental ? "Instrumental." : "No lyrics found on LRCLIB."}</div>`; return; }
  pane.innerHTML = `<div class="lyr">${r.plain.split("\n").map((l, i) => `<span class="ln" style="--i:${Math.min(i, 60)}">${esc(l) || "&nbsp;"}</span>`).join("")}</div>`;
}
/* ================================================================ playlists */
function addToPlaylist(t, fromEl) {
  const pl = activePl();
  if (pl.tracks.some(x => x.key === t.key)) {
    toast(`Already in ${pl.name}`, t.cover);
    return;
  }
  pl.tracks.push(slimTrack(t)); save(); bgFetch([t]);
  flyToLib(fromEl, t.cover, () => { bumpCount(); if (body.classList.contains("lib-open")) renderLib(true); });
  refreshAddButtons();
  toast(`Added to ${pl.name}`, t.cover);
}
function addMany(list, btn) {
  const pl = activePl(), have = new Set(pl.tracks.map(t => t.key)); let n = 0;
  const fresh = list.filter(t => !have.has(t.key)); fresh.forEach(t => { pl.tracks.push(slimTrack(t)); n++; }); bgFetch(fresh);
  if (!n) { toast("All of these are already in the playlist."); return; }
  save();
  const turnEl = btn.closest(".turn"); const covs = $$(".row .cov", turnEl).slice(0, 8);
  covs.forEach((c, i) => setTimeout(() => flyToLib(c, list[i]?.cover, i === covs.length - 1 ? () => { bumpCount(); if (body.classList.contains("lib-open")) renderLib(true); } : null), i * 70));
  refreshAddButtons();
  toast(`Added ${n} songs to ${pl.name}`);
}
function bgFetch(tracks) {
  if (!fullOn() || !S.prefs.fullPlaylist) return;
  tracks.forEach(t => post("full/start", { key: t.key, artist: t.artist, title: t.titleShort || t.title, duration: t.duration, background: true }).catch(() => {}));
}
function refreshAddButtons() {
  $$(".row").forEach(r => {
    const b = $(".ib.add", r); if (!b) return; const on = inActive(r.dataset.key);
    if (on !== b.classList.contains("done")) { b.classList.toggle("done", on); b.innerHTML = on ? IC.check : IC.plus; 
      if (on) b.animate([{ transform: "scale(.6)" }, { transform: "none" }], { duration: SPR.ms, easing: SPR.easing }); }
  });
  if (S.sel) { const b = $("#dAdd"); if (b) b.innerHTML = inActive(S.sel.t.key) ? IC.check + "In playlist" : IC.plus + "Add to playlist"; }
}
function flyToLib(fromEl, cover, done) {
  if (!fromEl || S.motion === 0) { done && done(); return; }
  const from = fromEl.getBoundingClientRect(), open = body.classList.contains("lib-open");
  const to = (open ? ($("#llist .li:last-child") || $("#llist")) : $("#btnLib .count")).getBoundingClientRect();
  const fl = document.createElement("div"); fl.className = "flyer"; fl.innerHTML = `<img src="${img(cover)}" alt="">`; document.body.append(fl);
  const s0 = Math.min(from.width, 96), s1 = open ? 40 : 16;
  const x0 = from.left + from.width / 2, y0 = from.top + from.height / 2, x1 = to.left + to.width / 2, y1 = open ? to.bottom : to.top + to.height / 2;
  const cx = lerp(x0, x1, 0.45) + rand(-60, 60) * M(), cy = Math.min(y0, y1) - (140 + rand(0, 80)) * M(), dur = 780, t0 = performance.now(), spin = rand(200, 420) * M() * (Math.random() < 0.5 ? -1 : 1);
  FX.burst(x0, y0, { n: Math.round(10 * M()), speed: 4, life: 22 });
  const step = now => {
    const k = clamp((now - t0) / dur, 0, 1), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    const x = (1 - e) * (1 - e) * x0 + 2 * (1 - e) * e * cx + e * e * x1, y = (1 - e) * (1 - e) * y0 + 2 * (1 - e) * e * cy + e * e * y1, sz = lerp(s0, s1, e);
    fl.style.cssText = `left:${x - sz / 2}px;top:${y - sz / 2}px;width:${sz}px;height:${sz}px;transform:rotate(${spin * e}deg);opacity:${k > 0.9 ? (1 - k) / 0.1 : 1}`;
    if (Math.random() < 0.75) FX.trail(x, y);
    if (k < 1) requestAnimationFrame(step); else { fl.remove(); FX.burst(x1, y1, { n: Math.round(20 * M()), speed: 5.5, life: 28 }); FX.confetti(x1, y1, 22); done && done(); }
  };
  requestAnimationFrame(step);
}
function bumpCount() {
  const n = activePl().tracks.length; roll($("#libCount"), n);
  $("#btnLib .count").animate([{ transform: "scale(1)" }, { transform: `scale(${1 + 0.3 * M()})` }, { transform: "scale(1)" }], { duration: 450, easing: SPR.easing });
}
function toggleLib(force) {
  const open = force ?? !body.classList.contains("lib-open");
  body.classList.toggle("lib-open", open);
  root.style.setProperty("--libW", open && innerWidth > 1180 ? "380px" : "0px");
  if (open) renderLib();
}
function renderLib(keepScroll = false) {
  const pl = activePl(), list = $("#llist"), st = list.scrollTop;
  $("#lname").value = pl.name;
  const secs = pl.tracks.reduce((a, t) => a + (t.duration || 0), 0);
  $("#lstat").textContent = `${pl.tracks.length} song${pl.tracks.length === 1 ? "" : "s"}${secs ? ` · ${Math.floor(secs / 3600) ? Math.floor(secs / 3600) + "h " : ""}${Math.floor(secs / 60) % 60}m` : ""}`;
  $("#ptabs").innerHTML = S.lib.playlists.map((p, i) => `<button class="ptab${p.id === pl.id ? " on" : ""}" style="--i:${i}" data-id="${p.id}">${esc(p.name)} · ${p.tracks.length}</button>`).join("") + `<button class="ptab" data-new="1">+ new</button>`;
  if (!pl.tracks.length) {
    list.innerHTML = `<div class="lempty"><b>This playlist is empty.</b>Use + on any song to add it here.</div>`;
  } else {
    list.innerHTML = pl.tracks.map((t, i) => `<div class="li${S.cur && S.cur.key === t.key ? " playing" : ""}" data-i="${i}" style="--i:${keepScroll ? 0 : Math.min(i, 25)}${keepScroll ? ";animation:none" : ""}">
      <div class="h" data-drag aria-label="Drag to reorder">${IC.grip}</div>
      <div class="c"><img src="${img(t.cover)}" alt="" loading="lazy"></div>
      <div style="min-width:0"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist)}</div></div>
      <button class="x" aria-label="Remove">${IC.x}</button></div>`).join("");
    if (keepScroll) { const last = list.lastElementChild; last && (last.style.animation = ""); list.scrollTop = list.scrollHeight; }
    else list.scrollTop = st;
  }
  roll($("#libCount"), pl.tracks.length);
}
$("#btnLib").onclick = () => toggleLib();
$("#btnPlm").onclick = () => LIB.open();
$("#lManage").onclick = () => LIB.open(S.lib.active);
$("#lClose").onclick = () => toggleLib(false);
$("#lname").addEventListener("change", e => { activePl().name = e.target.value.trim() || "Untitled"; save(); renderLib(); });
$("#ptabs").addEventListener("click", e => {
  const b = e.target.closest(".ptab"); if (!b) return;
  if (b.dataset.new) return newPlaylist();
  S.lib.active = b.dataset.id; save(); renderLib(); refreshAddButtons(); bumpCount();
});
function newPlaylist(name) {
  const p = { id: "pl-" + uid(), name: name || `Playlist ${S.lib.playlists.length + 1}`, created: Date.now(), tracks: [] };
  S.lib.playlists.push(p); S.lib.active = p.id; save(); renderLib(); refreshAddButtons(); bumpCount();
  setTimeout(() => { $("#lname").focus(); $("#lname").select(); }, 50);
}
$("#llist").addEventListener("click", e => {
  const li = e.target.closest(".li"); if (!li || e.target.closest("[data-drag]")) return;
  const i = +li.dataset.i, pl = activePl();
  if (e.target.closest(".x")) {
    li.classList.add("bye");
    setTimeout(() => { const k = pl.tracks[i]?.key; pl.tracks.splice(i, 1); save(); renderLib(true); roll($("#libCount"), pl.tracks.length); refreshAddButtons(); void k; }, 420);
    return;
  }
  playList(pl.tracks, i, { kind: "playlist", label: pl.name });
});
/* drag to reorder */
$("#llist").addEventListener("pointerdown", e => {
  const h = e.target.closest("[data-drag]"); if (!h) return;
  e.preventDefault();
  const li = h.closest(".li"), list = $("#llist"), items = $$(".li", list), from = items.indexOf(li);
  const rects = items.map(x => x.getBoundingClientRect()), hgt = rects[from].height + 0; let to = from;
  const y0 = e.clientY; li.classList.add("drag"); items.forEach(x => x !== li && x.classList.add("shift"));
  h.setPointerCapture(e.pointerId);
  const move = ev => {
    const dy = ev.clientY - y0; li.style.transform = `translateY(${dy}px)`;
    const cy = rects[from].top + rects[from].height / 2 + dy;
    to = rects.findIndex(r => cy < r.top + r.height / 2); if (to === -1) to = items.length - 1; else if (to > from) to -= 1;
    to = clamp(to, 0, items.length - 1);
    items.forEach((x, i) => { if (x === li) return; let off = 0; if (from < to && i > from && i <= to) off = -hgt; if (from > to && i < from && i >= to) off = hgt; x.style.transform = off ? `translateY(${off}px)` : ""; });
  };
  const up = () => {
    h.removeEventListener("pointermove", move); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up);
    const pl = activePl();
    if (to !== from) { const [m] = pl.tracks.splice(from, 1); pl.tracks.splice(to, 0, m); save(); if (S.queue === pl.tracks && S.cur) S.qi = pl.tracks.findIndex(t => t.key === S.cur.key); }
    li.style.transition = `transform 380ms ${SPR.easing}`;
    li.style.transform = `translateY(${rects[to].top - rects[from].top}px)`;
    setTimeout(() => { renderLib(); $$(".li", list).forEach(x => (x.style.animation = "none")); }, 300);
  };
  h.addEventListener("pointermove", move); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
});
$("#lPlay").onclick = () => { const pl = activePl(); if (pl.tracks.length) playList(pl.tracks, 0, { kind: "playlist", label: pl.name }); };
$("#lShuf").onclick = () => { const pl = activePl(); if (!pl.tracks.length) return; S.shuffle = true; $("#bShuffle").classList.add("on"); playList(pl.tracks, (Math.random() * pl.tracks.length) | 0, { kind: "playlist", label: pl.name }); };
$("#lRec").onclick = runRecommend;
$("#lMore").onclick = e => {
  menu(e.currentTarget, [
    ["New playlist", () => newPlaylist()],
    ["Rename", () => { $("#lname").focus(); $("#lname").select(); }],
    ["Duplicate", () => { const p = activePl(); newPlaylist(p.name + " (copy)"); activePl().tracks = p.tracks.map(t => ({ ...t })); save(); renderLib(); }],
    ["Cover Flow", () => openCF()],
    ["Export as JSON", exportLib],
    ["Import JSON…", () => $("#importFile").click()],
    ["Delete this playlist", () => {
      if (S.lib.playlists.length === 1) { activePl().tracks = []; } else { S.lib.playlists = S.lib.playlists.filter(p => p.id !== S.lib.active); S.lib.active = S.lib.playlists[0].id; }
      save(); renderLib(); refreshAddButtons(); bumpCount(); toast("Playlist deleted");
    }, true],
  ]);
};
function exportLib() {
  const blob = new Blob([JSON.stringify(S.lib, null, 1)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `resonance-library-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$("#importFile").addEventListener("change", async e => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const d = JSON.parse(await f.text()); const pls = d.playlists || (Array.isArray(d) ? [{ name: f.name.replace(/\.json$/, ""), tracks: d }] : []);
    let n = 0; pls.forEach(p => { if (Array.isArray(p.tracks)) { S.lib.playlists.push({ id: "pl-" + uid(), name: p.name || "Imported", created: Date.now(), tracks: p.tracks.filter(t => t && t.key && t.title) }); n++; } });
    save(); renderLib(); toast(`Imported ${n} playlist${n === 1 ? "" : "s"}`);
  } catch (err) { toast("That file didn't look like a playlist export."); }
  e.target.value = "";
});
function menu(anchor, items) {
  $("#popmenu")?.remove();
  const m = document.createElement("div"); m.id = "popmenu";
  const r = anchor.getBoundingClientRect();
  m.style.cssText = `position:fixed;z-index:95;top:${r.bottom + 8}px;left:${Math.min(r.left, innerWidth - 230)}px;width:220px;padding:6px;border-radius:16px;background:var(--surface);border:1px solid var(--line);box-shadow:0 20px 50px -20px rgba(0,0,0,.6);transform-origin:top left`;
  m.innerHTML = items.map(([l, , danger], i) => `<button data-i="${i}" style="display:block;width:100%;text-align:left;padding:10px 12px;border-radius:10px;font-size:13.5px;${danger ? "color:var(--accent)" : ""}" onmouseover="this.style.background='var(--hover)'" onmouseout="this.style.background=''">${esc(l)}</button>`).join("");
  document.body.append(m);
  m.animate([{ transform: `translateY(${-6 * M()}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 250, easing: "cubic-bezier(.16,1,.3,1)" });
  m.onclick = e => { const b = e.target.closest("button"); if (!b) return; m.remove(); items[+b.dataset.i][1](); };
  setTimeout(() => addEventListener("pointerdown", function off(ev) { if (!m.contains(ev.target)) { m.remove(); removeEventListener("pointerdown", off); } }), 0);
}

/* ================================================================ playback engine
   Web Audio buffers instead of an <audio> tag, so the preview → full-track handoff
   can be scheduled to the exact sample on the AudioContext clock. */
const E = {
  ctx: null, master: null, layer: null, paused: true, pausedAt: 0, waiting: false,
  init() {
    if (this.ctx) { if (this.ctx.state === "suspended") this.ctx.resume(); return; }
    const C = window.AudioContext || window.webkitAudioContext;
    this.ctx = new C({ latencyHint: "playback" });
    this.master = this.ctx.createGain(); this.master.gain.value = S.prefs.vol;
    AU.an = this.ctx.createAnalyser(); AU.an.fftSize = 2048; AU.an.smoothingTimeConstant = 0.8;
    this.master.connect(AU.an); AU.an.connect(this.ctx.destination);
    AU.freq = new Uint8Array(AU.an.frequencyBinCount); AU.wave = new Uint8Array(AU.an.fftSize);
  },
  get dur() { return this.layer ? this.layer.buf.duration : 0; },
  get kind() { return this.layer ? this.layer.kind : null; },
  pos() { const L = this.layer; if (!L) return 0; if (this.paused) return this.pausedAt; return clamp(L.off0 + (this.ctx.currentTime - L.t0), 0, L.buf.duration); },
  _layer(buf, kind, gain = 1) { const g = this.ctx.createGain(); g.gain.value = gain; g.connect(this.master); return { buf, kind, g, base: gain, src: null, t0: 0, off0: 0 }; },
  _start(L, off, when) {
    const src = this.ctx.createBufferSource(); src.buffer = L.buf; src.connect(L.g);
    L.src = src; L.t0 = when; L.off0 = clamp(off, 0, Math.max(0, L.buf.duration - 0.01));
    src.onended = () => { if (this.layer === L && L.src === src && !this.paused) this._ended(L); };
    src.start(when, L.off0);
  },
  _drop(L, at = 0) {
    if (!L) return;
    if (L.src) { L.src.onended = null; try { L.src.stop(at); } catch (e) { /* already stopped */ } }
    setTimeout(() => { try { L.g.disconnect(); } catch (e) { /* gone */ } }, Math.max(0, (at - this.ctx.currentTime) * 1000) + 250);
  },
  load(buf, kind, off = 0, autoplay = true, gain = 1) {
    this.init();
    const old = this.layer, now = this.ctx.currentTime;
    if (old) { old.g.gain.cancelScheduledValues(now); old.g.gain.setTargetAtTime(0, now, 0.015); this._drop(old, now + 0.09); }
    const L = this._layer(buf, kind, gain); this.layer = L; this.setWaiting(false);
    if (autoplay) { this._start(L, off, now + 0.03); this._setPaused(false); } else { this.pausedAt = off; this._setPaused(true); }
  },
  stop() { if (this.layer) this._drop(this.layer, this.ctx.currentTime + 0.02); this.layer = null; this.pausedAt = 0; this._setPaused(true); },
  play() {
    if (!this.layer || !this.paused) return; this.init();
    if (this.pausedAt >= this.dur - 0.05) this.pausedAt = 0;
    this.layer.g.gain.cancelScheduledValues(this.ctx.currentTime); this.layer.g.gain.setValueAtTime(this.layer.base, this.ctx.currentTime);
    this._start(this.layer, this.pausedAt, this.ctx.currentTime + 0.02); this._setPaused(false);
  },
  pause() {
    if (this.paused || !this.layer) return;
    this.pausedAt = this.pos(); const L = this.layer;
    if (L.src) { L.src.onended = null; L.src.stop(); L.src = null; }
    this._setPaused(true);
  },
  seek(t) {
    if (!this.layer) return; t = clamp(t, 0, Math.max(0, this.dur - 0.05));
    if (this.paused) { this.pausedAt = t; return; }
    const L = this.layer; if (L.src) { L.src.onended = null; L.src.stop(); }
    this._start(L, t, this.ctx.currentTime + 0.01);
  },
  /* Swap to another buffer without a seam. map(oldPos) → position in the new buffer.
     Both sources run on the same clock; a linear crossfade sums to unity for phase-aligned audio. */
  handoff(buf, kind, map, { fade = 0.35, linear = true, gain = 1 } = {}) {
    const old = this.layer, ctx = this.ctx;
    if (!old) { this.load(buf, kind, map(0), true, gain); return map(0); }
    const now = ctx.currentTime, when = now + 0.08;
    const oldPos = this.paused ? this.pausedAt : old.off0 + (when - old.t0), newPos = map(oldPos);
    const L = this._layer(buf, kind, gain);
    this.layer = L; this.setWaiting(false);
    if (this.paused) { this._drop(old); this.pausedAt = newPos; return newPos; }
    const N = 256, fin = new Float32Array(N), fout = new Float32Array(N);
    for (let i = 0; i < N; i++) { const x = i / (N - 1); fin[i] = (linear ? x : Math.sin(x * Math.PI / 2)) * gain; fout[i] = (linear ? 1 - x : Math.cos(x * Math.PI / 2)) * old.base; }
    L.g.gain.setValueAtTime(0, now); L.g.gain.setValueCurveAtTime(fin, when, fade);
    old.g.gain.cancelScheduledValues(now); old.g.gain.setValueAtTime(old.base, now); old.g.gain.setValueCurveAtTime(fout, when, fade);
    this._start(L, newPos, when);
    this._drop(old, when + fade + 0.02);
    return newPos;
  },
  setVolume(v) { if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03); },
  setWaiting(w) { this.waiting = w; body.classList.toggle("is-waiting", w); },
  _setPaused(p) { const ch = this.paused !== p || S.playing === p; this.paused = p; S.playing = !p; if (ch) updatePlayState(); },
  _ended(L) { this.pausedAt = L.buf.duration; this.paused = true; S.playing = false; updatePlayState(); onLayerEnded(L); },
};
if (window.NativeEngine) NativeEngine.install(E);   // iPhone app: same interface, AVAudioEngine underneath

async function fetchDecode(url, tok, pcm = true) {
  if (window.NativeEngine) return NativeEngine.fetchDecode(url, () => tok !== loadToken, pcm);
  const r = await fetch(url);
  if (!r.ok) throw new Error("HTTP " + r.status);
  const ab = await r.arrayBuffer();
  if (tok !== loadToken) throw new Error("stale");
  const buf = await E.ctx.decodeAudioData(ab);
  if (tok !== loadToken) throw new Error("stale");   // song changed while decoding
  return buf;
}
const fullUrl = (key, rev) => `/api/full/file?key=${enc(key)}&v=${enc(rev || "")}`;

/* ================================================================ alignment: where does the preview sit inside the full song? */
const ALIGN_SRC = `
const env=(x,hop,win)=>{const n=Math.max(0,Math.floor((x.length-win)/hop)),o=new Float64Array(n);for(let i=0;i<n;i++){let s=0;const b=i*hop;for(let k=0;k<win;k++){const v=x[b+k];s+=v*v;}o[i]=Math.log(1e-7+s/win);}return o;};
const onset=e=>{const o=new Float64Array(e.length);for(let i=1;i<e.length;i++)o[i]=Math.max(0,e[i]-e[i-1]);return o;};
const dec=(x,f)=>{const n=Math.floor(x.length/f),o=new Float32Array(n);for(let i=0;i<n;i++){let a=0;for(let k=0;k<f;k++)a+=x[i*f+k];o[i]=a/f;}return o;};
function ncc(seg,x,lo,hi){const m=seg.length;let mean=0;for(let i=0;i<m;i++)mean+=seg[i];mean/=m;const s=new Float64Array(m);let ss=0;for(let i=0;i<m;i++){s[i]=seg[i]-mean;ss+=s[i]*s[i];}ss=Math.sqrt(ss)||1;
 lo=Math.max(0,lo|0);hi=Math.min(x.length-m,hi|0);const out=new Float64Array(Math.max(0,hi-lo+1));if(hi<lo)return{out,lo};
 let sum=0,sq=0;for(let k=0;k<m;k++){sum+=x[lo+k];sq+=x[lo+k]*x[lo+k];}
 for(let l=lo;l<=hi;l++){if(l>lo){const a0=x[l-1],a1=x[l+m-1];sum+=a1-a0;sq+=a1*a1-a0*a0;}let d=0;for(let k=0;k<m;k++)d+=s[k]*x[l+k];const v=sq-sum*sum/m;out[l-lo]=v>1e-12?d/(ss*Math.sqrt(v)):0;}
 return{out,lo};}
const peak=r=>{let v=-1,l=r.lo;for(let i=0;i<r.out.length;i++)if(r.out[i]>v){v=r.out[i];l=r.lo+i;}return{v,l};};
onmessage=e=>{const{id,p,f,sr}=e.data;const hop=80,win=256;
 const pe=env(p,hop,win),fe=env(f,hop,win);
 if(pe.length<200||fe.length<pe.length*0.5){postMessage({id,ok:false,why:"too short"});return;}
 const trim=Math.min(300,Math.floor(pe.length*0.12)),a=trim,b=pe.length-trim;
 const c1=ncc(onset(pe).slice(a,b),onset(fe),0,1e9).out,c2=ncc(pe.slice(a,b),fe,0,1e9).out;
 const c=new Float64Array(c1.length);let best=-1,bl=0;for(let i=0;i<c.length;i++){c[i]=0.6*c1[i]+0.4*c2[i];if(c[i]>best){best=c[i];bl=i;}}
 let second=0;for(let i=0;i<c.length;i++)if(Math.abs(i-bl)>100&&c[i]>second)second=c[i];
 // every distinct place the preview might fit (repeated choruses, loops)
 const cands=[];for(let i=0;i<c.length;i++){if(c[i]<best-0.08)continue;let isMax=true;for(let k=Math.max(0,i-50);k<=Math.min(c.length-1,i+50);k++)if(c[k]>c[i]){isMax=false;break;}if(isMax)cands.push(i);}
 cands.sort((x,y)=>c[y]-c[x]);const picks=[];for(const i of cands){if(picks.every(q=>Math.abs(q-i)>100))picks.push(i);if(picks.length>=6)break;}
 let chosen=bl,margin=1,scored=[];
 if(picks.length>1){
   // score each on the actual waveform across the whole (trimmed) preview at 2 kHz
   const p2=dec(p,4),f2=dec(f,4),s0=Math.floor(a*hop/4),seg=p2.subarray(s0,Math.floor(b*hop/4));
   scored=picks.map(i=>{const ex=Math.floor((i-a)*hop/4)+s0;const r=peak(ncc(seg,f2,ex-24,ex+24));return{i,v:r.v};}).sort((x,y)=>y.v-x.v);
   margin=scored[0].v-scored[1].v;
   // near-identical repeats: take the earliest so nothing gets skipped
   const tied=scored.filter(q=>scored[0].v-q.v<0.005);chosen=tied.reduce((m,q)=>q.i<m.i?q:m,tied[0]).i;
 }
 const coarse=(chosen-a)*hop;
 const segLen=Math.floor(sr*1.5),pm=Math.max(0,Math.floor(p.length/2-segLen/2)),exp=coarse+pm;
 const r=peak(ncc(p.subarray(pm,pm+segLen),f,exp-240,exp+240));
 postMessage({id,ok:true,coarse:coarse/sr,fine:(r.l-pm)/sr,conf:best,ratio:best/Math.max(second,0.05),raw:r.v,margin,places:picks.length,top:scored.slice(0,3).map(q=>[+(((q.i-a)*hop)/sr).toFixed(2),+q.v.toFixed(3)])});};`;
let alignWorker = null;
function monoAt(buf, rate) {
  const fac = buf.sampleRate / rate, n = Math.floor(buf.length / fac), out = new Float32Array(n);
  const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  for (let i = 0; i < n; i++) { const s = Math.floor(i * fac), e = Math.max(s + 1, Math.floor((i + 1) * fac)); let acc = 0; for (let k = s; k < e; k++) acc += L[k] + R[k]; out[i] = acc / (2 * (e - s)); }
  return out;
}
function rmsAt(buf, start, len) {
  const d = buf.getChannelData(0), s = clamp(Math.floor(start), 0, d.length), e = clamp(Math.floor(start + len), 0, d.length); let acc = 0;
  for (let i = s; i < e; i++) acc += d[i] * d[i];
  return Math.sqrt(acc / Math.max(1, e - s));
}
function alignBuffers(pb, fb) {
  const p = monoAt(pb, 8000), f = monoAt(fb, 8000);
  alignWorker = alignWorker || new Worker(URL.createObjectURL(new Blob([ALIGN_SRC], { type: "text/javascript" })));
  return new Promise(res => {
    const id = Math.random();
    const h = e => {
      if (e.data.id !== id) return; alignWorker.removeEventListener("message", h);
      const r = e.data;
      if (!r.ok) return res({ ok: false, why: r.why });
      // a sample-level waveform match is conclusive on its own (repetitive songs have near-identical
      // runner-up peaks, which would otherwise fail the ratio test); envelope-only matches must stand out
      // A strong sample-level match is conclusive when the preview only fits one place. If it fits
      // several (repeated sections), require the whole-preview check to separate them, unless the
      // repeats are near-identical audio, in which case the handoff is seamless either way.
      const ambiguous = r.places > 1 && r.margin < 0.02;
      const ok = r.coarse >= -0.5 && ((r.raw >= 0.6 && (!ambiguous || r.raw >= 0.9)) || (!ambiguous && r.conf >= 0.45 && r.ratio >= 1.15));
      let offset = r.raw >= 0.45 ? r.fine : r.coarse;
      // last step at native sample rate: ±16 samples around the 8 kHz estimate
      const sr = pb.sampleRate, P = pb.getChannelData(0), F = fb.getChannelData(0), m = Math.floor(sr * 0.4), pm = Math.floor(P.length / 2 - m / 2);
      if (r.raw >= 0.45) {
        const base = Math.round(offset * sr) + pm; let bv = -Infinity, bl = base;
        for (let l = base - 16; l <= base + 16; l++) { if (l < 0 || l + m > F.length) continue; let d = 0, ff = 0; for (let k = 0; k < m; k++) { d += P[pm + k] * F[l + k]; ff += F[l + k] * F[l + k]; } const v = d / Math.sqrt(ff || 1); if (v > bv) { bv = v; bl = l; } }
        offset = (bl - pm) / sr;
      }
      const win = sr * 4, ps = pb.length / 2 - win / 2, gain = clamp(rmsAt(pb, ps, win) / (rmsAt(fb, ps + offset * sr, win) || 1), 0.5, 2);
      res({ ok, offset, conf: r.conf, ratio: r.ratio, fine: r.raw >= 0.45, gain: isFinite(gain) ? gain : 1, places: r.places, margin: r.margin, ambiguous, top: r.top });
    };
    alignWorker.addEventListener("message", h);
    alignWorker.postMessage({ id, p, f, sr: 8000 }, [p.buffer, f.buffer]);
  });
}

/* ================================================================ playback flow: preview now, full track as soon as it lands */
let loadToken = 0;
/* Queue model (like Spotify): a context (one song, a list, a playlist) plays first; when it
   runs out, autoplay continues with a radio seeded by the last few songs you actually played. */
async function playList(list, i, ctx = { kind: "list", label: "" }) {
  if (!list || !list.length) return;
  S.queue = list; S.qi = clamp(i, 0, list.length - 1); S.ctx = ctx; S.inAuto = false; S.auto = []; S.autoGen = (S.autoGen || 0) + 1; autoReq = null;
  await playTrack(list[S.qi]);
}
const autoOn = () => S.prefs.autoplay !== false;
function peekNext() {
  if (!S.inAuto && S.qi + 1 < S.queue.length) return S.queue[S.qi + 1];
  return autoOn() ? S.auto[0] || null : null;
}
/* what plays after the current song, in order (the iPhone app's lock-screen autopilot uses this) */
function upcomingTracks(n) {
  const out = [];
  if (!S.inAuto && !S.shuffle) out.push(...S.queue.slice(S.qi + 1, S.qi + 1 + n));
  else if (!S.inAuto && S.shuffle) return out;            // random order: let the page decide
  if (out.length < n && autoOn() && (S.inAuto || S.qi + 1 >= S.queue.length || !S.shuffle)) out.push(...S.auto.slice(0, n - out.length));
  if (S.repeat === "one" && S.cur) return [S.cur];
  return out.filter(Boolean).slice(0, n);
}
/* The native player kept going while the page was asleep (screen locked): it played these
   songs from the plan. Catch the page up without interrupting the audio. */
function adoptNative(st) {
  if (!st || !st.cur) return;
  let t = null; const adoptedPast = [];
  for (const key of st.played || [st.cur.key]) {
    if (t && t.key !== st.cur.key) adoptedPast.push(t);
    if (!S.inAuto && S.queue[S.qi + 1] && S.queue[S.qi + 1].key === key) { S.qi++; t = S.queue[S.qi]; continue; }
    const i = S.auto.findIndex(x => x.key === key);
    if (i >= 0) { t = S.auto.splice(0, i + 1).pop(); S.inAuto = true; continue; }
    if (S.cur && S.cur.key === key) { t = S.cur; continue; }
  }
  if (window.MEM) MEM.backfill(adoptedPast);
  if (!t || t.key !== st.cur.key) t = { ...st.cur, src: st.cur.src || (st.cur.key || "").split(":")[0], cover: st.cur.cover || "", coverXL: st.cur.coverXL || st.cur.cover || "" };
  const tok = ++loadToken;
  if (S.full) clearInterval(S.full.poll);
  if (S.cur !== t) { S.cur = t; S.hist.push(t); onTrackChange(t); }
  const buf = new NativeEngine.NBuf(st.url, st.dur);
  S.full = { key: t.key, tok, state: st.kind === "full" ? "full" : "preview", pct: 0, pending: false, prevBuf: null, fullBuf: st.kind === "full" ? buf : null,
             align: null, video: null, cands: [], msg: "", rev: st.rev || "" };
  E.adopt(st.id, buf, st.kind || "full", st.t || 0, !!st.playing);
  body.classList.remove("is-loading"); setChip(); updatePlayState(); renderUpNext();
  if (st.kind === "full") NativeEngine.pcmLater(buf, () => tok !== loadToken).then(b => { if (b && tok === loadToken) window.VID && VID.master(); });
  else if (fullOn()) startFull(t, tok);
  afterStart(t);
}
let autoReq = null;
function refillAuto() {
  if (autoReq) return autoReq;
  const recent = S.hist.slice(-4).reverse();
  if (!recent.length) return Promise.resolve();
  const seeds = recent.slice(0, 3).map(t => ({ artist: t.artist, title: t.titleShort || t.title, artistId: t.artistId, key: t.key }));
  const upcoming = S.inAuto ? [] : S.queue.slice(S.qi + 1);
  const history = [...S.hist.slice(-150), ...upcoming, ...S.auto].map(t => ({ artist: t.artist, title: t.title, key: t.key }));
  const libraryArtists = [...new Set(S.lib.playlists.flatMap(p => p.tracks.map(t => t.artist)))].slice(0, 300);
  const gen = S.autoGen;
  const req = autoReq = post("radio", { seeds, history, libraryArtists, skipped: [...S.skipped], n: 20 }).then(r => {
    if (gen !== S.autoGen) return;           // you started something else meanwhile
    const have = new Set(S.auto.map(t => t.key));
    const got = window.TASTE ? TASTE.rerank(r.tracks || []) : (r.tracks || []);   // what you skip sinks, what you finish rises
    S.auto.push(...got.filter(t => !have.has(t.key)));
    S.autoSeed = seeds[0] ? seeds[0].title : "";
    renderUpNext();
  }).catch(() => {}).finally(() => { if (autoReq === req) autoReq = null; });
  return req;
}
function maybeRefill() {
  if (!autoOn()) return;
  const remaining = S.inAuto ? S.auto.length : (S.queue.length - S.qi - 1) + S.auto.length;
  if (remaining <= 3) refillAuto();
}
async function next(auto = false) {
  if (!S.cur) return;
  if (auto && S.repeat === "one") { E.seek(0); E.play(); return; }
  if (!auto && S.inAuto && E.pos() < 30 && E.kind === "full") S.skipped.add(S.cur.artist);   // skip early = not this artist right now
  if (!S.inAuto) {
    let i = S.shuffle && S.queue.length > 1 ? (S.qi + 1 + ((Math.random() * (S.queue.length - 1)) | 0)) % S.queue.length : S.qi + 1;
    if (S.shuffle && S.queue.length > 1) { S.shuffled = (S.shuffled || 0) + 1; if (S.shuffled >= S.queue.length) i = S.queue.length; }
    if (i < S.queue.length) { S.qi = i; return playTrack(S.queue[i]); }
    if (S.repeat === "all") { S.qi = 0; S.shuffled = 0; return playTrack(S.queue[0]); }
  }
  if (!autoOn()) { E.setWaiting(false); if (auto) { S.playing = false; updatePlayState(); } return; }
  if (!S.auto.length) await refillAuto();
  const t = S.auto.shift();
  if (!t) { toast("Couldn't find similar songs to continue with."); return; }
  if (!S.inAuto) { S.inAuto = true; toast(`Autoplay: songs similar to ${S.autoSeed || S.cur.title}`); }
  playTrack(t);
}
function prev() {
  if (E.pos() > 3 || S.hist.length < 2) { E.seek(0); return; }
  S.hist.pop(); const t = S.hist.pop();
  if (!S.inAuto) { const j = S.queue.findIndex(x => x.key === t.key); if (j >= 0) S.qi = j; }
  playTrack(t);
}
function togglePlay() {
  if (!S.cur) {
    if (S.sel) return playSelected();
    const pl = activePl(); if (pl.tracks.length) playList(pl.tracks, 0, { kind: "playlist", label: pl.name });
    return;
  }
  if (E.waiting) { toast("Waiting for the full track to finish downloading."); return; }
  E.init();
  E.paused ? E.play() : E.pause();
}
/* up next panel */
function uiRow(t, attrs, removable) {
  return `<div class="ui" ${attrs}><img src="${img(t.cover)}" alt="" loading="lazy"><div style="min-width:0"><div class="t">${esc(t.title)}</div><div class="a">${esc(t.artist)}</div></div>${removable ? `<button aria-label="Remove">${IC.x}</button>` : "<span></span>"}</div>`;
}
function renderUpNext() {
  const box = $("#uList"); if (!box || !$("#upnext").classList.contains("open")) return;
  let h = "";
  if (S.cur) h += `<h4>Now playing</h4>` + uiRow(S.cur, 'class="ui now"', false).replace('class="ui"', "");
  const rest = S.inAuto ? [] : S.queue.slice(S.qi + 1, S.qi + 31);
  if (rest.length) h += `<h4>Next from ${esc(S.ctx && S.ctx.label ? S.ctx.label : "your queue")}</h4>` + rest.map((t, i) => uiRow(t, `data-q="${S.qi + 1 + i}"`, false)).join("");
  if (autoOn()) {
    h += `<h4>Autoplay${S.autoSeed ? ` · similar to ${esc(S.autoSeed)}` : ""}</h4>`;
    h += S.auto.length ? S.auto.slice(0, 25).map((t, i) => uiRow(t, `data-a="${i}"`, true)).join("") : `<div class="dempty" style="padding:4px 8px">${S.cur ? "Finding similar songs…" : "Play something to start."}</div>`;
  }
  h += `<div class="uauto"><div>Autoplay<small>Keep playing similar songs when the queue ends</small></div><button class="sw${autoOn() ? " on" : ""}" id="uAutoSw" aria-label="Autoplay"></button></div>`;
  box.innerHTML = h;
  $$(".ui", box).forEach((u, i) => u.style.setProperty("--i", Math.min(i, 20)));
}
function toggleUpNext(force) {
  const el = $("#upnext"), open = force ?? !el.classList.contains("open");
  el.classList.toggle("open", open);
  if (open) { renderUpNext(); maybeRefill(); }
}
$("#bQueue").onclick = () => toggleUpNext();
$(".nmeta").addEventListener("click", () => { if (S.cur) showNowPlaying(S.cur, true); });
$("#uClose").onclick = () => toggleUpNext(false);
$("#uList").addEventListener("click", e => {
  if (e.target.closest("#uAutoSw")) { S.prefs.autoplay = !autoOn(); save(); syncSwitches(); renderUpNext(); maybeRefill(); return; }
  const row = e.target.closest(".ui"); if (!row) return;
  if (row.dataset.a != null) {
    const i = +row.dataset.a;
    if (e.target.closest("button")) { S.auto.splice(i, 1); renderUpNext(); maybeRefill(); return; }
    const t = S.auto.splice(0, i + 1).pop(); S.inAuto = true; playTrack(t);
  } else if (row.dataset.q != null) { S.qi = +row.dataset.q; playTrack(S.queue[S.qi]); }
});
const fullOn = () => S.prefs.full !== false;
async function playTrack(t) {
  const tok = ++loadToken;
  E.init(); if (S.full) clearInterval(S.full.poll);
  S.cur = t; S.hist.push(t); if (S.hist.length > 300) S.hist.shift();
  onTrackChange(t);
  const F = S.full = { key: t.key, tok, state: "checking", pct: 0, pending: false, prevBuf: null, fullBuf: null, align: null, video: null, cands: [], msg: "" };
  setChip(); body.classList.add("is-loading");
  const st = fullOn() ? await api(`full/status?key=${enc(t.key)}`).catch(() => null) : null;
  if (tok !== loadToken) return;
  if (st && st.state === "ready") {
    try {
      const buf = await fetchDecode(fullUrl(t.key, st.rev), tok, false);
      Object.assign(F, { state: "full", video: st.video, cands: st.candidates || [], fullBuf: buf, rev: st.rev });
      E.load(buf, "full", 0, true); setChip(); body.classList.remove("is-loading"); afterStart(t); window.VID && VID.master();
      if (window.NativeEngine) NativeEngine.pcmLater(buf, () => tok !== loadToken).then(b => { if (b && tok === loadToken) window.VID && VID.master(); });
      return;
    } catch (e) { if (e.message === "stale") return; }
  }
  if (fullOn()) startFull(t, tok);
  let tr = t;
  if (!tr.preview) {
    try { const r = await api(`track?src=${tr.src}&id=${tr.id}`); if (r.track && r.track.preview) tr = { ...tr, preview: r.track.preview }; } catch (e) { /* none */ }
  }
  if (tok !== loadToken) return;
  try {
    if (!tr.preview) throw new Error("no preview");
    const pb = await fetchDecode(`/api/audio?u=${enc(tr.preview)}&k=${enc(t.key)}`, tok);
    F.prevBuf = pb;
    if (E.kind !== "full" || E.layer.buf !== F.fullBuf) E.load(pb, "preview", 0, true);
  } catch (e) {
    if (e.message === "stale") return;
    if (F.pending) { E.stop(); E.setWaiting(true); toast(`No preview for ${t.title}. Waiting for the full track.`, t.cover); }
    else { toast(`Couldn't load ${t.title}, skipping`, t.cover); body.classList.remove("is-loading"); return next(true); }
  }
  body.classList.remove("is-loading");
  afterStart(t);
}
/* mix.js decided the next song should start now, lined up on the beat, crossfading over plan.fade */
function mixNext(t, buf, plan, rev) {
  if (peekNext() !== t) return false;
  window.MEM && MEM.ended();                                   // the old song counts as heard to its end
  if (!S.inAuto && S.qi + 1 < S.queue.length) S.qi++;
  else { S.auto.shift(); if (!S.inAuto) { S.inAuto = true; toast(`Autoplay: songs similar to ${S.autoSeed || S.cur.title}`); } }
  const tok = ++loadToken;
  if (S.full) clearInterval(S.full.poll);
  S.cur = t; S.hist.push(t); if (S.hist.length > 300) S.hist.shift();
  onTrackChange(t);
  S.full = { key: t.key, tok, state: "full", pct: 0, pending: false, prevBuf: null, fullBuf: buf, align: null, video: null, cands: [], msg: "", rev };
  E.handoff(buf, "full", p => Math.max(0, plan.nOff + (p - plan.mixAt)), { fade: plan.fade, linear: false, gain: 1 });
  setChip(); afterStart(t); window.VID && VID.master();
  body.classList.add("mixing");
  const lbl = $("#fchip .lbl"); if (lbl) lbl.textContent = "Mixing";
  setTimeout(() => { body.classList.remove("mixing"); setChip(); }, plan.fade * 1000 + 400);
  return true;
}
function afterStart(t) {
  maybeRefill();
  // fetch the next song's full track ahead of time so it starts in full
  setTimeout(async () => {
    if (S.cur !== t || !fullOn()) return;
    if (!peekNext()) await refillAuto();
    const nxt = peekNext();
    if (nxt && S.cur === t) post("full/start", { key: nxt.key, artist: nxt.artist, title: nxt.titleShort || nxt.title, duration: nxt.duration, background: true }).catch(() => {});
  }, 4000);
}
function applyStatus(st, F = S.full) {
  if (!F || !st || F !== S.full) return;   // a status for a song that's no longer current
  if (st.rev) F.rev = st.rev;
  F.state = st.state; F.pct = st.pct || 0; F.msg = st.msg || "";
  if (st.video) F.video = st.video; if (st.candidates && st.candidates.length) F.cands = st.candidates;
  setChip();
}
async function startFull(t, tok, videoId) {
  const F = S.full;
  const body_ = { key: t.key, artist: t.artist, title: t.titleShort || t.title, duration: t.duration, videoId };
  let st;
  try { st = await post("full/start", body_); } catch (e) { if (F === S.full) { F.state = "error"; F.msg = e.message; setChip(); } return; }
  if (F !== S.full || tok !== loadToken) return;
  applyStatus(st, F);
  if (F.state === "unavailable" || F.state === "error") { F.pending = false; return; }
  F.pending = true;
  if (F.state === "ready") return onFullReady(tok);
  clearInterval(F.poll);
  const poll = F.poll = setInterval(async () => {
    if (tok !== loadToken || F !== S.full) return clearInterval(poll);   // only ever stops its own poller
    const s2 = await api(`full/status?key=${enc(t.key)}`).catch(() => null);
    if (!s2 || tok !== loadToken || F !== S.full) return;
    if (s2.state === "none") { post("full/start", body_).catch(() => {}); return; }   // yt-dlp finished installing meanwhile
    applyStatus(s2, F);
    if (s2.state === "ready") { clearInterval(poll); onFullReady(tok); }
    else if (s2.state === "error" || s2.state === "unavailable") { clearInterval(poll); F.pending = false; setChip(); if (E.waiting) next(true); }
  }, 450);
}
async function onFullReady(tok) {
  const F = S.full;
  if (!F || tok !== loadToken) return;
  try {
    F.state = "loading"; setChip();
    const buf = await fetchDecode(fullUrl(F.key, F.rev), tok, !!F.prevBuf);
    if (tok !== loadToken) return;
    if (window.NativeEngine && !F.prevBuf) NativeEngine.pcmLater(buf, () => tok !== loadToken).then(b => { if (b && tok === loadToken) window.VID && VID.master(); });
    const prevFull = E.kind === "full" ? { buf: E.layer.buf, align: F.align } : null;
    F.fullBuf = buf;
    let a = null;
    if (F.prevBuf) { F.state = "aligning"; setChip(); a = await alignBuffers(F.prevBuf, buf); if (tok !== loadToken) return; }
    const oldAlign = F.align; F.align = a; F.pending = false;
    const ok = a && a.ok;
    if (prevFull) {
      // user picked a different video while the full track was already playing
      const map = ok && oldAlign && oldAlign.ok ? p => p - oldAlign.offset + a.offset : () => 0;
      E.handoff(buf, "full", map, { fade: ok ? 0.35 : 0.7, linear: false, gain: ok ? a.gain : 1 });
    } else if (E.waiting || !E.layer) {
      const off = ok && F.prevBuf ? a.offset + F.prevBuf.duration : 0;
      E.load(buf, "full", off, true, ok ? a.gain : 1);
    } else if (E.kind === "preview") {
      if (ok) {
        const before = E.pos() / E.dur;
        const newPos = E.handoff(buf, "full", p => a.offset + p, { fade: a.fine ? 0.25 : 0.6, linear: a.fine, gain: a.gain });
        S.barMorph = { from: before, t0: performance.now() };
        void newPos;
      } else {
        F.restartAtEnd = true;   // couldn't line it up: let the preview finish, then play the full song from the top
        toast("Full track ready. It couldn't be lined up with the preview, so it will start from the beginning after the preview.");
      }
    }
    F.state = "full"; setChip(); celebrateFull();
    window.VID && VID.master();
  } catch (e) {
    if (e.message === "stale") return;
    F.pending = false; F.state = "error"; F.msg = "couldn't decode the downloaded audio"; setChip();
    if (E.waiting) next(true);
  }
}
function celebrateFull() {
  const chip = $("#fchip"), r = chip.getBoundingClientRect();
  chip.animate([{ transform: "scale(.7)" }, { transform: `scale(${1 + 0.15 * M()})` }, { transform: "none" }], { duration: 600, easing: SPR_WOBBLE.easing });
  FX.burst(r.left + r.width / 2, r.top + r.height / 2, { n: Math.round(26 * M()), speed: 6, life: 34 });
  $(".vinyl .spinner").animate([{ rotate: "0deg" }, { rotate: `${540 * M()}deg` }], { duration: 1100, easing: "cubic-bezier(.2,.8,.2,1)", composite: "add" });
}
function onLayerEnded(L) {
  window.MEM && MEM.ended(L);
  const F = S.full;
  if (F && S.cur && F.key === S.cur.key) {
    if (L.kind === "preview" && F.restartAtEnd && F.fullBuf) { F.restartAtEnd = false; E.load(F.fullBuf, "full", 0, true, 1); return; }
    if (L.kind === "preview" && F.pending) {
      E.setWaiting(true); setChip();
      const tok = loadToken;
      setTimeout(() => { if (E.waiting && loadToken === tok) { toast("The full track is taking too long, skipping."); next(true); } }, 60000);
      return;
    }
  }
  next(true);
}
/* status chip in the dock */
function setChip() {
  const F = S.full, chip = $("#fchip"); if (!chip) return;
  let label = "Preview", cls = "", pct = 0, tip = "Full tracks are turned off in Settings";
  if (F && fullOn()) {
    const st = F.state; tip = F.video ? `Source: ${F.video.title} (${F.video.channel})` : "";
    if (st === "checking") label = "Preview";
    else if (st === "setup") { label = "Installing yt-dlp"; cls = "busy"; tip = F.msg; }
    else if (st === "queued" || st === "searching") { label = "Finding full track"; cls = "busy"; }
    else if (st === "downloading") { label = `Downloading ${Math.round(F.pct)}%`; cls = "busy"; pct = F.pct; }
    else if (st === "stripping") { label = "Extracting audio"; cls = "busy"; }
    else if (st === "loading" || st === "aligning") { label = "Lining up"; cls = "busy"; pct = 100; }
    else if (st === "full" || st === "ready") { label = "Full track"; cls = "full"; }
    else if (st === "error" || st === "unavailable") { label = "Preview only"; cls = "err"; tip = F.msg || "Couldn't get the full track"; }
    if (E.waiting && cls === "busy") label = "Waiting · " + label;
  }
  chip.className = "fchip " + cls; chip.style.setProperty("--p", pct + "%"); chip.title = tip;
  const lbl = $(".lbl", chip);
  if (lbl.textContent !== label) {
    const pctOnly = /^(Waiting · )?Downloading \d+%$/.test(label) && /Downloading/.test(lbl.textContent);
    if (pctOnly) roll(lbl, label); else { lbl._t = null; lbl.textContent = label; lbl.classList.remove("flip"); void lbl.offsetWidth; lbl.classList.add("flip"); }
  }
}
$("#fchip").addEventListener("click", e => {
  const F = S.full, t = S.cur;
  if (!F || !t) { openSettingsFull(); return; }
  const items = [];
  if (F.state === "error" || F.state === "unavailable") {
    items.push([F.msg ? F.msg.slice(0, 90) : "Couldn't get the full track", () => {}]);
    items.push(["Retry", () => { S.full.state = "queued"; setChip(); startFull(t, loadToken); }]);
  }
  if (F.video) items.push([`Open source video on YouTube`, () => window.open(`https://www.youtube.com/watch?v=${F.video.id}`, "_blank", "noopener")]);
  (F.cands || []).filter(c => !F.video || c.id !== F.video.id).slice(0, 6).forEach(c => items.push([`Use instead: ${c.title.slice(0, 44)} (${fmt(c.duration)})`, () => {
    F.state = "queued"; F.video = c; setChip(); startFull(t, loadToken, c.id);
  }]));
  items.push(["Full track settings…", openSettingsFull]);
  menu(e.currentTarget, items);
});

function onTrackChange(t) {
  window.MEM && MEM.track(t);
  const label = $("#npLabel"), sleeve = $("#npSleeve");
  sleeve.src = img(t.cover); label.src = img(t.cover);
  const nm = $(".nmeta"); nm.classList.add("swap"); setTimeout(() => nm.classList.remove("swap"), 180);
  $(".sleeve").animate([{ transform: `rotateY(${90 * M()}deg)` }, { transform: "none" }], { duration: 600, easing: SPR_SOFT.easing });
  const tt = $("#npTitle"); tt.innerHTML = `<span>${esc(t.title)}</span>`;
  requestAnimationFrame(() => { const sp = $("span", tt); if (sp.scrollWidth > tt.clientWidth + 4) { tt.classList.add("marq"); sp.innerHTML = `${esc(t.title)}&nbsp;&nbsp;·&nbsp;&nbsp;${esc(t.title)}`; } else tt.classList.remove("marq"); });
  $("#npArtist").textContent = t.artist;
  $("#npCtx").textContent = S.inAuto ? `Autoplay · similar to ${S.autoSeed}` : S.ctx && S.ctx.label ? `Playing from ${S.ctx.label}` : "";
  renderUpNext();
  applyPalette(t.cover);
  markPlaying();
  showNowPlaying(t);
  window.VID && VID.track(t);
  window.JRN && JRN.trackChanged();
  $("#immT").textContent = t.title; $("#immA").textContent = t.artist; $("#immBg").style.backgroundImage = `url("${img(t.coverXL || t.cover)}")`;
  loadImg(img(t.coverXL || t.cover)).then(im => { if (S.cur === t) immArt = im; }).catch(() => {});
  if (S.prefs.vizRandom && $("#imm").classList.contains("open")) setViz(pick(VIZ.filter(v => v !== immMode)));
  if ($("#imm").classList.contains("lyrics")) loadLyricsInto($("#immLyrics"), t, true);
  if (window.NativeEngine) NativeEngine.meta(t);
  else if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album, artwork: [{ src: img(t.coverXL || t.cover), sizes: "1000x1000", type: "image/jpeg" }] });
  }
  document.title = `${t.title} · ${t.artist} — RESONANCE`;
  window.MOB && MOB.track(t);
}
function markPlaying() {
  $$(".row").forEach(r => r.classList.toggle("playing", !!S.cur && r.dataset.key === S.cur.key));
  $$(".li").forEach(li => { const t = activePl().tracks[+li.dataset.i]; li.classList.toggle("playing", !!S.cur && t && t.key === S.cur.key); });
}
function updatePlayState() {
  refreshNowBadge();
  window.VID && VID.playstate();
  body.classList.toggle("is-playing", S.playing);
  $("#bPlay").innerHTML = S.playing ? IC.pause : IC.play;
  window.MOB && MOB.play();
  $("#bPlay").animate([{ transform: "scale(.7) rotate(-40deg)" }, { transform: "none" }], { duration: SPR.ms, easing: SPR.easing });
}
$("#bPlay").onclick = togglePlay; $("#bNext").onclick = () => next(); $("#bPrev").onclick = prev;
$("#bShuffle").onclick = e => { S.shuffle = !S.shuffle; e.currentTarget.classList.toggle("on", S.shuffle); toast(S.shuffle ? "Shuffle on" : "Shuffle off"); };
$("#bRepeat").onclick = e => { S.repeat = { off: "all", all: "one", one: "off" }[S.repeat]; e.currentTarget.classList.toggle("on", S.repeat !== "off"); toast({ off: "Repeat off", all: "Repeat all", one: "Repeat one" }[S.repeat]); };
$("#vol").addEventListener("input", e => { S.prefs.vol = +e.target.value; E.setVolume(S.prefs.vol); e.target.style.setProperty("--v", S.prefs.vol * 100 + "%"); });
$("#vol").addEventListener("change", save);
if ("mediaSession" in navigator && !window.NativeEngine) {
  navigator.mediaSession.setActionHandler("play", togglePlay); navigator.mediaSession.setActionHandler("pause", togglePlay);
  navigator.mediaSession.setActionHandler("nexttrack", () => next()); navigator.mediaSession.setActionHandler("previoustrack", prev);
}
/* progress bar: live spectrum doubles as the scrubber */
const barCv = $("#barCv"), barX = barCv.getContext("2d"), bars = new Float32Array(72);
function drawBar() {
  const w = barCv.clientWidth, h = barCv.clientHeight; if (!w) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (barCv.width !== Math.round(w * dpr)) { barCv.width = Math.round(w * dpr); barCv.height = Math.round(h * dpr); }
  barX.setTransform(dpr, 0, 0, dpr, 0, 0); barX.clearRect(0, 0, w, h);
  const dur = E.dur || 30, pos = E.pos(); let p = clamp(pos / dur, 0, 1);
  if (S.barMorph) {   // preview → full: the played portion re-scales to the real song length
    const k = clamp((performance.now() - S.barMorph.t0) / 1100, 0, 1), e = 1 + 2.4 * Math.pow(k - 1, 3) + 1.4 * Math.pow(k - 1, 2);
    p = lerp(S.barMorph.from, p, k >= 1 ? 1 : e); if (k >= 1) S.barMorph = null;
  }
  const n = bars.length, bw = w / n, cs = getComputedStyle(root);
  const g = VIZC[0]; void cs;
  const full = E.kind === "full";
  for (let i = 0; i < n; i++) {
    let v = 0.12 + 0.06 * Math.sin(i * 0.9 + performance.now() / 900);
    if (AU.freq && S.playing) { const bin = Math.floor(Math.pow(i / n, 1.7) * 300) + 2; v = 0.1 + (AU.freq[bin] / 255) * 0.9; }
    else if (E.waiting) v = 0.15 + 0.35 * Math.max(0, Math.sin(i * 0.35 - performance.now() / 160));
    bars[i] = lerp(bars[i], v, 0.35);
    const bh = Math.max(3, bars[i] * h * 0.9), x = i * bw + bw * 0.2;
    barX.fillStyle = i / n <= p ? g : full ? "rgba(243,239,232,.22)" : "rgba(243,239,232,.12)";
    barX.beginPath(); barX.roundRect ? barX.roundRect(x, (h - bh) / 2, bw * 0.6, bh, 2) : barX.rect(x, (h - bh) / 2, bw * 0.6, bh); barX.fill();
  }
  $("#knob").style.left = p * 100 + "%";
  roll($("#tCur"), fmt(pos)); roll($("#tDur"), fmt(dur));
}
(() => {
  const bar = $("#bar"); let drag = false;
  const seek = e => { const r = bar.getBoundingClientRect(); if (E.dur) E.seek(clamp((e.clientX - r.left) / r.width, 0, 1) * E.dur); };
  bar.addEventListener("pointerdown", e => { drag = true; bar.setPointerCapture(e.pointerId); seek(e); });
  bar.addEventListener("pointermove", e => drag && seek(e));
  bar.addEventListener("pointerup", () => (drag = false));
})();

/* ================================================================ immersive visualizer */
const VIZ = ["halo", "skyline", "scope", "nebula"];
let immMode = "halo", immArt = null;
const immCv = $("#immCv"), ix = immCv.getContext("2d");
const peaks = new Float32Array(96), neb = [];
function setViz(v) {
  immMode = v; S.prefs.viz = v;
  $$("#vizSeg button").forEach(b => b.classList.toggle("on", b.dataset.v === v));
  ix.clearRect(0, 0, immCv.width, immCv.height);
}
function openImm() {
  $("#imm").classList.add("open"); resizeImm();
  if (S.cur) { $("#immT").textContent = S.cur.title; $("#immA").textContent = S.cur.artist; }
  else { $("#immT").textContent = "Silence, beautifully rendered."; $("#immA").textContent = "play something"; }
  setViz(S.prefs.vizRandom && S.cur ? pick(VIZ) : immMode);
  $(".imeta").animate([{ transform: `translateY(${80 * M()}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: SPR_SOFT.ms, easing: SPR_SOFT.easing, delay: 120, fill: "backwards" });
}
function closeImm() { $("#imm").classList.remove("open", "lyrics"); }
function resizeImm() { const d = Math.min(2, devicePixelRatio || 1); immCv.width = innerWidth * d; immCv.height = innerHeight * d; ix.setTransform(d, 0, 0, d, 0, 0); }
$("#bImm").onclick = openImm; $("#immClose").onclick = closeImm;
$("#vizSeg").onclick = e => { const b = e.target.closest("button"); if (b) setViz(b.dataset.v); };
$("#immLyr").onclick = () => toggleImmLyrics();
function toggleImmLyrics() {
  const im = $("#imm"); im.classList.toggle("lyrics");
  if (im.classList.contains("lyrics") && S.cur) loadLyricsInto($("#immLyrics"), S.cur, true);
}
function withAlpha(c, a) {
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (m) { const [r, g, b] = m[1].split(/[\s,\/]+/); return `rgba(${r},${g},${b},${a})`; }
  if (c[0] === "#" && c.length >= 7) { const [r, g, b] = [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)); return `rgba(${r},${g},${b},${a})`; }
  return c;
}
function spectrumAt(i, n) { if (!AU.freq || !S.playing) return 0.04 + 0.03 * Math.sin(i * 0.5 + performance.now() / 600); const bin = Math.floor(Math.pow(i / n, 1.8) * 420) + 2; return AU.freq[bin] / 255; }
function drawImm(now) {
  const W = innerWidth, H = innerHeight, [c1, c2, c3] = VIZC;
  const cx = W / 2, cy = H / 2, R = Math.min(W, H) * 0.2;
  if (immMode === "halo") {
    ix.clearRect(0, 0, W, H);
    const n = 160, s = 1 + AU.bass * 0.12 * M();
    ix.save(); ix.translate(cx, cy); ix.globalCompositeOperation = "lighter";
    for (let i = 0; i < n; i++) {
      const v = spectrumAt(i % (n / 2), n / 2), a = (i / n) * Math.PI * 2 + now / 9000 * M(), len = 8 + v * R * 1.3;
      ix.strokeStyle = i % 3 === 0 ? c1 : i % 3 === 1 ? c2 : c3; ix.globalAlpha = 0.35 + v * 0.65; ix.lineWidth = 3.2; ix.lineCap = "round";
      ix.beginPath(); ix.moveTo(Math.cos(a) * (R * s + 10), Math.sin(a) * (R * s + 10)); ix.lineTo(Math.cos(a) * (R * s + 10 + len), Math.sin(a) * (R * s + 10 + len)); ix.stroke();
    }
    ix.globalAlpha = 0.25 + AU.beat * 0.5; ix.strokeStyle = c2; ix.lineWidth = 1.5;
    ix.beginPath(); ix.arc(0, 0, R * s * (1.6 + AU.beat * 0.25 * M()), 0, 6.283); ix.stroke();
    ix.globalCompositeOperation = "source-over"; ix.globalAlpha = 1;
    ix.rotate(now / 6000 * M() * (S.playing ? 1 : 0.15));
    ix.beginPath(); ix.arc(0, 0, R * s, 0, 6.283); ix.closePath(); ix.save(); ix.clip();
    if (immArt) ix.drawImage(immArt, -R * s, -R * s, R * 2 * s, R * 2 * s); else { ix.fillStyle = c1; ix.fill(); }
    ix.restore();
    ix.fillStyle = "#08060a"; ix.beginPath(); ix.arc(0, 0, R * 0.08, 0, 6.283); ix.fill();
    ix.restore();
  } else if (immMode === "skyline") {
    ix.clearRect(0, 0, W, H);
    const n = 96, gap = 4, bw = (W - 80) / n, base = H * 0.86;
    ix.save(); ix.beginPath();
    for (let i = 0; i < n; i++) {
      const v = spectrumAt(i, n), bh = 6 + v * H * 0.62; peaks[i] = Math.max(peaks[i] - 2.2, bh);
      const x = 40 + i * bw; ix.rect(x, base - bh, bw - gap, bh); ix.rect(x, base + 6, bw - gap, bh * 0.25);
    }
    ix.clip();
    if (immArt) { const sz = Math.max(W, H); ix.drawImage(immArt, (W - sz) / 2, (H - sz) / 2 - AU.bass * 30 * M(), sz, sz); }
    const gr = ix.createLinearGradient(0, base - H * 0.6, 0, base); gr.addColorStop(0, withAlpha(c1, 0.33)); gr.addColorStop(1, withAlpha(c2, 0.13));
    ix.fillStyle = immArt ? gr : c1; ix.fillRect(0, 0, W, H);
    ix.fillStyle = "rgba(8,6,10,.55)"; ix.fillRect(0, base + 6, W, H);
    ix.restore();
    ix.fillStyle = c2;
    for (let i = 0; i < n; i++) ix.fillRect(40 + i * bw, base - peaks[i] - 6, bw - gap, 3);
  } else if (immMode === "scope") {
    ix.fillStyle = "rgba(8,6,10,.16)"; ix.fillRect(0, 0, W, H);
    ix.globalCompositeOperation = "lighter";
    [c1, c2, c3].forEach((c, k) => {
      ix.strokeStyle = c; ix.lineWidth = 2.4 - k * 0.5; ix.globalAlpha = 0.8 - k * 0.15; ix.beginPath();
      const N = 512, amp = H * 0.32 * (1 + k * 0.15), off = k * 18;
      for (let i = 0; i < N; i++) {
        const v = AU.wave && S.playing ? (AU.wave[(i * 4 + off) % AU.wave.length] - 128) / 128 : Math.sin(i / 30 + now / 400 + k) * 0.05;
        const x = (i / (N - 1)) * W, y = cy + v * amp + Math.sin(i / 60 + now / 1200 + k) * 20 * M();
        i ? ix.lineTo(x, y) : ix.moveTo(x, y);
      }
      ix.stroke();
    });
    ix.globalAlpha = 1; ix.globalCompositeOperation = "source-over";
  } else {
    if (neb.length < 900) for (let i = 0; i < 30; i++) neb.push({ x: rand(0, W), y: rand(0, H), c: Math.random() });
    ix.fillStyle = "rgba(8,6,10,.08)"; ix.fillRect(0, 0, W, H);
    ix.globalCompositeOperation = "lighter";
    const sp = 0.6 + AU.energy * 6 * M() + AU.beat * 4, t = now / 4000;
    for (const p of neb) {
      const a = Math.sin(p.x * 0.004 + t) * 2 + Math.cos(p.y * 0.005 - t * 1.3) * 2 + AU.bass * 2;
      p.x += Math.cos(a) * sp; p.y += Math.sin(a) * sp;
      if (p.x < 0 || p.x > W || p.y < 0 || p.y > H) { p.x = rand(0, W); p.y = rand(0, H); }
      ix.fillStyle = p.c < 0.33 ? c1 : p.c < 0.66 ? c2 : c3; ix.globalAlpha = 0.5;
      ix.fillRect(p.x, p.y, 1.8 + AU.high * 3, 1.8 + AU.high * 3);
    }
    ix.globalAlpha = 1; ix.globalCompositeOperation = "source-over";
  }
}

/* ================================================================ cover flow */
const CF = { items: [], pos: 0, tgt: 0, vel: 0, open: false, list: [] };
function openCF() {
  const pl = activePl(); CF.list = pl.tracks.length ? pl.tracks : (S.sel ? S.sel.list : []);
  if (!CF.list.length) { toast("Cover Flow needs a playlist with something in it."); return; }
  $("#cfName").textContent = pl.tracks.length ? pl.name : "current results";
  const st = $("#cfStage");
  st.innerHTML = CF.list.map((t, i) => `<div class="item" data-i="${i}"><img src="${img(t.coverXL || t.cover)}" alt=""><div class="shade"></div></div>`).join("");
  CF.items = $$(".item", st);
  const start = S.cur ? Math.max(0, CF.list.findIndex(t => t.key === S.cur.key)) : 0;
  CF.pos = start - 6 * M(); CF.tgt = start; CF.vel = 0; CF.open = true;
  $("#cf").classList.add("open"); cfMeta();
}
function closeCF() { CF.open = false; $("#cf").classList.remove("open"); }
function cfMeta() {
  const i = clamp(Math.round(CF.tgt), 0, CF.list.length - 1), t = CF.list[i]; if (!t) return;
  if ($("#cfT").dataset.k === t.key) return; $("#cfT").dataset.k = t.key;
  $("#cfT").textContent = t.title; $("#cfA").textContent = t.artist; applyPalette(t.cover);
  $(".cfmeta").animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 350, easing: "cubic-bezier(.16,1,.3,1)" });
}
function drawCF() {
  const k = 0.12, d = 0.72; CF.vel = (CF.vel + (CF.tgt - CF.pos) * k) * d; CF.pos += CF.vel;
  const size = Math.min(innerHeight * 0.34, 320);
  CF.items.forEach((el, i) => {
    const o = i - CF.pos, ao = Math.abs(o);
    if (ao > 14) { el.style.display = "none"; return; } el.style.display = "";
    const c = clamp(o, -1, 1), x = o * size * 0.32 + c * size * 0.55, z = -Math.min(ao, 1) * size * 0.75, ry = -c * 72;
    el.style.transform = `translate3d(${x}px,0,${z}px) rotateY(${ry}deg)`;
    el.style.zIndex = String(1000 - Math.round(ao * 10));
    el.firstElementChild.nextElementSibling.style.opacity = String(Math.min(0.65, ao * 0.18));
  });
}
$("#cfClose").onclick = closeCF; $("#bCF").onclick = openCF;
$("#cfStage").addEventListener("click", e => {
  const it = e.target.closest(".item"); if (!it) return; const i = +it.dataset.i;
  if (Math.round(CF.tgt) === i) playList(CF.list, i); else { CF.tgt = i; cfMeta(); }
});
$("#cf").addEventListener("wheel", e => { e.preventDefault(); CF.tgt = clamp(CF.tgt + Math.sign(e.deltaY || e.deltaX) * 1, 0, CF.list.length - 1); cfMeta(); }, { passive: false });
(() => {
  let sx = 0, st = 0, last = 0, lv = 0, dn = false, moved = false;
  $("#cfStage").addEventListener("pointerdown", e => { dn = true; moved = false; sx = e.clientX; st = CF.tgt; last = e.clientX; lv = 0; });
  addEventListener("pointermove", e => { if (!dn || !CF.open) return; const dx = e.clientX - sx; if (Math.abs(dx) > 5) moved = true; lv = e.clientX - last; last = e.clientX; CF.tgt = clamp(st - dx / 120, 0, CF.list.length - 1); });
  addEventListener("pointerup", () => { if (!dn) return; dn = false; if (moved) { CF.tgt = clamp(Math.round(CF.tgt - lv / 8), 0, CF.list.length - 1); cfMeta(); } });
  $("#cfStage").addEventListener("click", e => { if (moved) { e.stopImmediatePropagation(); moved = false; } }, true);
})();

/* ================================================================ settings / help / toasts */
function openModal(id) {
  const m = $("#" + id);
  $$(".card > *", m).forEach((c, i) => c.style.setProperty("--i", i));
  $$(".keys > *", m).forEach((c, i) => c.style.setProperty("--i", i));
  m.classList.remove("open"); void m.offsetWidth; m.classList.add("open");
}
function closeModals() { $$(".modal.open").forEach(m => m.classList.remove("open")); }
$$(".modal").forEach(m => m.addEventListener("click", e => { if (e.target === m || e.target.closest("[data-close]")) m.classList.remove("open"); }));
$("#btnHelp").onclick = () => openModal("help");
$("#btnSettings").onclick = () => { syncSwitches(); refreshYt(); openModal("settings"); };
function openSettingsFull() { syncSwitches(); refreshYt(); openModal("settings"); setTimeout(() => $("#fullSec").scrollIntoView({ behavior: "smooth", block: "start" }), 350); }
async function refreshYt() {
  const el = $("#ytStat");
  try {
    const y = await api("yt"); S.yt = y;
    el.className = "ytstat mono " + (y.state === "ready" ? (y.runtime ? "ok" : "") : y.state === "missing" ? "bad" : "");
    $("span", el).textContent = y.state === "ready"
      ? `yt-dlp ${y.version} · JS runtime: ${y.runtime || "none"} · ffmpeg: ${y.ffmpeg ? "yes" : "no (not needed)"} · ${y.count} full tracks (${y.diskMB} MB) · preview cache ${y.cacheMB} MB${y.msg ? " · " + y.msg : ""}`
      : y.state === "installing" || y.state === "checking" ? (y.msg || "setting up yt-dlp…") : `unavailable: ${y.msg}`;
    $$("#cookieSel button").forEach(b => b.classList.toggle("on", b.dataset.b === (y.cookies || "")));
    $$("#capSel button").forEach(b => b.classList.toggle("on", +b.dataset.mb === (y.capMB ?? 3000)));
    $$("#vCapSel button").forEach(b => b.classList.toggle("on", +b.dataset.mb === (y.videoCapMB ?? 5000)));
    $$("#vQualSel button").forEach(b => b.classList.toggle("on", +b.dataset.q === (y.videoQuality ?? 480)));
    $$("#vHqSel button").forEach(b => b.classList.toggle("on", +b.dataset.q === (y.videoHq ?? 1080)));
    $("#vAutoSw").classList.toggle("on", y.videoAuto !== false);
    $("#vStat").textContent = `${y.videoCount || 0} videos · ${y.videoMB || 0} MB`;
    if (y.state === "installing" || y.state === "checking") setTimeout(() => $("#settings").classList.contains("open") && refreshYt(), 1500);
  } catch (e) { el.className = "ytstat mono bad"; $("span", el).textContent = "server not reachable"; }
}
$("#swFull").onclick = () => { S.prefs.full = !fullOn(); syncSwitches(); setChip(); save(); };
$("#swFullPl").onclick = () => { S.prefs.fullPlaylist = !S.prefs.fullPlaylist; syncSwitches(); save(); };
$("#cookieSel").onclick = async e => { const b = e.target.closest("button"); if (!b) return; await post("config", { cookies_browser: b.dataset.b }).catch(() => {}); refreshYt(); toast(b.dataset.b ? `Using ${b.textContent} cookies for YouTube` : "No browser cookies"); };
$("#ytUpdate").onclick = async () => { await post("yt/update", {}).catch(() => {}); toast("Updating yt-dlp in the background…"); setTimeout(refreshYt, 600); };
$("#vAutoSw") && ($("#vAutoSw").onclick = async () => { const on = !$("#vAutoSw").classList.contains("on"); await post("config", { video_auto: on }).catch(() => {}); S.prefs.videoAuto = on; save(); refreshYt(); });
$("#vQualSel").onclick = async e => { const b = e.target.closest("button"); if (!b) return; await post("config", { video_quality: +b.dataset.q }).catch(() => {}); refreshYt(); toast(`New videos download at up to ${b.textContent}`); };
$("#vHqSel").onclick = async e => { const b = e.target.closest("button"); if (!b) return; await post("config", { video_hq: +b.dataset.q }).catch(() => {}); refreshYt(); toast(+b.dataset.q ? `Watched videos will sharpen to ${b.textContent}` : "Videos stay at the quick quality"); };
$("#vCapSel").onclick = async e => { const b = e.target.closest("button"); if (!b) return; await post("config", { video_cap_mb: +b.dataset.mb }).catch(() => {}); refreshYt(); toast(+b.dataset.mb ? `Videos limited to ${b.textContent}` : "No video storage limit"); };
$("#vClear").onclick = async () => { await post("video/clear", {}).catch(() => {}); toast("Downloaded videos deleted"); refreshYt(); if (S.cur) VID.track(S.cur); };
$("#capSel").onclick = async e => { const b = e.target.closest("button"); if (!b) return; await post("config", { full_cap_mb: +b.dataset.mb }).catch(() => {}); refreshYt(); toast(+b.dataset.mb ? `Full tracks limited to ${b.textContent}` : "No storage limit"); };
$("#fullClear").onclick = async () => { await post("full/clear", {}).catch(() => {}); toast("Downloaded tracks deleted"); refreshYt(); };
function syncSwitches() {
  $("#swFull").classList.toggle("on", fullOn()); $("#swFullPl").classList.toggle("on", !!S.prefs.fullPlaylist);
  $("#swRand").classList.toggle("on", !!S.prefs.vizRandom); $("#swAuto").classList.toggle("on", autoOn());
  $("#lfState").textContent = S.lastfm ? "Last.fm key saved." : "No key saved.";
}
$("#swPhone").classList.toggle("on", root.classList.contains("mobile"));
$("#swPhone").onclick = () => {
  const on = !root.classList.contains("mobile");
  try { localStorage.setItem("resonance-layout", on ? "phone" : "desktop"); } catch (e) { /* private mode */ }
  $("#swPhone").classList.toggle("on", on);
  const u = new URL(location.href); u.searchParams.delete("mobile");
  setTimeout(() => location.replace(u.href), 250);   // the two layouts arrange the page differently: reload into the other one
};
$("#swRand").onclick = () => { S.prefs.vizRandom = !S.prefs.vizRandom; syncSwitches(); save(); };
$("#swAuto").onclick = () => { S.prefs.autoplay = !autoOn(); syncSwitches(); renderUpNext(); save(); };
$("#lfSave").onclick = async () => {
  try { const r = await post("config", { lastfm_key: $("#lfKey").value }); S.lastfm = r.lastfm; S.tagCache.clear(); $("#lfKey").value = ""; syncSwitches(); toast(r.lastfm ? "Last.fm connected" : "Last.fm key cleared"); }
  catch (e) { toast("Couldn't save the key."); }
};
function toast(msg, cover) {
  const el = document.createElement("div"); el.className = "toast";
  el.innerHTML = `${cover ? `<img src="${img(cover)}" alt="">` : ""}<span>${esc(msg)}</span>`;
  $("#toasts").append(el);
  while ($("#toasts").children.length > 3) $("#toasts").firstElementChild.remove();
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 420); }, 2600);
}

/* ================================================================ keyboard */
addEventListener("keydown", e => {
  const typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName);
  if (e.key === "Escape") {
    if ($("#popmenu")) return $("#popmenu").remove();
    if ($("#vmenu") && $("#vmenu").classList.contains("open")) return VID.toggleMenu(false);
    if (window.VID && VID.exitFull()) return;
    if ($("#upnext").classList.contains("open")) return toggleUpNext(false);
    if ($(".modal.open")) return closeModals();
    if (CF.open) return closeCF();
    if ($("#imm").classList.contains("open")) return closeImm();
    if (typing) return document.activeElement.blur();
    if (S.sel) return deselect();
    if (body.classList.contains("lib-open")) return toggleLib(false);
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (CF.open) {
    if (e.key === "ArrowRight") { CF.tgt = clamp(Math.round(CF.tgt) + 1, 0, CF.list.length - 1); cfMeta(); e.preventDefault(); return; }
    if (e.key === "ArrowLeft") { CF.tgt = clamp(Math.round(CF.tgt) - 1, 0, CF.list.length - 1); cfMeta(); e.preventDefault(); return; }
    if (e.key === "Enter") { playList(CF.list, Math.round(CF.tgt)); return; }
  }
  const k = e.key.toLowerCase();
  if (e.key === "/") { e.preventDefault(); prompt.focus(); }
  else if (e.key === "?") openModal("help");
  else if (e.key === " ") { e.preventDefault(); togglePlay(); }
  else if (k === "n") next();
  else if (k === "p") prev();
  else if (k === "f") $("#imm").classList.contains("open") ? closeImm() : openImm();
  else if (k === "v") { if (!$("#imm").classList.contains("open")) openImm(); setViz(VIZ[(VIZ.indexOf(immMode) + 1) % VIZ.length]); }
  else if (k === "l") { if (!$("#imm").classList.contains("open")) openImm(); toggleImmLyrics(); }
  else if (k === "c") CF.open ? closeCF() : openCF();
  else if (k === "b") toggleLib();
  else if (k === "o") LIB.open();
  else if (k === "a" && S.sel) addToPlaylist(S.sel.t, $(".row.sel .cov") || $("#dcov"));
  else if (e.key === "ArrowRight" && S.cur) E.seek(E.pos() + 5);
  else if (e.key === "ArrowLeft" && S.cur) E.seek(E.pos() - 5);
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const rows = $$(".row").filter(r => !r.closest(".vgrp:not(.open)")); if (!rows.length) return; e.preventDefault();
    let i = rows.findIndex(r => r.classList.contains("sel"));
    i = i < 0 ? (e.key === "ArrowDown" ? 0 : rows.length - 1) : clamp(i + (e.key === "ArrowDown" ? 1 : -1), 0, rows.length - 1);
    const r = rows[i], list = S.lists.get(r.dataset.list) || []; select(list[+r.dataset.idx], r, list, true, r.dataset.list);
  } else if (e.key === "Enter" && S.sel) playSelected();
  else if (k === "q") toggleUpNext();
});

/* ================================================================ main loop */
const bigPlay = $("#bPlay"), vinylLabel = $(".vinyl .label");
let lastT = 0;
function tick(now) {
  requestAnimationFrame(tick);
  const dt = now - lastT;
  analyse(now);
  void dt; lastT = now;
  stepTilts();
  if (window.VID) VID.frame(now);
  if (S.playing && S.motion) {   // small things breathe with the kick drum (not the background)
    const b = AU.beat * M();
    if (b > 0.02 || bigPlay._b) { bigPlay.style.transform = b > 0.02 ? `scale(${1 + 0.06 * b})` : ""; vinylLabel.style.transform = `scale(${1 + 0.12 * b})`; bigPlay._b = b > 0.02; }
  }
  FX.draw();
  if (S.cur || AU.energy > 0.001) drawBar(); else if (!drawBar._idle || now - drawBar._idle > 66) { drawBar(); drawBar._idle = now; }
  if ($("#imm").classList.contains("open")) drawImm(now);
  if (CF.open) drawCF();
}

/* ================================================================ boot */
addEventListener("resize", () => { FX.resize(); placeModePill(); magEls = $$("[data-magnet]"); if ($("#imm").classList.contains("open")) resizeImm(); toggleLib(body.classList.contains("lib-open")); });
$("#motion").addEventListener("input", e => setMotion(+e.target.value, false));
$("#motion").addEventListener("change", () => save());
async function boot() {
  $("#ver").textContent = "v" + VERSION;
  buildHero();
  $$(".lacts .rbtn").forEach((b, i) => b.style.setProperty("--i", i));
  $$(".modes .mode").forEach((b, i) => b.style.setProperty("--i", i));
  magEls = $$("[data-magnet]");
  reveal($("#heroTitle"), "Play something.");
  makeTilt($(".sleeve"), { max: 18, lift: 1.08 });
  requestAnimationFrame(() => { placeModePill(); typePlaceholders(); });
  try {
    const [cfg, lib] = await Promise.all([api("config"), api("library")]);
    S.lastfm = cfg.lastfm; $("#dataDir").textContent = cfg.dataDir; S.lib = lib;
  } catch (e) {
    let backup = null; try { backup = JSON.parse(localStorage.getItem("resonance-backup")); } catch (_) { /* none */ }
    S.lib = backup || { version: 1, active: "pl-main", playlists: [{ id: "pl-main", name: "Heavy Rotation", created: Date.now(), tracks: [] }] };
    setTimeout(() => toast("Can't reach the server. Start it with the launcher so playlists save to disk."), 1200);
  }
  if (!S.lib.playlists || !S.lib.playlists.length) S.lib.playlists = [{ id: "pl-main", name: "Heavy Rotation", created: Date.now(), tracks: [] }];
  const p = S.lib.prefs || {};
  Object.assign(S.prefs, p);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  setMotion(p.motion ?? (reduce ? 3 : 11), false);
  $("#vol").value = S.prefs.vol; $("#vol").style.setProperty("--v", S.prefs.vol * 100 + "%");
  setViz(S.prefs.viz || "halo");
  roll($("#libCount"), activePl().tracks.length);
  renderLib();
  requestAnimationFrame(tick);
  window.VID && VID.boot();
  setTimeout(() => prompt.focus({ preventScroll: true }), 900);
}
boot();
