/* RESONANCE · listening memory
   Every listen ends in one of: complete, partial, skip (before halfway), early (under 30 s
   heard), plus replays. These go to a local file (server: listening.json + listening.log) and
   come back as a compact taste summary that:
     · re-ranks autoplay (what you skip sinks, what you finish and replay rises, artists you
       play at this hour of day get a nudge),
     · steers Change me (a song you skipped while it was supposed to be "anxious" stops being
       picked for anxious), and
     · wears the records: the more a song has been played, the more its vinyl and sleeve show it. */
(() => {
"use strict";
const memOn = () => S.prefs.memory !== false;

/* ================================================================ taste (what the page knows) */
const T = window.TASTE = { d: { tracks: {}, artists: {} } };
T.load = () => api("taste").then(d => { T.d = d || T.d; T.wearNow(); }).catch(() => {});
T.track = key => T.d.tracks[key] || null;          // [plays, completes, skips, early, replays, last, moodSkips]
T.artist = name => T.d.artists[name] || null;      // [plays, completes, skips, hours[24]]
T.plays = key => { const r = T.track(key); return r ? r[0] : 0; };

T.score = t => {
  let s = 0;
  const r = T.track(t.key), a = T.artist(t.artist);
  if (r) { const [, c, sk, early, rep] = r; s += 0.35 * Math.log1p(c) + 0.3 * Math.log1p(rep) - 0.55 * Math.log1p(early) - 0.25 * Math.log1p(Math.max(0, sk - early)); }
  if (a) {
    const [p, c, sk, h] = a, n = p + sk;
    if (n >= 3) s += 0.7 * ((c + 1) / (n + 2) - 0.5);
    const tot = h.reduce((x, y) => x + y, 0), hr = new Date().getHours();
    if (tot >= 8) { const near = h[hr] + 0.5 * (h[(hr + 23) % 24] + h[(hr + 1) % 24]); s += clamp(near / tot * 12 - 0.5, -0.3, 0.4); }   // a nudge toward what you play at this hour
  }
  return s;
};
T.blocked = t => {
  const r = T.track(t.key); if (r && r[3] >= 2 && r[1] === 0) return true;                       // skipped early twice, never finished
  const a = T.artist(t.artist); if (a && a[2] >= 5 && a[1] / (a[0] + a[2]) < 0.15) return true;   // an artist you keep skipping
  return false;
};
T.rerank = list => {
  const ok = list.filter(t => !T.blocked(t));
  return ok.map((t, i) => [t, i - 5 * T.score(t)]).sort((x, y) => x[1] - y[1]).map(x => x[0]);
};
/* Change me: a cost to add for picking t at mood waypoint w */
T.journey = (t, w) => {
  const r = T.track(t.key); if (!r) return 0;
  let s = 0;
  for (const [v, e] of r[6] || []) s += 0.9 * Math.exp(-((v - w.v) ** 2 + (e - w.e) ** 2) / 0.03);   // you skipped it when it was meant to feel like this
  s += 0.25 * Math.log1p(r[3]) - 0.12 * Math.log1p(r[1]) - 0.08 * Math.log1p(r[4]);
  return s;
};
/* wear: 0 (new) … 1 (played to death), log-scaled so the first plays show */
T.wear = key => clamp(Math.log2(1 + T.plays(key)) / 5.5, 0, 1);
T.wearNow = () => { if (S.cur) root.style.setProperty("--wear", T.wear(S.cur.key).toFixed(3)); };

/* ================================================================ recording listens */
const L = { t: null };
function fresh(t) { return { t, heard: 0, maxPos: 0, lastPos: null, ended: false, kind: null, dur: 0, mood: journeyMood(t), t0: performance.now() }; }
function journeyMood(t) {
  if (!t || !S.ctx || S.ctx.kind !== "journey" || !window.JRN) return null;
  const J = JRN.state(); if (!J || !J.list || !J.W) return null;
  const i = J.list.findIndex(x => x.key === t.key); const w = i >= 0 ? J.W[i] : null;
  return w ? { v: +w.v.toFixed(2), e: +w.e.toFixed(2) } : null;
}
function send(t, o, secs, mood) {
  // update the local copy straight away so the next autoplay batch already knows
  const r = T.d.tracks[t.key] = T.d.tracks[t.key] || [0, 0, 0, 0, 0, 0, []];
  const a = T.d.artists[t.artist] = T.d.artists[t.artist] || [0, 0, 0, new Array(24).fill(0)];
  const hour = new Date().getHours(), played = o === "complete" || secs >= 30;
  if (o === "replay") r[4]++;
  else {
    if (played) { r[0]++; a[0]++; a[3][hour]++; }
    if (o === "complete") { r[1]++; a[1]++; }
    if (o === "skip" || o === "early") { r[2]++; a[2]++; if (o === "early") r[3]++; if (mood) r[6] = [...(r[6] || []), [mood.v, mood.e]].slice(-8); }
  }
  r[5] = Date.now() / 1000;
  if (!memOn()) return;
  post("listen", { key: t.key, id: t.id, src: t.src, title: t.title, artist: t.artist, album: t.album || "", cover: t.cover || "",
    o, secs: Math.round(secs), hour, mood: (o === "skip" || o === "early") ? mood : null }).catch(() => {});
}
function finalize() {
  const c = L.cur; L.cur = null;
  if (!c || !c.t) return;
  const dur = c.t.duration || c.dur || 0;
  if (c.heard < 1.5 && !c.ended) return;                                          // never really started
  let o;
  if (c.ended) o = "complete";
  else { const frac = dur ? c.maxPos / dur : 0; o = frac >= 0.9 ? "complete" : c.heard < 30 ? "early" : frac < 0.5 ? "skip" : "partial"; }
  if (c.kind === "preview" && o === "complete") o = "partial";                    // a 30-second preview isn't the song
  send(c.t, o, c.heard, c.mood);
}
window.MEM = {
  track(t) {
    const prev = L.cur && L.cur.t;
    finalize();
    if (prev && prev.key === t.key) send(t, "replay", 0);
    L.cur = fresh(t);
    root.style.setProperty("--wear", T.wear(t.key).toFixed(3));
  },
  ended() { if (L.cur) L.cur.ended = true; },
  /* the phone played these on its own while the page slept: heard to the end */
  backfill(list) { (list || []).forEach(t => send(t, "complete", t.duration || 180)); },
};
setInterval(() => {
  const c = L.cur; if (!c || !S.cur || S.cur.key !== c.t.key) return;
  const p = E.pos(), d = E.dur || 0;
  if (S.playing && c.lastPos != null) {
    const dp = p - c.lastPos;
    if (dp > 0 && dp < 2.5) c.heard += dp;
    // pulled back to the start after most of it (repeat-one, or "previous" restarting it): that's a replay
    if (c.lastPos > 0.6 * (c.t.duration || d || 1e9) && p < 3) { c.ended = true; finalize(); send(c.t, "replay", 0); L.cur = fresh(S.cur); return; }
  }
  c.lastPos = p; c.maxPos = Math.max(c.maxPos, p); c.dur = d; c.kind = E.kind;
}, 500);
addEventListener("pagehide", finalize);

/* ================================================================ "Your listening" */
document.body.insertAdjacentHTML("beforeend", `
<div class="ovl modal" id="mem" role="dialog" aria-label="Your listening"><div class="card memcard">
  <div class="mh"><div><h2>Your listening</h2><p id="memSince"></p></div><button class="ib" id="memX" aria-label="Close">${IC.x}</button></div>
  <div class="sel-row" id="memRange"><button data-d="7">7 days</button><button data-d="30">30 days</button><button data-d="365">This year</button><button data-d="0">All time</button></div>
  <div id="memBody"><div class="dempty">Loading…</div></div>
</div></div>`);
const mem = $("#mem");
let memDays = 30;
const hrs = h => h === 0 ? "12a" : h < 12 ? h + "a" : h === 12 ? "12p" : (h - 12) + "p";
const fmtMin = m => m >= 90 ? `${(m / 60).toFixed(m >= 600 ? 0 : 1)} hours` : `${m} min`;
async function renderMem() {
  $$("#memRange button").forEach(b => b.classList.toggle("on", +b.dataset.d === memDays));
  const body = $("#memBody");
  let d; try { d = await api(`memory?days=${memDays}`); } catch (e) { body.innerHTML = `<div class="dempty">Couldn't read your listening.</div>`; return; }
  $("#memSince").textContent = d.listens ? `Since ${new Date(d.since * 1000).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}. Kept on this device only.` : "";
  if (!d.listens) { body.innerHTML = `<div class="dempty" style="padding:30px 0">${memOn() ? "Nothing yet. Play some music and come back: this fills in as you listen." : "Remembering is off (Settings ▸ Your listening)."}</div>`; return; }
  const maxH = Math.max(1, ...d.hours), peak = d.hours.indexOf(Math.max(...d.hours));
  const sleeve = (x, i, sub) => `<button class="mrec" data-key="${esc(x.key)}" style="--i:${i};--wear:${T.wear(x.key).toFixed(2)}"><span class="msl"><img src="${img(x.cover)}" alt="" loading="lazy"></span><b>${esc(x.title)}</b><small>${esc(x.artist)}${sub ? ` · ${sub}` : ""}</small></button>`;
  const maxA = Math.max(1, ...d.topArtists.map(a => a.n));
  body.innerHTML = `
    <div class="mstats">
      <div><b>${fmtMin(d.minutes)}</b><span>listened</span></div><div><b>${d.songs}</b><span>songs</span></div>
      <div><b>${d.artists}</b><span>artists</span></div><div><b>${d.activeDays}</b><span>days with music</span></div>
      <div><b>${d.streak}</b><span>day streak, longest</span></div></div>
    <h3>When you listen <small>most around ${hrs(peak)}</small></h3>
    <div class="mhours">${d.hours.map((n, h) => `<i style="--h:${(n / maxH).toFixed(3)};--i:${h}" title="${hrs(h)}: ${n} plays"></i>`).join("")}</div>
    <div class="mhlab"><span>12a</span><span>6a</span><span>12p</span><span>6p</span><span></span></div>
    ${d.worn.length ? `<h3>Worn records <small>played the most, ever</small></h3><div class="mgrid">${d.worn.map((x, i) => sleeve(x, i, `${x.n} plays`)).join("")}</div>` : ""}
    <h3>On repeat</h3><div class="mgrid">${d.topSongs.slice(0, 8).map((x, i) => sleeve(x, i, `${x.n}×`)).join("")}</div>
    <h3>Artists</h3><div class="martists">${d.topArtists.map((a, i) => `<button data-artist="${esc(a.name)}" style="--i:${i}"><span>${esc(a.name)}</span><i style="--w:${(a.n / maxA).toFixed(3)}"></i><small>${a.n}</small></button>`).join("")}</div>
    ${d.skipped.length ? `<h3>Skipped most <small>autoplay already plays these less</small></h3><div class="mskip">${d.skipped.map(x => `<div><img src="${img(x.cover)}" alt=""><span><b>${esc(x.title)}</b><small>${esc(x.artist)} · skipped ${x.n}×</small></span><button class="rbtn" data-forget="${esc(x.key)}">Forget</button></div>`).join("")}</div>` : ""}`;
}
const openMem = () => { mem.classList.add("open"); renderMem(); };
$("#memX").onclick = () => mem.classList.remove("open");
mem.addEventListener("pointerdown", e => { if (e.target === mem) mem.classList.remove("open"); });
$("#memRange").onclick = e => { const b = e.target.closest("button"); if (b) { memDays = +b.dataset.d; renderMem(); } };
$("#memBody").addEventListener("click", async e => {
  const f = e.target.closest("[data-forget]");
  if (f) { await post("memory/forget", { key: f.dataset.forget }); delete T.d.tracks[f.dataset.forget]; toast("Forgotten."); renderMem(); return; }
  const r = e.target.closest(".mrec");
  if (r) {
    const key = r.dataset.key, src = key.split(":")[0], id = key.split(":")[1];
    try { const tr = (await api(`track?src=${src}&id=${id}`)).track; if (tr) { mem.classList.remove("open"); playList([tr], 0, { kind: "single", label: "Your listening" }); } } catch (er) { toast("Couldn't load that song."); }
    return;
  }
  const a = e.target.closest("[data-artist]");
  if (a) { mem.classList.remove("open"); runArtist({ artist: a.dataset.artist }, a.getBoundingClientRect()); }
});
$("#btnMem").onclick = openMem;
$("#memOpen").onclick = () => { $("#settings").classList.remove("open"); openMem(); };
$("#memForget").onclick = async () => {
  if (!confirm("Forget everything Resonance has learned about your listening? This can't be undone.")) return;
  await post("memory/forget", {}); T.d = { tracks: {}, artists: {} }; T.wearNow(); toast("Your listening history is gone.");
};
const syncMem = () => $("#swMem").classList.toggle("on", memOn());
$("#swMem").onclick = () => { S.prefs.memory = !memOn(); syncMem(); save(); };
addEventListener("keydown", e => { if (e.key === "Escape" && mem.classList.contains("open")) { mem.classList.remove("open"); e.stopImmediatePropagation(); } }, true);
$("#btnSettings").addEventListener("click", syncMem);
window.MEMUI = { open: openMem };
setTimeout(syncMem, 0);
T.load();
})();
