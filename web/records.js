/* RESONANCE · the record shop
   · Liner notes: the back of the sleeve. Writers, producers, players, what it samples and
     who sampled it (MusicBrainz, via the ISRC Deezer gives us), release date and label, and
     your own history with it. A "Liner notes" tab in the details, and you can turn the cover
     over: click the cover in the details, or tap the sleeve in Now Playing on a phone.
   · Crates: flip through a playlist the way you'd dig through a crate of records.
   · Wear: records played a lot look it (styles in records.css, amount from listening memory). */
(() => {
"use strict";
const hap = k => window.NativeEngine && NativeEngine.haptic(k || "light");
const shopOn = () => S.prefs.shop !== false;
/* the whole record-shop layer can be switched off (Settings ▸ Look): body.shop-off hides it in CSS,
   and the handlers below check shopOn() so nothing turns over or opens while it's off */
function applyShop() {
  body.classList.toggle("shop-off", !shopOn());
  const b = $("#swShop"); if (b) b.classList.toggle("on", shopOn());
  if (!shopOn()) {
    $$(".flipped").forEach(el => el.classList.remove("flipped"));
    if ($("#crate").classList.contains("open")) CRATE.close();
    if (S.detailTab === "notes") { S.detailTab = "vibes"; if (S.sel && $("#dTabs")) setTab("vibes", S.sel.t); }
  }
}

/* ================================================================ liner notes */
const cache = new Map();
async function notes(t) {
  if (cache.has(t.key)) return cache.get(t.key);
  const d = await api(`liner?src=${enc(t.src || "dz")}&id=${enc(t.id || "")}&artist=${enc(t.artist)}&title=${enc(t.titleShort || t.title)}`);
  if (!d.error) cache.set(t.key, d);
  return d;
}
function linerHTML(t, d, compact) {
  const yr = (d.released || "").slice(0, 4);
  const dt = d.released && d.released.length >= 10 ? new Date(d.released + "T12:00:00").toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }) : yr;
  const row = (k, v) => `<div class="lnrow"><small>${esc(k)}</small><span>${v}</span></div>`;
  const link = x => `<button class="lnlink" data-q="${esc(x.artist + " " + x.title)}">${esc(x.title)}<em>${esc(x.artist)}</em></button>`;
  const r = window.TASTE && TASTE.track(t.key);
  const mine = r && r[0] ? `You've played this ${r[0] === 1 ? "once" : r[0] + " times"}${r[1] ? `, all the way through ${r[1] === r[0] ? "every time" : r[1] + "×"}` : ""}${r[5] ? `. Last on ${new Date(r[5] * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""}.` : "Not in your listening yet.";
  let h = `<div class="liner${compact ? " compact" : ""}">`;
  h += `<div class="lnhead"><b>${esc(t.title)}</b><span>${esc(t.artist)}${dt ? ` · ${esc(dt)}` : ""}</span>${d.label ? `<span class="lnlabel">${esc(d.label)}</span>` : ""}</div>`;
  if (d.cover) h += `<div class="lnnote">A cover version.</div>`;
  h += d.credits.length ? d.credits.map(c => row(c.role, c.names.map(esc).join(", "))).join("") : `<div class="lnnote">No credits on file for this recording${d.error ? " (MusicBrainz didn't answer, try again in a moment)" : ""}.</div>`;
  if (d.samples.length) h += `<h4>Samples</h4><div class="lnlinks">${d.samples.map(link).join("")}</div>`;
  if (d.sampledBy.length) h += `<h4>Sampled by</h4><div class="lnlinks">${d.sampledBy.slice(0, compact ? 4 : 8).map(link).join("")}</div>`;
  h += `<div class="lnmine">${esc(mine)}</div>`;
  h += `<div class="lnsrc">${d.sources.length ? "From " + d.sources.join(" and ") : ""}${d.isrc ? ` · ISRC ${esc(d.isrc)}` : ""}</div></div>`;
  return h;
}
function wireLinks(el) {
  el.addEventListener("click", e => {
    const b = e.target.closest(".lnlink"); if (!b) return;
    e.stopPropagation(); MOBclose(); runSearch(b.dataset.q, b.getBoundingClientRect());
  });
}
const MOBclose = () => { if (window.MOB && body.classList.contains("np-open")) MOB.closeNP(); };
window.LN = {
  async load(pane, t) {
    pane.innerHTML = `<div class="dempty">Turning the sleeve over…</div>`;
    let d; try { d = await notes(t); } catch (e) { d = null; }
    if (!S.sel || S.sel.t.key !== t.key || !$("#dTabs button.on[data-tab=notes]")) return;
    if (!d) { pane.innerHTML = `<div class="dempty">Couldn't reach MusicBrainz.</div>`; return; }
    pane.innerHTML = linerHTML(t, d); wireLinks(pane.firstElementChild);
  },
};

/* turn a cover over: rotate to edge-on, swap faces, rotate back (works on any element, no 3D context needed) */
async function flip(el, t, backHost) {
  if (el._flipping) return; el._flipping = true;
  const toBack = !el.classList.contains("flipped");
  const m = S.motion > 0;
  hap("medium");
  if (m) await el.animate([{ transform: "perspective(900px) rotateY(0)" }, { transform: "perspective(900px) rotateY(90deg)" }], { duration: 170, easing: "cubic-bezier(.5,0,1,.5)" }).finished;
  el.classList.toggle("flipped", toBack);
  let back = $(".lnback", backHost || el);
  if (toBack) {
    if (!back) { back = document.createElement("div"); back.className = "lnback"; (backHost || el).append(back); wireLinks(back); }
    back.innerHTML = `<div class="dempty">…</div>`;
    notes(t).then(d => { if (el.classList.contains("flipped")) back.innerHTML = linerHTML(t, d, true); }).catch(() => { back.innerHTML = `<div class="dempty">Couldn't reach MusicBrainz.</div>`; });
  }
  if (m) await el.animate([{ transform: "perspective(900px) rotateY(-90deg)" }, { transform: "perspective(900px) rotateY(0)" }], { duration: 380, easing: "cubic-bezier(.2,1.3,.4,1)" }).finished;
  el._flipping = false;
}
// details: the cover turns over
$("#detailInner").addEventListener("click", e => {
  const c = e.target.closest("#dcov"); if (!c || e.target.closest(".lnlink") || !shopOn()) return;
  if (S.sel) flip(c, S.sel.t);
});
// phone Now Playing: tap the sleeve
const npSleeve = $("#dock .sleeve");
npSleeve.addEventListener("click", e => {
  if (!html().classList.contains("mobile") || !S.cur || e.target.closest(".lnlink") || !shopOn()) return;
  e.stopPropagation(); flip(npSleeve, S.cur);
});
function html() { return document.documentElement; }
// a new song arrives face up
new MutationObserver(() => { if (npSleeve.classList.contains("flipped") && S.cur) { npSleeve.classList.remove("flipped"); } })
  .observe($("#npSleeve"), { attributes: true, attributeFilter: ["src"] });

/* ================================================================ crates */
document.body.insertAdjacentHTML("beforeend", `
<div class="ovl" id="crate" role="dialog" aria-label="Crate">
  <div class="crtop"><span id="crName"></span><div class="grow"></div><button class="rbtn" id="crPlay">Play this</button><button class="rbtn" id="crClose">Close</button></div>
  <div class="crstage" id="crStage"><div class="crrecs" id="crRecs"></div><div class="crbox"><span id="crLabel"></span></div></div>
  <div class="crmeta"><b id="crT"></b><small id="crA"></small></div>
  <div class="crhint">Scroll, swipe<span class="kh"> or use the arrow keys</span> to flip · tap the front record to play it</div>
</div>`);
const C = { tracks: [], i: 0, play: null, els: new Map() };
const crate = $("#crate"), recs = $("#crRecs");
function placeCrate() {
  const n = C.tracks.length, lo = Math.max(0, C.i - 4), hi = Math.min(n - 1, C.i + 16);
  for (const [k, el] of C.els) if (k < lo || k > hi) { el.remove(); C.els.delete(k); }
  for (let k = lo; k <= hi; k++) {
    let el = C.els.get(k);
    if (!el) {
      const t = C.tracks[k];
      el = document.createElement("button"); el.className = "crec"; el.dataset.k = k;
      el.style.setProperty("--wear", window.TASTE ? TASTE.wear(t.key).toFixed(2) : 0);
      el.innerHTML = `<img src="${img(t.coverXL || t.cover)}" alt="" loading="lazy" decoding="async"><i class="edge"></i>`;
      recs.append(el); C.els.set(k, el);
    }
    const d = k - C.i;
    el.style.zIndex = String(500 - Math.abs(d) * 2 - (d < 0 ? 1 : 0));
    el.style.setProperty("--d", d);
    el.classList.toggle("front", d === 0); el.classList.toggle("past", d < 0);
  }
  const t = C.tracks[C.i]; if (!t) return;
  $("#crT").textContent = t.title;
  const plays = window.TASTE ? TASTE.plays(t.key) : 0;
  $("#crA").textContent = `${t.artist}${t.album ? " · " + t.album : ""}${plays ? ` · played ${plays}×` : ""} · ${C.i + 1} of ${n}`;
}
function step(dir) {
  const ni = clamp(C.i + dir, 0, C.tracks.length - 1); if (ni === C.i) return;
  C.i = ni; hap(); placeCrate();
}
window.CRATE = {
  open(tracks, name, play) {
    if (!tracks || !tracks.length || !shopOn()) return;
    C.tracks = tracks; C.play = play; C.i = 0; C.els.forEach(el => el.remove()); C.els.clear();
    $("#crName").textContent = `${name || "Crate"} · ${tracks.length} records`; $("#crLabel").textContent = name || "";
    crate.classList.add("open"); placeCrate();
  },
  close() { crate.classList.remove("open"); },
};
$("#crClose").onclick = CRATE.close;
$("#crPlay").onclick = () => { const i = C.i; CRATE.close(); C.play && C.play(i); };
recs.addEventListener("click", e => {
  const el = e.target.closest(".crec"); if (!el || C.dragged) return;
  const k = +el.dataset.k;
  if (k === C.i) { hap("medium"); CRATE.close(); C.play && C.play(k); } else { C.i = k; hap(); placeCrate(); }
});
let wheelAcc = 0;
$("#crStage").addEventListener("wheel", e => { e.preventDefault(); wheelAcc += e.deltaY; while (Math.abs(wheelAcc) > 60) { step(Math.sign(wheelAcc)); wheelAcc -= 60 * Math.sign(wheelAcc); } }, { passive: false });
// drag down = pull the front record toward you (next); up = put it back
let dy0 = null, acc = 0;
$("#crStage").addEventListener("pointerdown", e => { dy0 = e.clientY; acc = 0; C.dragged = false; });
$("#crStage").addEventListener("pointermove", e => {
  if (dy0 == null) return; const d = e.clientY - dy0; dy0 = e.clientY; acc += d;
  if (Math.abs(acc) > 8) C.dragged = true;
  while (Math.abs(acc) > 46) { step(Math.sign(acc)); acc -= 46 * Math.sign(acc); }
});
addEventListener("pointerup", () => { dy0 = null; setTimeout(() => { C.dragged = false; }, 0); });
addEventListener("keydown", e => {
  if (!crate.classList.contains("open")) return;
  if (["ArrowDown", "ArrowRight"].includes(e.key)) { e.preventDefault(); step(1); }
  else if (["ArrowUp", "ArrowLeft"].includes(e.key)) { e.preventDefault(); step(-1); }
  else if (e.key === "Enter") { e.preventDefault(); $("#crPlay").click(); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); CRATE.close(); }
}, true);
$("#swShop").onclick = () => { S.prefs.shop = !shopOn(); applyShop(); save(); hap(); toast(shopOn() ? "Record shop on" : "Record shop off"); };
$("#btnSettings").addEventListener("click", applyShop);
applyShop();
// prefs arrive with the library a moment after load
let tries = 0; const wait = setInterval(() => { if (S.lib || ++tries > 40) { clearInterval(wait); applyShop(); } }, 250);
// the playlist drawer gets a way in too (desktop)
const lacts = $("#lib .lacts");
if (lacts) {
  lacts.insertAdjacentHTML("beforeend", `<button class="rbtn" id="lCrate" title="Flip through it like a crate">Dig</button>`);
  $("#lCrate").onclick = () => { const p = activePl(); CRATE.open(p.tracks, p.name, i => playList(p.tracks, i, { kind: "playlist", label: p.name })); };
}
})();
