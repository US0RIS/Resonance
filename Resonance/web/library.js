/* RESONANCE — Library: a full playlist manager, and importing playlists from Spotify.
   Works on the same S.lib the side drawer uses, so both stay in sync.                          */
"use strict";
(() => {
const LIB = window.LIB = {};
const st = { sel: new Set(), anchor: -1, filter: "", sort: "custom", plId: null, imp: null };
const pls = () => S.lib.playlists;
const cur = () => pls().find(p => p.id === st.plId) || activePl();
const totalDur = p => p.tracks.reduce((s, t) => s + (t.duration || 0), 0);
const fmtLong = s => { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} hr ${m} min` : `${m} min`; };
const ago = ts => { if (!ts) return ""; const d = (Date.now() - ts) / 1000; if (d < 3600) return "just now"; if (d < 86400) return `${Math.floor(d / 3600)} h ago`; if (d < 86400 * 30) return `${Math.floor(d / 86400)} d ago`; return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); };
const mosaic = (p, cls = "") => {
  const covers = [...new Set(p.tracks.map(t => t.cover).filter(Boolean))].slice(0, 4);
  if (!covers.length) return `<div class="mos ${cls} empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`;
  if (covers.length < 4) return `<div class="mos ${cls} one"><img src="${img(covers[0])}" alt=""></div>`;
  return `<div class="mos ${cls}">${covers.map(c => `<img src="${img(c)}" alt="">`).join("")}</div>`;
};

/* ================================================================ DOM */
document.body.insertAdjacentHTML("beforeend", `
<div class="ovl" id="plm" role="dialog" aria-label="Library">
  <div class="plm-card">
    <aside class="plm-side">
      <div class="plm-brand"><h2>Library</h2><button class="ib" id="plmClose" aria-label="Close (Esc)">${IC.x}</button></div>
      <div class="plm-sideacts">
        <button class="rbtn" id="plmNew">+ New playlist</button>
        <button class="rbtn accent" id="plmImport"><svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm4.6 14.4a.6.6 0 0 1-.9.2c-2.3-1.4-5.2-1.8-8.7-1a.6.6 0 1 1-.3-1.2c3.8-.9 7-.5 9.6 1.1.3.2.4.6.3.9Zm1.2-2.7a.8.8 0 0 1-1 .3c-2.7-1.6-6.7-2.1-9.9-1.1a.8.8 0 0 1-.4-1.5c3.6-1.1 8.1-.6 11.2 1.3.3.2.4.7.1 1Zm.1-2.8C14.7 9 9.4 8.8 6.3 9.7a.9.9 0 1 1-.5-1.8c3.5-1.1 9.4-.9 13.1 1.3a.9.9 0 0 1-1 1.7Z"/></svg>Import from Spotify</button>
      </div>
      <div class="plm-list" id="plmList"></div>
      <div class="plm-sidefoot"><button class="rbtn" id="plmImpFile">Import file…</button><button class="rbtn" id="plmExport">Export all</button></div>
    </aside>
    <section class="plm-main" id="plmMain"></section>
  </div>
  <div class="plm-selbar" id="plmSel"></div>
</div>
<div class="ovl modal" id="spi" role="dialog" aria-label="Import from Spotify"><div class="card spi-card" id="spiCard"></div></div>`);

/* ================================================================ open / close */
LIB.open = (plId) => {
  st.plId = plId || S.lib.active || pls()[0].id; st.sel.clear(); st.filter = ""; st.sort = "custom";
  if (body.classList.contains("lib-open")) toggleLib(false);
  $("#plm").classList.add("open"); body.classList.add("plm-open");
  renderSide(); renderMain(true);
};
LIB.close = () => { $("#plm").classList.remove("open"); body.classList.remove("plm-open"); st.sel.clear(); renderSel(); renderLib(); refreshAddButtons(); bumpCount(); };
LIB.isOpen = () => $("#plm").classList.contains("open");
$("#plmClose").onclick = LIB.close;
$("#plm").addEventListener("pointerdown", e => { if (e.target.id === "plm") LIB.close(); });

/* ================================================================ sidebar */
function renderSide() {
  $("#plmList").innerHTML = pls().map((p, i) => `
    <button class="plm-pl${p.id === st.plId ? " on" : ""}" data-id="${p.id}" style="--i:${i}" draggable="true">
      ${mosaic(p, "sm")}<span class="nm">${esc(p.name)}</span><span class="mt">${p.tracks.length} songs · ${fmtLong(totalDur(p))}</span>
    </button>`).join("");
  $$("#plmList .plm-pl").forEach(b => {
    b.onclick = () => { if (st.plId === b.dataset.id) return; st.plId = b.dataset.id; st.sel.clear(); st.filter = ""; st.sort = "custom"; renderSide(); renderMain(true); };
    // drop songs onto a playlist to add them; drag playlists to reorder
    b.addEventListener("dragover", e => { e.preventDefault(); b.classList.add("drop"); });
    b.addEventListener("dragleave", () => b.classList.remove("drop"));
    b.addEventListener("drop", e => {
      e.preventDefault(); b.classList.remove("drop");
      const d = e.dataTransfer.getData("text/x-resonance");
      if (d.startsWith("songs:")) addSongsTo(b.dataset.id, JSON.parse(d.slice(6)), e.shiftKey, b);
      else if (d.startsWith("pl:")) {
        const from = pls().findIndex(p => p.id === d.slice(3)), to = pls().findIndex(p => p.id === b.dataset.id);
        if (from >= 0 && to >= 0 && from !== to) { const [m] = pls().splice(from, 1); pls().splice(to, 0, m); save(); renderSide(); }
      }
    });
    b.addEventListener("dragstart", e => e.dataTransfer.setData("text/x-resonance", "pl:" + b.dataset.id));
  });
}
$("#plmNew").onclick = () => {
  const p = { id: "pl-" + uid(), name: `Playlist ${pls().length + 1}`, created: Date.now(), tracks: [] };
  pls().push(p); st.plId = p.id; save(); renderSide(); renderMain(true);
  setTimeout(() => { const n = $("#plmName"); n && (n.focus(), n.select()); }, 380);
};
$("#plmExport").onclick = () => {
  const blob = new Blob([JSON.stringify(S.lib, null, 1)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `resonance-library-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
$("#plmImpFile").onclick = () => {
  const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".json,.csv,.txt,application/json,text/csv,text/plain";
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    const text = await f.text();
    if (/\.json$/i.test(f.name)) {
      try {
        const j = JSON.parse(text), list = Array.isArray(j) ? j : (j.playlists || []); let n = 0;
        list.forEach(p => { if (Array.isArray(p.tracks)) { pls().push({ id: "pl-" + uid(), name: p.name || "Imported", created: Date.now(), tracks: p.tracks.filter(t => t && t.key && t.title) }); n++; } });
        save(); renderSide(); toast(`Imported ${n} playlist${n === 1 ? "" : "s"}`); return;
      } catch (e) { toast("That file isn't a Resonance library"); return; }
    }
    openImport(text, f.name.replace(/\.(csv|txt)$/i, ""));
  };
  inp.click();
};

/* ================================================================ main pane */
/* Sorting and filtering are separate on purpose: the filter only hides rows on screen; anything that
   changes the playlist itself (Keep this order) works on sortedAll(), which always has every track. */
function sortedAll(p = cur()) {
  const rows = p.tracks.map((t, i) => ({ t, i }));
  const by = { title: r => r.t.title.toLowerCase(), artist: r => r.t.artist.toLowerCase() + " " + r.t.title.toLowerCase(), album: r => (r.t.album || "").toLowerCase(), added: r => -(r.t.added || 0), duration: r => r.t.duration || 0 }[st.sort];
  if (by) rows.sort((a, b) => { const x = by(a), y = by(b); return x < y ? -1 : x > y ? 1 : 0; });   // stable: ties keep their order
  return rows;
}
function view() {                         // what's on screen: sorted, then filtered
  const q = st.filter.trim().toLowerCase();
  const rows = sortedAll();
  return q ? rows.filter(({ t }) => (t.title + " " + t.artist + " " + (t.album || "")).toLowerCase().includes(q)) : rows;
}
/* A reorder must be a permutation: same tracks, same count. Anything else is refused, not saved. */
const sameTracks = (a, b) => {
  if (a.length !== b.length) return false;
  const n = new Map(); a.forEach(t => n.set(t.key, (n.get(t.key) || 0) + 1));
  return b.every(t => { const c = n.get(t.key); if (!c) return false; n.set(t.key, c - 1); return true; });
};
function keepOrder() {
  const p = cur(), next = sortedAll(p).map(r => r.t);
  if (!sameTracks(p.tracks, next)) { toast("Couldn't save that order (the playlist didn't match). Nothing was changed."); return false; }
  p.tracks = next; st.sort = "custom"; st.sel.clear(); save(); renderMain();
  toast(st.filter ? "Saved this order for the whole playlist (the filter only hides songs)" : "Saved this order");
  return true;
}
LIB._keepOrder = keepOrder; LIB._sameTracks = sameTracks;   // tests
function renderMain(intro = false) {
  const p = cur(), rows = view(), dups = countDups(p);
  $("#plmMain").innerHTML = `
    <header class="plm-head${intro ? " intro" : ""}">
      <div class="plm-art tiltable" id="plmArt">${mosaic(p, "lg")}<i class="glare"></i></div>
      <div class="plm-meta">
        <div class="kind">Playlist</div>
        <input class="plm-name" id="plmName" value="${esc(p.name)}" spellcheck="false" aria-label="Playlist name">
        <div class="facts"><span class="roller" id="plmCount">${p.tracks.length}</span> songs · ${fmtLong(totalDur(p))}${p.created ? ` · made ${ago(p.created)}` : ""}${p.source ? ` · from ${esc(p.source)}` : ""}</div>
        <div class="plm-acts">
          <button class="pbtn" id="plmPlay" ${p.tracks.length ? "" : "disabled"}>${IC.play}Play</button>
          <button class="rbtn" id="plmShuf" ${p.tracks.length ? "" : "disabled"}>Shuffle</button>
          <span class="plm-more">
          <button class="rbtn" id="plmCrate" ${p.tracks.length ? "" : "disabled"} title="Flip through it like a crate of records">Dig</button>
          <button class="rbtn" id="plmRec" ${p.tracks.length ? "" : "disabled"}>Recommendations</button>
          <button class="rbtn" id="plmDup">Duplicate</button>
          ${dups ? `<button class="rbtn" id="plmDedupe">Remove ${dups} duplicate${dups === 1 ? "" : "s"}</button>` : ""}
          <button class="rbtn danger" id="plmDel">Delete</button>
          </span>
        </div>
      </div>
    </header>
    <div class="plm-tools">
      <div class="plm-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><input id="plmFilter" placeholder="Find in playlist" value="${esc(st.filter)}" spellcheck="false"></div>
      <div class="plm-sort" id="plmSort">${[["custom", "Your order"], ["added", "Recently added"], ["title", "Title"], ["artist", "Artist"], ["album", "Album"], ["duration", "Length"]].map(([k, l]) => `<button data-s="${k}" class="${st.sort === k ? "on" : ""}">${l}</button>`).join("")}</div>
      ${st.sort !== "custom" ? `<button class="rbtn" id="plmKeep" title="Make this the playlist's order">Keep this order</button>` : ""}
    </div>
    <div class="plm-thead"><span>#</span><span></span><span>Title</span><span>Album</span><span>Added</span><span class="r">Length</span><span></span></div>
    <div class="plm-rows" id="plmRows">
      ${rows.length ? rows.map(({ t, i }, k) => `
      <div class="plm-row${st.sel.has(i) ? " sel" : ""}${S.cur && S.cur.key === t.key ? " playing" : ""}" data-i="${i}" style="--i:${Math.min(k, 30)}" draggable="true">
        <span class="n">${S.cur && S.cur.key === t.key ? `<span class="eqi"><i></i><i></i><i></i></span>` : k + 1}</span>
        <span class="c">${t.cover ? `<img src="${img(t.cover)}" alt="" loading="lazy">` : ""}</span>
        <span class="tt"><b>${esc(t.title)}</b><small>${t.explicit ? `<em>E</em>` : ""}${esc(t.artist)}</small></span>
        <span class="al">${esc(t.album || "")}</span>
        <span class="ad">${ago(t.added)}</span>
        <span class="du r">${fmt(t.duration)}</span>
        <span class="ac"><button class="ib sm" data-a="play" title="Play">${IC.play}</button><button class="ib sm" data-a="rm" title="Remove">${IC.x}</button></span>
      </div>`).join("") : `<div class="plm-empty">${st.filter ? "Nothing in this playlist matches." : (document.documentElement.classList.contains("mobile") ? `This playlist is empty. Tap + next to any song, or <button class="lnk" id="plmEmptyImp">import a Spotify playlist</button>.` : `This playlist is empty. Add songs from search with <b>A</b>, drag them here, or <button class="lnk" id="plmEmptyImp">import a Spotify playlist</button>.`)}</div>`}
    </div>`;
  bindMain();
}
function bindMain() {
  const p = cur();
  makeTilt($("#plmArt"), { max: 10, lift: 1.03, shadow: true });
  $("#plmName").onchange = $("#plmName").onblur = e => { const v = e.target.value.trim(); if (v && v !== p.name) { p.name = v; save(); renderSide(); } };
  $("#plmName").onkeydown = e => { if (e.key === "Enter") e.target.blur(); };
  $("#plmPlay") && ($("#plmPlay").onclick = () => playList(p.tracks, 0, { kind: "playlist", label: p.name }));
  $("#plmCrate") && ($("#plmCrate").onclick = () => window.CRATE && CRATE.open(p.tracks, p.name, i => playList(p.tracks, i, { kind: "playlist", label: p.name })));
  $("#plmShuf") && ($("#plmShuf").onclick = () => { S.shuffle = true; $("#bShuffle").classList.add("on"); playList(p.tracks, (Math.random() * p.tracks.length) | 0, { kind: "playlist", label: p.name }); });
  $("#plmRec") && ($("#plmRec").onclick = () => { S.lib.active = p.id; save(); LIB.close(); runRecommend(); });
  $("#plmDup").onclick = () => {
    const c = { id: "pl-" + uid(), name: p.name + " copy", created: Date.now(), tracks: p.tracks.map(t => ({ ...t })) };
    pls().splice(pls().indexOf(p) + 1, 0, c); st.plId = c.id; save(); renderSide(); renderMain(true); toast(`Made “${c.name}”`);
  };
  $("#plmDedupe") && ($("#plmDedupe").onclick = () => {
    const seen = new Set(), before = p.tracks.length;
    p.tracks = p.tracks.filter(t => { const k = dupKey(t); if (seen.has(k)) return false; seen.add(k); return true; });
    save(); renderSide(); renderMain(); toast(`Removed ${before - p.tracks.length} duplicate${before - p.tracks.length === 1 ? "" : "s"}`);
  });
  $("#plmDel").onclick = () => {
    if (pls().length === 1) { if (!p.tracks.length) return; const old = p.tracks; p.tracks = []; save(); renderSide(); renderMain(); undoToast("Cleared the playlist", () => { p.tracks = old; save(); renderSide(); renderMain(); }); return; }
    const ix = pls().indexOf(p); pls().splice(ix, 1);
    if (S.lib.active === p.id) S.lib.active = pls()[0].id;
    st.plId = pls()[Math.max(0, ix - 1)].id; save(); renderSide(); renderMain(true);
    undoToast(`Deleted “${p.name}”`, () => { pls().splice(ix, 0, p); st.plId = p.id; save(); renderSide(); renderMain(true); });
  };
  const fi = $("#plmFilter"); fi.oninput = () => { st.filter = fi.value; st.sel.clear(); renderRows(); };
  $$("#plmSort button").forEach(b => b.onclick = () => { st.sort = b.dataset.s; renderMain(); });
  $("#plmKeep") && ($("#plmKeep").onclick = keepOrder);
  $("#plmEmptyImp") && ($("#plmEmptyImp").onclick = () => openImport("", "", p.id));
  bindRows();
}
function renderRows() {   // filter typing: rerender just the rows (keeps focus in the box)
  const keep = $("#plmFilter").selectionStart;
  renderMain(); const fi = $("#plmFilter"); fi.focus(); fi.setSelectionRange(keep, keep);
}
function bindRows() {
  const p = cur();
  $$("#plmRows .plm-row").forEach(r => {
    const i = +r.dataset.i;
    r.addEventListener("click", e => {
      const b = e.target.closest("button[data-a]");
      if (b) { if (b.dataset.a === "play") playFromHere(i); else removeIdx([i]); return; }
      const order = view().map(x => x.i);
      if (e.shiftKey && st.anchor >= 0) { const a = order.indexOf(st.anchor), z = order.indexOf(i); order.slice(Math.min(a, z), Math.max(a, z) + 1).forEach(x => st.sel.add(x)); }
      else if (e.metaKey || e.ctrlKey) { st.sel.has(i) ? st.sel.delete(i) : st.sel.add(i); st.anchor = i; }
      else if (document.documentElement.classList.contains("mobile") && !st.sel.size) { playFromHere(i); return; }
      else { st.sel.clear(); st.sel.add(i); st.anchor = i; }
      paintSel();
    });
    r.addEventListener("dblclick", () => playFromHere(i));
    r.addEventListener("dragstart", e => {
      if (!st.sel.has(i)) { st.sel.clear(); st.sel.add(i); paintSel(); }
      const idx = [...st.sel].sort((a, b) => a - b);
      e.dataTransfer.setData("text/x-resonance", "songs:" + JSON.stringify(idx.map(k => p.tracks[k].key)));
      e.dataTransfer.effectAllowed = "copyMove"; st.dragIdx = idx; r.classList.add("dragging");
      const ghost = document.createElement("div"); ghost.className = "plm-ghost"; ghost.textContent = idx.length > 1 ? `${idx.length} songs` : p.tracks[i].title;
      document.body.append(ghost); e.dataTransfer.setDragImage(ghost, 14, 14); setTimeout(() => ghost.remove(), 0);
    });
    r.addEventListener("dragend", () => { r.classList.remove("dragging"); $$(".plm-row.over-a,.plm-row.over-b").forEach(x => x.classList.remove("over-a", "over-b")); });
    r.addEventListener("dragover", e => {
      if (st.sort !== "custom" || st.filter || !st.dragIdx) return;
      e.preventDefault(); const rc = r.getBoundingClientRect(), below = e.clientY > rc.top + rc.height / 2;
      r.classList.toggle("over-b", below); r.classList.toggle("over-a", !below);
    });
    r.addEventListener("dragleave", () => r.classList.remove("over-a", "over-b"));
    r.addEventListener("drop", e => {
      if (st.sort !== "custom" || st.filter || !st.dragIdx) return;
      e.preventDefault(); const below = r.classList.contains("over-b"); r.classList.remove("over-a", "over-b");
      reorder(st.dragIdx, i + (below ? 1 : 0));
    });
  });
}
function paintSel() {
  $$("#plmRows .plm-row").forEach(r => r.classList.toggle("sel", st.sel.has(+r.dataset.i)));
  renderSel();
}
function playFromHere(i) {
  const p = cur(), order = view().map(x => x.i), list = order.map(k => p.tracks[k]);
  playList(list, order.indexOf(i), { kind: "playlist", label: p.name });
  setTimeout(() => { if (LIB.isOpen()) renderMain(); }, 300);
}
function reorder(idx, to) {
  const p = cur(), moving = idx.map(k => p.tracks[k]), keepSel = new Set(moving.map(t => t.key));
  const before = p.tracks.slice(0, to).filter(t => !keepSel.has(t.key)), after = p.tracks.slice(to).filter(t => !keepSel.has(t.key));
  const next = [...before, ...moving, ...after];
  if (!sameTracks(p.tracks, next)) { st.dragIdx = null; renderMain(); return; }
  p.tracks = next;
  st.sel = new Set(p.tracks.map((t, k) => keepSel.has(t.key) ? k : -1).filter(k => k >= 0)); st.dragIdx = null;
  save(); renderMain();
  $$("#plmRows .plm-row.sel").forEach(r => r.animate([{ transform: "scale(1.02)", background: "var(--hover)" }, { transform: "none" }], { duration: 500, easing: SPR.easing }));
}
function removeIdx(idx) {
  const p = cur(), set = new Set(idx), removed = p.tracks.map((t, k) => [k, t]).filter(([k]) => set.has(k));
  const rows = idx.map(k => $(`#plmRows .plm-row[data-i="${k}"]`)).filter(Boolean);
  const finish = () => {
    p.tracks = p.tracks.filter((_, k) => !set.has(k)); st.sel.clear(); save(); renderSide(); renderMain(); renderSel();
    undoToast(removed.length > 1 ? `Removed ${removed.length} songs` : `Removed “${removed[0][1].title}”`, () => {
      removed.forEach(([k, t]) => p.tracks.splice(k, 0, t)); save(); renderSide(); renderMain();
    });
  };
  if (!rows.length || S.motion === 0) return finish();
  rows.forEach((r, n) => r.animate([{ opacity: 1, height: r.offsetHeight + "px", transform: "none" }, { opacity: 0, height: "0px", transform: "translateX(40px)", paddingTop: 0, paddingBottom: 0 }], { duration: 320, delay: n * 18, easing: "cubic-bezier(.5,0,.2,1)", fill: "forwards" }));
  setTimeout(finish, 320 + rows.length * 18);
}
function addSongsTo(plId, keys, move, el) {
  const from = cur(), to = pls().find(p => p.id === plId); if (!to || to === from && !move) return;
  const have = new Set(to.tracks.map(t => t.key)), songs = keys.map(k => from.tracks.find(t => t.key === k)).filter(Boolean);
  const add = songs.filter(t => !have.has(t.key)).map(t => ({ ...t, added: Date.now() }));
  to.tracks.push(...add);
  if (move && to !== from) { const ks = new Set(keys); from.tracks = from.tracks.filter(t => !ks.has(t.key)); st.sel.clear(); }
  save(); renderSide(); renderMain(); renderSel();
  if (el) { const r = el.getBoundingClientRect(); FX.burst(r.left + 24, r.top + r.height / 2, { n: 14 }); }
  toast(add.length ? `${move ? "Moved" : "Added"} ${add.length} song${add.length === 1 ? "" : "s"} to “${to.name}”${songs.length > add.length ? ` (${songs.length - add.length} already there)` : ""}` : `Already in “${to.name}”`);
}
const dupKey = t => re2(t.artist) + "|" + re2(t.title.replace(/\s*[\(\[][^)\]]*(remaster|version|edit|mono|stereo)[^)\]]*[\)\]]/ig, ""));
const re2 = x => (x || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const countDups = p => { const seen = new Set(); let n = 0; p.tracks.forEach(t => { const k = dupKey(t); if (seen.has(k)) n++; else seen.add(k); }); return n; };

/* ================================================================ selection bar */
function renderSel() {
  const bar = $("#plmSel"), n = st.sel.size;
  bar.classList.toggle("on", n > 0 && LIB.isOpen());
  if (!n) return;
  const others = pls().filter(p => p.id !== st.plId);
  bar.innerHTML = `<b><span class="roller">${n}</span> selected</b>
    <button class="rbtn" data-a="play">${IC.play}Play</button>
    <div class="plm-to"><button class="rbtn" data-a="to">Add to…</button><div class="plm-menu">${others.map(p => `<button data-to="${p.id}">${esc(p.name)}</button>`).join("")}<button data-to="new">+ New playlist</button></div></div>
    <div class="plm-to"><button class="rbtn" data-a="mv">Move to…</button><div class="plm-menu">${others.map(p => `<button data-mv="${p.id}">${esc(p.name)}</button>`).join("")}<button data-mv="new">+ New playlist</button></div></div>
    <button class="rbtn danger" data-a="rm">Remove</button><button class="ib" data-a="clear" aria-label="Clear selection">${IC.x}</button>`;
  const p = cur(), keys = [...st.sel].sort((a, b) => a - b).map(k => p.tracks[k].key);
  bar.querySelector('[data-a="play"]').onclick = () => { const list = [...st.sel].sort((a, b) => a - b).map(k => p.tracks[k]); playList(list, 0, { kind: "playlist", label: p.name }); };
  bar.querySelector('[data-a="rm"]').onclick = () => removeIdx([...st.sel]);
  bar.querySelector('[data-a="clear"]').onclick = () => { st.sel.clear(); paintSel(); };
  const target = (id, move) => {
    if (id === "new") { const np = { id: "pl-" + uid(), name: `Playlist ${pls().length + 1}`, created: Date.now(), tracks: [] }; pls().push(np); id = np.id; }
    addSongsTo(id, keys, move);
  };
  bar.querySelectorAll("[data-to]").forEach(b => b.onclick = () => target(b.dataset.to, false));
  bar.querySelectorAll("[data-mv]").forEach(b => b.onclick = () => target(b.dataset.mv, true));
}
function undoToast(msg, undo) {
  toast(msg);
  const t = $$("#toasts .toast").pop(); if (!t) return;
  const b = document.createElement("button"); b.className = "tundo"; b.textContent = "Undo";
  b.onclick = () => { undo(); t.remove(); }; t.append(b);
}

/* keyboard inside the manager */
addEventListener("keydown", e => {
  if (!LIB.isOpen() || $("#spi").classList.contains("open")) return;
  const typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName);
  if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); if (typing) document.activeElement.blur(); else if (st.sel.size) { st.sel.clear(); paintSel(); } else LIB.close(); return; }
  if (typing) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") { e.preventDefault(); e.stopImmediatePropagation(); view().forEach(r => st.sel.add(r.i)); paintSel(); }
  else if ((e.key === "Delete" || e.key === "Backspace") && st.sel.size) { e.preventDefault(); e.stopImmediatePropagation(); removeIdx([...st.sel]); }
  else if (e.key === "Enter" && st.sel.size) { e.preventDefault(); e.stopImmediatePropagation(); playFromHere(Math.min(...st.sel)); }
  else if (!e.metaKey && !e.ctrlKey && e.key !== " ") e.stopImmediatePropagation();     // single-key shortcuts stay out of the manager (Space still plays/pauses)
}, true);

/* ================================================================ Spotify import: parsing */
const DUR = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/;
const isDate = x => /\b(ago|yesterday|today|just now)\b/i.test(x) || /^(\d{1,2} )?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2},? \d{4}$/i.test(x) || /^\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{4}$/i.test(x) || /^\d{4}-\d{2}-\d{2}$/.test(x) || /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(x);
const JUNK = /^(e|explicit|video|lyrics|•|·|-|–|preview|play|more options|add to liked songs|save to your library|\d+ (song|songs)|#|title|album|date added|plays?|duration|artist|artists)$/i;
const toSec = m => (m[3] != null ? (+m[1] * 3600 + +m[2] * 60 + +m[3]) : (+m[1] * 60 + +m[2]));
function parseCSV(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(f); f = ""; } else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; } else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}
LIB.parse = function parse(text) {
  text = (text || "").replace(/ /g, " ");
  const out = { items: [], links: [], name: "", kind: "" };
  // 1) Spotify links / URIs (desktop app: select all songs, ⌘C)
  const linkRe = /(?:open\.spotify\.com\/(?:intl-[a-z]{2}\/)?(track|playlist|album)\/|spotify:(track|playlist|album):)([A-Za-z0-9]{22})/g;
  let m; const seen = new Set();
  while ((m = linkRe.exec(text))) { const kind = m[1] || m[2], id = m[3]; if (!seen.has(kind + id)) { seen.add(kind + id); out.links.push([kind, id]); } }
  if (out.links.length) { out.kind = out.links.every(l => l[0] === "track") ? "links" : "list-link"; return out; }
  // 2) CSV exports (Exportify, TuneMyMusic, Soundiiz…)
  const first = text.split(/\r?\n/, 1)[0] || "";
  if (/,/.test(first) && /(track name|track|title|song)/i.test(first) && /(artist)/i.test(first)) {
    const rows = parseCSV(text), head = rows[0].map(h => h.trim().toLowerCase());
    const col = (...names) => {           // exact header names first, then prefixes (never an ID/URI column)
      for (const n of names) { const k = head.indexOf(n); if (k >= 0) return k; }
      for (const n of names) { const k = head.findIndex(h => h.startsWith(n) && !/(uri|id|url|isrc)$/.test(h)); if (k >= 0) return k; }
      return -1;
    };
    const ti = col("track name", "track", "title", "song", "name"), ai = col("artist name", "artist"), al = col("album name", "album"), du = col("duration (ms)", "duration", "track duration (ms)");
    rows.slice(1).forEach(r => {
      if (!r[ti]) return;
      let d = du >= 0 ? +r[du] : 0; if (d > 10000) d /= 1000;
      out.items.push({ title: r[ti].trim(), artists: (r[ai] || "").split(/\s*[,;]\s*/).filter(Boolean), album: al >= 0 ? (r[al] || "").trim() : "", duration: d || 0 });
    });
    out.kind = "csv"; return out;
  }
  // 3) text copied from a Spotify page (Ctrl+A, Ctrl+C): every song ends with its length
  let lines = text.split(/\r?\n/).flatMap(l => l.split("\t")).map(l => l.trim()).filter(Boolean);
  const stop = lines.findIndex(l => /^(recommended|recommended songs|based on what's in this playlist|you might also like|more by |find more)/i.test(l));
  if (stop > 0) lines = lines.slice(0, stop);
  const hdr = lines.findIndex(l => /^(public |private |collaborative )?playlist$|^(album|single|ep|compilation)$/i.test(l));
  if (hdr >= 0 && lines[hdr + 1] && !DUR.test(lines[hdr + 1])) out.name = lines[hdr + 1];
  let seg = [];
  for (const l of lines) {
    const dm = l.match(DUR);
    if (!dm) { seg.push(l); continue; }
    const s = seg; seg = [];
    // the row starts at its number (the last bare number that leaves 1–6 cells before the length)
    let st0 = -1;
    for (let k = s.length - 2; k >= Math.max(0, s.length - 9); k--) if (/^\d{1,4}$/.test(s[k]) && s.length - 1 - k >= 1 && s.length - 1 - k <= 7) { st0 = k; break; }
    let cells = (st0 >= 0 ? s.slice(st0 + 1) : s.slice(-5)).filter(c => !JUNK.test(c));
    cells = cells.filter(c => !isDate(c) && !/^[\d,.\s]{4,}$/.test(c));    // date added / play counts
    if (!cells.length) continue;
    const [title, artists = "", album = ""] = cells;
    if (title.length > 200) continue;
    out.items.push({ title, artists: artists.split(/\s*,\s*/).filter(Boolean), album, duration: toSec(dm) });
  }
  if (out.items.length) { out.kind = "text"; return out; }
  // 4) plain lists: "Artist - Title" per line
  text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(l => {
    const mm = l.replace(/^\d+[.)]\s*/, "").match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (mm) out.items.push({ title: mm[2].trim(), artists: [mm[1].trim()], album: "", duration: 0 });
  });
  out.kind = out.items.length ? "lines" : "";
  return out;
};

/* ================================================================ Spotify import: UI */
function openImport(text = "", name = "", intoId = null) {
  st.imp = { step: "paste", text, name, intoId, parsed: null, job: null, results: [], picks: {} };
  $("#spi").classList.add("open"); renderImport();
  if (text) setTimeout(() => { $("#spiText").value = text; onPaste(); }, 30);
}
LIB.openImport = openImport;
$("#plmImport").onclick = () => openImport();
$("#spi").addEventListener("pointerdown", e => { if (e.target.id === "spi") closeImport(); });
function closeImport() { if (st.imp && st.imp.poll) clearTimeout(st.imp.poll); st.imp = null; $("#spi").classList.remove("open"); }
addEventListener("keydown", e => { if (e.key === "Escape" && $("#spi").classList.contains("open")) { e.preventDefault(); e.stopImmediatePropagation(); closeImport(); } }, true);

function renderImport() {
  const I = st.imp, card = $("#spiCard");
  if (I.step === "paste") {
    card.innerHTML = `
      <div class="spi-h"><h3>Import from Spotify</h3><button class="ib" id="spiX">${IC.x}</button></div>
      <div class="spi-ways">
        <div class="way" style="--i:0"><b>Desktop app</b><span>Open the playlist, click a song, press <kbd>⌘A</kbd> then <kbd>⌘C</kbd>. That copies every song, however long the playlist.</span></div>
        <div class="way" style="--i:1"><b>Web player</b><span>Open the playlist at open.spotify.com, press <kbd>Ctrl A</kbd> <kbd>Ctrl C</kbd>. Spotify only shows ~50 rows at a time, so scroll and paste again for longer playlists.</span></div>
        <div class="way" style="--i:2"><b>Playlist link</b><span>Share → Copy link to playlist, then paste it here.</span></div>
      </div>
      <textarea id="spiText" placeholder="Paste here" spellcheck="false"></textarea>
      <div class="spi-found" id="spiFound"></div>
      <div class="spi-f"><button class="rbtn" id="spiFile">Or a CSV file…</button><div class="grow"></div><button class="pbtn" id="spiGo" disabled>Find these songs</button></div>`;
    $("#spiX").onclick = closeImport;
    const ta = $("#spiText"); ta.oninput = onPaste; ta.addEventListener("paste", () => setTimeout(onPaste, 0));
    setTimeout(() => ta.focus(), 60);
    $("#spiFile").onclick = () => { const inp = document.createElement("input"); inp.type = "file"; inp.accept = ".csv,.txt"; inp.onchange = async () => { const f = inp.files[0]; if (f) { ta.value = await f.text(); I.name = I.name || f.name.replace(/\.(csv|txt)$/i, ""); onPaste(); } }; inp.click(); };
    $("#spiGo").onclick = startMatching;
    return;
  }
  if (I.step === "match" || I.step === "review") renderReview();
}
function onPaste() {
  const I = st.imp, ta = $("#spiText"); if (!I || !ta) return;
  const add = ta.value; I.parsed = LIB.parse(add);
  const P = I.parsed, f = $("#spiFound");
  if (P.name && !I.name) I.name = P.name;
  const n = P.items.length, l = P.links.length;
  let msg = "";
  if (P.kind === "links") msg = `<b>${l}</b> Spotify song link${l === 1 ? "" : "s"}`;
  else if (P.kind === "list-link") msg = `A Spotify ${P.links[0][0]} link`;
  else if (n) msg = `<b class="roller">${n}</b> song${n === 1 ? "" : "s"}${P.name ? ` from “${esc(P.name)}”` : ""}<span class="peek">${P.items.slice(0, 3).map(i => `${esc(i.title)} · ${esc(i.artists.join(", "))}`).join("  /  ")}${n > 3 ? "  …" : ""}</span>`;
  else if (add.trim()) msg = `<span class="bad">Couldn't find songs in that. Try one of the ways above.</span>`;
  f.innerHTML = msg; f.classList.toggle("on", !!msg);
  $("#spiGo").disabled = !(n || l);
}
async function startMatching() {
  const I = st.imp, P = I.parsed;
  I.step = "match"; I.results = []; I.seen = 0; I.state = "starting"; I.total = P.items.length; I.done = 0;
  renderImport();
  const r = await post("import/start", { items: P.items, links: P.links, name: I.name }).catch(() => null);
  if (!r || !r.id) { toast("Couldn't start the import"); I.step = "paste"; renderImport(); return; }
  I.job = r.id; pollImport();
}
async function pollImport() {
  const I = st.imp; if (!I || !I.job) return;
  const s = await api(`import/status?id=${I.job}&since=${I.seen}`).catch(() => null);
  if (!st.imp || st.imp !== I) return;
  if (s) {
    I.state = s.state; I.total = s.total || I.total; I.done = s.done || 0; if (s.name && !I.name) I.name = s.name; I.msg = s.msg;
    (s.results || []).forEach(([ix, res]) => { I.results[ix] = res; });
    I.seen = s.seen ?? I.seen;
    if (s.state === "done") I.step = "review";
  }
  renderReview();
  if (I.state !== "done" && I.state !== "error") I.poll = setTimeout(pollImport, 450);
}
function renderReview() {
  const I = st.imp, card = $("#spiCard"); if (!I) return;
  const res = I.results, total = I.total || res.length, done = I.done;
  const pick = ix => I.picks[ix] !== undefined ? I.picks[ix] : (res[ix] && res[ix].track);
  const matched = res.filter((r, ix) => r && pick(ix)).length, missing = res.filter((r, ix) => r && !pick(ix)).length;
  if (!card.querySelector(".spi-review")) {
    card.innerHTML = `
      <div class="spi-h"><h3>Import from Spotify</h3><button class="ib" id="spiX">${IC.x}</button></div>
      <div class="spi-review">
        <div class="spi-prog"><div class="bar"><i id="spiBar"></i></div><span id="spiStat"></span></div>
        <div class="spi-list" id="spiList"></div>
        <div class="spi-f"><label class="spi-name">Name <input id="spiName" spellcheck="false"></label>
          <select id="spiInto"><option value="">New playlist</option>${pls().map(p => `<option value="${p.id}">Add to “${esc(p.name)}”</option>`).join("")}</select>
          <div class="grow"></div><button class="pbtn" id="spiSave" disabled>Create playlist</button></div>
      </div>`;
    $("#spiX").onclick = closeImport;
    $("#spiName").value = I.name || "Imported from Spotify";
    $("#spiName").oninput = e => { I.name = e.target.value; };
    if (I.intoId) $("#spiInto").value = I.intoId;
    $("#spiInto").onchange = e => { I.intoId = e.target.value || null; renderReview(); };
    $("#spiSave").onclick = saveImport;
  }
  if (I.state === "error") { $("#spiStat").innerHTML = `<span class="bad">${esc(I.msg || "The import failed.")}</span>`; return; }
  $("#spiBar").style.width = (total ? done / total * 100 : 3) + "%";
  $("#spiStat").innerHTML = I.state === "reading Spotify" ? "Reading the songs from Spotify…" : I.state === "done" ? `<b>${matched}</b> found${missing ? ` · <span class="bad">${missing} not found</span> (search for them below)` : ""}` : `Finding songs… <b>${done}</b> / ${total || "…"}`;
  const list = $("#spiList");
  // append / update rows in place so the list fills in with animation
  res.forEach((r, ix) => {
    if (!r) return;
    let row = list.querySelector(`[data-ix="${ix}"]`);
    const t = pick(ix), conf = r.conf || 0, sig = (t ? t.key : "none") + "|" + (I.open === ix);
    if (row && row.dataset.sig === sig) return;
    const html = `
      <div class="src"><b>${esc(r.item.title)}</b><small>${esc((r.item.artists || []).join(", "))}</small></div>
      <svg class="arr" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
      ${t ? `<div class="dst"><img src="${img(t.cover)}" alt=""><span><b>${esc(t.title)}</b><small>${esc(t.artist)} · ${esc(t.album || "")}</small></span><i class="cf ${conf < 0.7 && I.picks[ix] === undefined ? "meh" : ""}">${I.picks[ix] !== undefined ? "picked" : Math.round(conf * 100) + "%"}</i></div>`
        : `<div class="dst none">Not found</div>`}
      <button class="ib sm fix" title="${t ? "Change" : "Search"}">${t ? "⋯" : "⌕"}</button>
      ${I.open === ix ? `<div class="spi-fix"><input value="${esc((r.item.artists || [])[0] || "")} ${esc(r.item.title)}" spellcheck="false"><div class="opts">${[r.guess, ...(r.alts || [])].filter(Boolean).filter((x, k, a) => a.findIndex(y => y.key === x.key) === k).map(o => optHTML(o)).join("")}<button class="opt skip" data-k="">Leave this song out</button></div></div>` : ""}`;
    if (!row) { row = document.createElement("div"); row.className = "spi-row"; row.dataset.ix = ix; row.style.setProperty("--d", (list.children.length % 12) * 25 + "ms"); insertSorted(list, row, ix); }
    row.dataset.sig = sig; row.classList.toggle("miss", !t); row.innerHTML = html;
    row.querySelector(".fix").onclick = () => { I.open = I.open === ix ? null : ix; renderReview(); if (I.open === ix) setTimeout(() => row.querySelector(".spi-fix input").focus(), 30); };
    if (I.open === ix) bindFix(row, ix, r);
  });
  $("#spiSave").disabled = I.state !== "done" || !matched;
  $("#spiSave").textContent = I.intoId ? `Add ${matched} song${matched === 1 ? "" : "s"}` : `Create playlist (${matched})`;
}
const optHTML = o => `<button class="opt" data-k="${esc(o.key)}"><img src="${img(o.cover)}" alt=""><span><b>${esc(o.title)}</b><small>${esc(o.artist)} · ${esc(o.album || "")} · ${fmt(o.duration)}</small></span></button>`;
function insertSorted(list, row, ix) { const after = [...list.children].find(c => +c.dataset.ix > ix); list.insertBefore(row, after || null); }
function bindFix(row, ix, r) {
  const I = st.imp, box = row.querySelector(".spi-fix"), inp = box.querySelector("input");
  let opts = [r.guess, ...(r.alts || [])].filter(Boolean);
  const bindOpts = () => box.querySelectorAll(".opt").forEach(b => b.onclick = () => {
    I.picks[ix] = b.dataset.k ? opts.find(o => o.key === b.dataset.k) : null; I.open = null; renderReview();
  });
  bindOpts();
  let tm = 0;
  inp.oninput = () => { clearTimeout(tm); tm = setTimeout(async () => {
    const q = inp.value.trim(); if (!q) return;
    const res = await api(`search?q=${enc(q)}`).catch(() => null); if (!res || st.imp !== I) return;
    opts = (res.tracks || []).slice(0, 6);
    box.querySelector(".opts").innerHTML = opts.map(optHTML).join("") + `<button class="opt skip" data-k="">Leave this song out</button>`; bindOpts();
  }, 280); };
}
function saveImport() {
  const I = st.imp, songs = [], seen = new Set();
  I.results.forEach((r, ix) => { const t = I.picks[ix] !== undefined ? I.picks[ix] : r && r.track; if (t && !seen.has(t.key)) { seen.add(t.key); songs.push({ ...slimTrack(t), added: Date.now() + ix }); } });
  if (!songs.length) return;
  let p;
  if (I.intoId) { p = pls().find(x => x.id === I.intoId); const have = new Set(p.tracks.map(t => t.key)); p.tracks.push(...songs.filter(t => !have.has(t.key))); }
  else { p = { id: "pl-" + uid(), name: (I.name || "Imported from Spotify").trim(), created: Date.now(), source: "Spotify", tracks: songs }; pls().push(p); }
  save(); closeImport();
  if (!LIB.isOpen()) LIB.open(p.id); else { st.plId = p.id; renderSide(); renderMain(true); }
  FX.confetti(innerWidth / 2, innerHeight / 3, 60);
  toast(`“${p.name}”: ${songs.length} song${songs.length === 1 ? "" : "s"}`);
}
})();
