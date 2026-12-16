/* RESONANCE · phone layout behaviour (see mobile.css for the reasoning).
   Rearranges the desktop DOM rather than duplicating it, so every existing feature keeps
   working: the dock becomes the Now Playing sheet, the library manager becomes the Library
   tab, the detail panel and Up next become bottom sheets. */
(() => {
"use strict";
const html = document.documentElement;
if (!html.classList.contains("mobile")) return;
const ios = html.classList.contains("ios");
const hap = (k = "light") => { if (window.NativeEngine) NativeEngine.haptic(k); };
const svg = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const I = {
  listen: svg('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  library: svg('<rect x="3.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.6"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><path d="M14 17h6M17 14v6"/>'),
  change: svg('<path d="M3 18c4 0 5-9 9-9s5 6 9 4"/><circle cx="3" cy="18" r="1.6" fill="currentColor"/><path d="M19 4v3M21.5 6.5l-2 .5M16.5 6.5l2 .5"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>'),
  down: svg('<path d="m6 9 6 6 6-6"/>'),
  more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>',
  lyrics: svg('<path d="M4 6h11M4 10h16M4 14h9M4 18h13"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  check: svg('<path d="m5 12 5 5 9-10"/>'),
};

/* sheets must sit above the floating bars, so they leave #app (its own stacking context) */
document.body.append($("#dock"), $("#detail"));

/* ================================================================ top bar + tab bar */
body.classList.add("tab-listen");
document.body.insertAdjacentHTML("afterbegin", `<div id="mtop"><div class="spacer"></div><button class="mtb" id="mSet" aria-label="Settings">${I.gear}</button></div>`);
const mtop = $("#mtop");
mtop.prepend($("header .logo"));
$("#mSet").onclick = () => { hap(); $("#btnSettings").click(); };

document.body.insertAdjacentHTML("beforeend", `<nav id="mtabs" aria-label="Sections"><span id="mtabPill"></span>
  <button class="mtab" data-tab="listen">${I.listen}<span>Listen</span></button>
  <button class="mtab" data-tab="change" id="mChange">${I.change}<span>Change me</span></button></nav>`);
// the library button keeps its id and badge, so "added to playlist" flights still land on it
const lb = $("#btnLib"), cnt = $(".count", lb);
lb.className = "mtab"; lb.dataset.tab = "library"; lb.innerHTML = `${I.library}<span>Library</span>`; lb.append(cnt);
$("#mtabs").insertBefore(lb, $("#mChange"));
lb.onclick = null;

function placePill() {
  const on = $(`.mtab[data-tab="${body.classList.contains("tab-library") ? "library" : "listen"}"]`), pill = $("#mtabPill");
  $$(".mtab").forEach(b => b.classList.toggle("on", b === on));
  pill.style.width = on.offsetWidth + "px"; pill.style.transform = `translateX(${on.offsetLeft - 5}px)`;
}
function tab(name) {
  if (name === "change") { hap(); JRN.open(); return; }
  const was = body.classList.contains("tab-library") ? "library" : "listen";
  body.classList.toggle("tab-library", name === "library"); body.classList.toggle("tab-listen", name === "listen");
  if (name === "library" && !LIB.isOpen()) LIB.open();
  if (name !== "library" && LIB.isOpen()) LIB.close();
  if (was !== name) hap();
  placePill();
}
$("#mtabs").addEventListener("click", e => { const b = e.target.closest(".mtab"); if (b) tab(b.dataset.tab); });
// anything that opens the old drawer or the manager lands on the Library tab; closing it returns to Listen
new MutationObserver(() => {
  if (body.classList.contains("lib-open")) { body.classList.remove("lib-open"); tab("library"); }
  if (!body.classList.contains("plm-open") && body.classList.contains("tab-library")) tab("listen");
}).observe(body, { attributes: true, attributeFilter: ["class"] });
// Change me progress shows on its tab
const bj = $("#bJourney"), mc = $("#mChange");
new MutationObserver(() => { mc.classList.toggle("jon", bj.classList.contains("on")); mc.style.cssText = bj.style.cssText; })
  .observe(bj, { attributes: true, attributeFilter: ["class", "style"] });
addEventListener("resize", placePill); requestAnimationFrame(placePill);

/* ================================================================ composer + keyboard */
const prompt = $("#prompt");
prompt.setAttribute("enterkeyhint", "search");
// only a tap means "I'm typing" (the desktop page focuses the box on its own; on a phone that
// would hide the tab bar and, in some browsers, pop the keyboard uninvited)
let tapAt = 0;
$("#composer").addEventListener("pointerdown", () => { tapAt = performance.now(); });
prompt.addEventListener("focus", () => { if (performance.now() - tapAt < 800) body.classList.add("typing"); else prompt.blur(); });
prompt.blur();
prompt.addEventListener("blur", () => setTimeout(() => { if (document.activeElement !== prompt) body.classList.remove("typing"); }, 120));
const vv = window.visualViewport;
function kb() {
  const k = vv ? Math.max(0, innerHeight - vv.height - vv.offsetTop) : 0;
  html.style.setProperty("--kb", k + "px");
  if (k > 0) window.scrollTo(0, 0);    // iOS scrolls the page to "help"; the composer already rides the keyboard
}
vv && vv.addEventListener("resize", kb); vv && vv.addEventListener("scroll", kb);
const done = () => setTimeout(() => prompt.blur(), 60);
$("#send").addEventListener("click", done);
prompt.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) done(); });
$("#modes").addEventListener("pointerdown", e => e.preventDefault());   // tapping a mode keeps the keyboard up
if (ios) { const p = $("#hero p"); if (p) p.textContent = p.textContent.replace("on this computer", "on this iPhone"); }

/* ================================================================ result rows: tap plays, hold (or ⋯) shows details */
const thread = $("#thread");
let pressT = null, pressed = null, longFired = false, pressXY = null;
thread.addEventListener("pointerdown", e => {
  const row = e.target.closest(".row"); if (!row || e.target.closest("button")) return;
  pressed = row; longFired = false; pressXY = [e.clientX, e.clientY];
  clearTimeout(pressT);
  pressT = setTimeout(() => { longFired = true; hap("medium"); const m = $('[data-act="more"]', row); m && m.click(); }, 480);
});
const cancelPress = e => { if (pressXY && e && Math.hypot(e.clientX - pressXY[0], e.clientY - pressXY[1]) < 8) return; clearTimeout(pressT); };
thread.addEventListener("pointermove", cancelPress);
thread.addEventListener("pointerup", () => clearTimeout(pressT));
thread.addEventListener("pointercancel", () => clearTimeout(pressT));
thread.addEventListener("scroll", () => clearTimeout(pressT), { passive: true });
thread.addEventListener("click", e => {
  const row = e.target.closest(".row"); if (!row) return;
  if (longFired && row === pressed) { e.stopPropagation(); e.preventDefault(); longFired = false; return; }
  if (e.target.closest("button")) return;                 // buttons keep their own meaning
  if (e.target.closest(".cov")) { hap(); setTimeout(deselect, 0); return; }   // the cover plays; no details sheet either
  e.stopPropagation(); hap();
  $(".cov", row).click();                                 // the cover's action is "play"
  deselect();                                             // …without opening the details sheet
}, true);
thread.addEventListener("contextmenu", e => { if (e.target.closest(".row")) e.preventDefault(); });

/* ================================================================ mini player */
document.body.insertAdjacentHTML("beforeend", `<div id="mini" aria-label="Now playing">
  <div class="mpeek l"></div><div class="mpeek r"></div>
  <div class="mvin"><div class="mdisc"><i><img alt=""></i></div><div class="msl"><img alt=""></div></div>
  <div class="mmeta"><div class="t"></div><div class="a"></div></div>
  <button class="mb" id="mPlay" aria-label="Play">${IC.play}</button>
  <button class="mb" id="mNext" aria-label="Next">${I.next}</button>
  <div class="mprog"><i></i></div></div>`);
const mini = $("#mini");
document.body.insertAdjacentHTML("beforeend", `<div id="mscrim" aria-hidden="true"></div>`);   // keeps scrolled content from showing between the floating bars
$("#mPlay").onclick = e => { e.stopPropagation(); hap(); togglePlay(); };
$("#mNext").onclick = e => { e.stopPropagation(); hap(); next(); };

/* ================================================================ Now Playing sheet (the dock, rebuilt) */
const dock = $("#dock");
dock.insertAdjacentHTML("afterbegin", `<div id="npBlur"></div>
  <div class="nph"><span class="grab"></span><button class="mtb" id="npDown" aria-label="Close">${I.down}</button>
    <div class="ctxw"><small>Now playing</small><div id="npCtxM"></div></div>
    <button class="mtb" id="npMore" aria-label="Song details">${I.more}</button></div>
  <div class="nphero"></div>
  <div class="npmeta"></div>`);
$(".nphero", dock).append($(".vinyl-wrap", dock));
const npmeta = $(".npmeta", dock);
npmeta.append($(".nmeta", dock));
npmeta.insertAdjacentHTML("beforeend", `<button class="npadd" id="npAdd" aria-label="Add to playlist">${I.plus}</button>`);
$("#npCtxM").replaceWith($("#npCtx"));
const prog = $(".prog", dock), ctrls = $(".ctrls", dock), rt = $(".rt", dock);
dock.append(prog, ctrls, rt);
rt.insertAdjacentHTML("afterbegin", `<button class="cb" id="bLyr" aria-label="Lyrics">${I.lyrics}</button>`);
[["bLyr", "Lyrics"], ["bQueue", "Up next"], ["bVideo", "Video"], ["bImm", "Visualizer"], ["bCF", "Cover Flow"]].forEach(([id, l]) => { const b = $("#" + id); if (b) { b.dataset.l = l; rt.append(b); } });
$("#bLyr").onclick = () => { hap(); $("#bImm").click(); setTimeout(() => { if (!$("#imm").classList.contains("lyrics")) toggleImmLyrics(); }, 60); };
$("#npDown").onclick = () => closeNP();
$("#npMore").onclick = () => { if (S.cur) { hap(); showNowPlaying(S.cur, true); } };
$("#npAdd").onclick = e => { if (!S.cur) return; hap("medium"); addToPlaylist(S.cur, $("#npSleeve")); setTimeout(syncAdd, 50); };
function syncAdd() { const b = $("#npAdd"), on = S.cur && inActive(S.cur.key); b.classList.toggle("done", !!on); b.innerHTML = on ? I.check : I.plus; }
["bPlay", "bNext", "bPrev", "bShuffle", "bRepeat"].forEach(id => $("#" + id).addEventListener("pointerdown", () => hap(id === "bPlay" ? "medium" : "light")));

function openNP() {
  if (!S.cur) return;
  dock.classList.remove("drag"); dock.style.removeProperty("--npy");
  if (body.classList.contains("has-sel")) deselect();   // a details sheet left open would sit on top of Now Playing
  body.classList.add("np-open"); hap("medium");
  if (window.VID) setTimeout(() => window.dispatchEvent(new Event("resize")), 650);   // video frame re-measures
}
function closeNP() {
  dock.classList.remove("drag"); dock.style.removeProperty("--npy");
  body.classList.remove("np-open"); hap();
}
window.addEventListener("keydown", e => { if (e.key === "Escape" && body.classList.contains("np-open")) closeNP(); });

/* ================================================================ gestures */
function drag(el, { onStart, onMove, onEnd, axisLock = true, ignore = "button,input,.bar,.vchip" }) {
  let s = null;
  el.addEventListener("pointerdown", e => {
    if (e.button || (ignore && e.target.closest(ignore))) return;
    s = { x: e.clientX, y: e.clientY, t: performance.now(), axis: null, id: e.pointerId, lx: e.clientX, ly: e.clientY, lt: performance.now(), vx: 0, vy: 0 };
  });
  el.addEventListener("pointermove", e => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x, dy = e.clientY - s.y, t = performance.now();
    const dt = Math.max(1, t - s.lt); s.vx = (e.clientX - s.lx) / dt; s.vy = (e.clientY - s.ly) / dt; s.lx = e.clientX; s.ly = e.clientY; s.lt = t;
    if (!s.axis) {
      if (Math.hypot(dx, dy) < 9) return;
      s.axis = axisLock ? (Math.abs(dx) > Math.abs(dy) ? "x" : "y") : "xy";
      if (onStart && onStart(s.axis, e) === false) { s = null; return; }
      try { el.setPointerCapture(e.pointerId); } catch (er) { /* ok */ }
    }
    onMove && onMove(dx, dy, s.axis, e);
  });
  const end = e => {
    if (!s || e.pointerId !== s.id) return;
    const st = s; s = null;
    if (!st.axis) return;                                   // a tap: let click handle it
    onEnd && onEnd(e.clientX - st.x, e.clientY - st.y, st.axis, st.vx, st.vy);
    el.addEventListener("click", ev => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
  };
  el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
}
const H = () => innerHeight;
const rubber = (x, lim) => lim * (1 - Math.exp(-Math.abs(x) / lim)) * Math.sign(x);

// mini: sideways = skip, upward = pull Now Playing up with your finger, tap = open
drag(mini, {
  onStart(axis) {
    mini.classList.add("drag");
    if (axis === "x") {
      const n = peekNext();
      $(".mpeek.r", mini).textContent = n ? "Next: " + n.title : "";
      $(".mpeek.l", mini).textContent = S.hist.length > 1 ? "Previous" : "Restart";
    } else { dock.classList.add("drag"); body.classList.add("np-open"); dock.style.setProperty("--npy", H() + "px"); }
  },
  onMove(dx, dy, axis) {
    if (axis === "x") {
      mini.style.setProperty("--mx", rubber(dx, 140) + "px");
      $(".mpeek.r", mini).style.opacity = clamp(-dx / 90, 0, 1); $(".mpeek.l", mini).style.opacity = clamp(dx / 90, 0, 1);
      $$(".mvin,.mmeta,.mb", mini).forEach(x => (x.style.opacity = 1 - clamp(Math.abs(dx) / 160, 0, .7)));
    } else dock.style.setProperty("--npy", Math.max(0, H() + Math.min(0, dy) * 1.15) + "px");
  },
  onEnd(dx, dy, axis, vx, vy) {
    mini.classList.remove("drag");
    $$(".mpeek", mini).forEach(x => (x.style.opacity = 0)); $$(".mvin,.mmeta,.mb", mini).forEach(x => (x.style.opacity = ""));
    if (axis === "x") {
      mini.style.removeProperty("--mx");
      if (dx < -70 || vx < -0.6) { hap(); next(); } else if (dx > 70 || vx > 0.6) { hap(); prev(); }
    } else {
      dock.classList.remove("drag");
      if (dy < -70 || vy < -0.45) openNP(); else { dock.style.setProperty("--npy", H() + "px"); setTimeout(() => { if (dock.style.getPropertyValue("--npy")) closeNP(); }, 10); }
    }
  },
  ignore: "button",
});
mini.addEventListener("click", e => { if (!e.target.closest("button")) openNP(); });

// Now Playing: pull down anywhere above the scrubber to dismiss (a short, quick flick is enough)
const dismiss = {
  onStart(axis) { if (axis !== "y") return false; dock.classList.add("drag"); },
  onMove(dx, dy) { dock.style.setProperty("--npy", (dy > 0 ? dy : rubber(dy, 40)) + "px"); },
  onEnd(dx, dy, axis, vx, vy) {
    dock.classList.remove("drag");
    if (dy > 110 || vy > 0.5) closeNP(); else dock.style.removeProperty("--npy");
  },
};
drag($(".nph", dock), dismiss);
drag(npmeta, dismiss);
// the record is a big swipe-to-skip surface; pulling it down closes the sheet too
const wrap = $(".vinyl-wrap", dock);
drag($(".nphero", dock), {
  onStart(axis) { if (axis === "y") return dismiss.onStart(axis); wrap.classList.add("swipe"); },
  onMove(dx, dy, axis) {
    if (axis === "y") return dismiss.onMove(dx, dy);
    wrap.style.transform = `translateX(${rubber(dx, 220)}px) rotate(${rubber(dx, 220) / 30}deg)`;
  },
  onEnd(dx, dy, axis, vx, vy) {
    if (axis === "y") return dismiss.onEnd(dx, dy, axis, vx, vy);
    wrap.classList.remove("swipe");
    const go = dx < -80 || vx < -0.6 ? 1 : dx > 80 || vx > 0.6 ? -1 : 0;
    if (!go) { wrap.style.transform = ""; return; }
    hap("medium");
    wrap.style.transition = "transform .28s cubic-bezier(.4,0,1,1), opacity .2s";
    wrap.style.transform = `translateX(${-go * innerWidth}px) rotate(${-go * 14}deg)`; wrap.style.opacity = 0;
    setTimeout(() => {
      wrap.style.transition = "none"; wrap.style.transform = `translateX(${go * innerWidth * 0.6}px)`;
      go > 0 ? next() : prev();
      requestAnimationFrame(() => requestAnimationFrame(() => { wrap.style.transition = ""; wrap.style.transform = ""; wrap.style.opacity = ""; }));
    }, 260);
  },
});

/* ================================================================ bottom sheets: detail, up next, settings */
function sheet(el, close, handleHost = el) {
  handleHost.insertAdjacentHTML("afterbegin", `<span class="grab"></span><div class="grabzone"></div>`);
  drag($(".grabzone", handleHost), {
    onStart(axis) { if (axis !== "y") return false; el.classList.add("dragging"); },
    onMove(dx, dy) { el.style.setProperty("--drag", Math.max(0, dy) + "px"); },
    onEnd(dx, dy, axis, vx, vy) { el.classList.remove("dragging"); el.style.removeProperty("--drag"); if (dy > 90 || vy > 0.5) { hap(); close(); } },
    ignore: null,
  });
}
const detInner = $("#detail .inner");
sheet(detInner, () => deselect());
$("#detail").addEventListener("click", e => { if (e.target.id === "detail") deselect(); });
sheet($("#upnext"), () => toggleUpNext(false));
document.addEventListener("pointerdown", e => {
  const up = $("#upnext");
  if (up.classList.contains("open") && !up.contains(e.target) && !e.target.closest("#bQueue")) toggleUpNext(false);
}, true);
$$(".modal .card").forEach(c => { if (c.closest("#help")) return; sheet(c, () => c.closest(".modal").classList.remove("open")); });
$("#bQueue").addEventListener("click", () => hap());
// Settings: the Motion dial lives here on a phone; browser cookies don't exist on iOS
const setCard = $("#settings .card");
setCard.insertBefore($(".dial"), setCard.querySelector("h2").nextSibling);
const ck = $("#cookieSel"); if (ck && ck.previousElementSibling) ck.previousElementSibling.classList.add("cookiehint");
if (ios) { const dd = $("#settings .card > p"); if (dd) dd.innerHTML = 'Everything runs on this iPhone. Playlists and downloads are kept in the app\'s own storage (<code id="dataDir"></code>).'; }

// Library page: your listening and the crate are one tap away
$("#plm .plm-brand").insertAdjacentHTML("beforeend", `<button class="rbtn" id="mMem">Your listening</button>`);
$("#mMem").onclick = () => { hap(); MEMUI.open(); };

/* ================================================================ hooks from app.js */
window.MOB = {
  track(t) {
    body.classList.add("has-cur");
    $(".msl img", mini).src = img(t.cover); $(".mdisc img", mini).src = img(t.cover);
    const m = $(".mmeta", mini); $(".t", m).textContent = t.title; $(".a", m).textContent = t.artist;
    if (S.motion > 0) m.animate([{ opacity: 0, transform: `translateY(${8 * M()}px)` }, { opacity: 1, transform: "none" }], { duration: 380, easing: SPR.easing });
    $("#npBlur").style.backgroundImage = `url("${img(t.coverXL || t.cover)}")`;
    syncAdd();
  },
  play() { $("#mPlay").innerHTML = S.playing ? IC.pause : IC.play; },
  openNP, closeNP, tab,
};
// mini progress line
(function loop() {
  if (S.cur && !body.classList.contains("np-open")) {
    const d = E.dur || 0; $(".mprog", mini).style.setProperty("--p", d ? clamp(E.pos() / d, 0, 1).toFixed(4) : 0);
  }
  requestAnimationFrame(loop);
})();
// returning to the app with the sheet open: nothing to re-measure, but palette/video may have moved on
document.addEventListener("visibilitychange", () => { if (!document.hidden) placePill(); });
})();
