/* RESONANCE · native bridge (iPhone app)
   In a browser this file does nothing. Inside the iOS app, the Swift host injects window.RN
   before any page script runs, and audio moves from Web Audio to a native AVAudioEngine so it
   keeps playing with the screen locked, shows on the Lock Screen, and survives interruptions.

   The web engine `E` keeps its interface (load / handoff / play / pause / seek / pos / dur);
   only the implementation is swapped. Buffers become handles {_url, duration}; when the
   preview/full alignment or the video sync needs real samples, the handle also gets PCM,
   decoded at 22.05 kHz mono-friendly size so a 4-minute song costs ~20 MB, not ~85 MB. */
(() => {
  const RN = window.RN;
  if (!RN || !RN.native) return;
  document.documentElement.classList.add("native", "ios");

  const H = window.webkit && window.webkit.messageHandlers;
  const post = (op, d = {}) => { try { H.rn.postMessage({ op, ...d }); } catch (e) { /* host gone */ } };
  const call = (op, d = {}) => H.rnr.postMessage({ op, ...d });   // WKScriptMessageHandlerWithReply → Promise
  const abs = u => new URL(u, location.href).href;
  const now = () => performance.now();

  /* ------------------------------------------------------------- buffers */
  class NBuf {
    constructor(url, dur) { this._url = url; this._native = true; this._dur = dur || 0; this._pcm = null; }
    get duration() { return this._pcm ? this._pcm.duration : this._dur; }
    get sampleRate() { return this._pcm.sampleRate; }
    get length() { return this._pcm.length; }
    get numberOfChannels() { return this._pcm.numberOfChannels; }
    getChannelData(i) { return this._pcm.getChannelData(i); }
  }
  let dctx = null;
  const decodeCtx = () => (dctx = dctx || new OfflineAudioContext(1, 1, 22050));
  async function attachPcm(b, stale) {
    if (b._pcm) return b;
    if (b._pcmP) return b._pcmP;
    b._pcmP = (async () => {
      const r = await fetch(b._url); if (!r.ok) throw new Error("HTTP " + r.status);
      const ab = await r.arrayBuffer(); if (stale && stale()) throw new Error("stale");
      b._pcm = await decodeCtx().decodeAudioData(ab);
      return b;
    })();
    try { return await b._pcmP; } finally { b._pcmP = null; }
  }

  /* ------------------------------------------------------------- engine (replaces E's methods) */
  let seq = 0;
  const NE = {
    _t: 0, _ts: 0, freq: new Uint8Array(1024), wave: new Uint8Array(2048).fill(128),
    init() {
      if (!this.ctx) this.ctx = decodeCtx();
      if (!AU.an) {
        AU.freq = new Uint8Array(1024); AU.wave = new Uint8Array(2048);
        AU.an = { getByteFrequencyData: a => a.set(NE.freq.subarray(0, a.length)), getByteTimeDomainData: a => a.set(NE.wave.subarray(0, a.length)) };
      }
    },
    get dur() { return this.layer ? this.layer.buf.duration : 0; },
    get kind() { return this.layer ? this.layer.kind : null; },
    pos() {
      const L = this.layer; if (!L) return 0;
      if (this.paused) return this.pausedAt;
      return clamp(this._t + (now() - this._ts) / 1000, 0, L.buf.duration || 1e9);
    },
    _mark(t) { this._t = t; this._ts = now(); },
    load(buf, kind, off = 0, autoplay = true, gain = 1) {
      this.init();
      const L = this.layer = { id: ++seq, buf, kind, base: gain }; this.setWaiting(false);
      post("load", { id: L.id, url: abs(buf._url), off, autoplay, gain, kind });
      this._mark(off);
      if (autoplay) this._setPaused(false); else { this.pausedAt = off; this._setPaused(true); }
    },
    stop() { post("stop"); this.layer = null; this.pausedAt = 0; this._setPaused(true); },
    play() {
      if (!this.layer || !this.paused) return; this.init();
      if (this.pausedAt >= this.dur - 0.05) this.pausedAt = 0;
      post("play", { id: this.layer.id, at: this.pausedAt }); this._mark(this.pausedAt); this._setPaused(false);
    },
    pause() {
      if (this.paused || !this.layer) return;
      this.pausedAt = this.pos(); post("pause", { id: this.layer.id }); this._setPaused(true);
    },
    seek(t) {
      if (!this.layer) return; t = clamp(t, 0, Math.max(0, this.dur - 0.05));
      post("seek", { id: this.layer.id, t });
      if (this.paused) { this.pausedAt = t; return; }
      this._mark(t);
    },
    /* Same contract as the Web Audio version: map(oldPos) → position in the new file. Both
       players run on the engine's sample clock; native schedules the new one `delay` ahead. */
    handoff(buf, kind, map, { fade = 0.35, linear = true, gain = 1 } = {}) {
      const old = this.layer;
      if (!old) { this.load(buf, kind, map(0), true, gain); return map(0); }
      const delay = 0.08;
      const oldPos = this.paused ? this.pausedAt : this.pos() + delay, newPos = map(oldPos);
      const L = this.layer = { id: ++seq, buf, kind, base: gain }; this.setWaiting(false);
      if (this.paused) { post("load", { id: L.id, url: abs(buf._url), off: newPos, autoplay: false, gain, kind }); this.pausedAt = newPos; return newPos; }
      post("handoff", { id: L.id, url: abs(buf._url), pos: newPos, delay, fade, linear, gain, kind });
      this._mark(newPos - delay);
      return newPos;
    },
    setVolume(v) { post("volume", { v }); },
    setWaiting(w) { this.waiting = w; body.classList.toggle("is-waiting", w); post("waiting", { w }); },

    /* ---- native → page */
    onState(d) {
      const L = this.layer;
      if (!L || d.id !== L.id) return;
      if (d.playing && !this.paused) this._mark(d.t);
      if (!d.playing && !this.paused && d.why) { this.pausedAt = d.t; this._setPaused(true); }   // interruption, headphones out
      if (d.playing && this.paused && d.why) { this._mark(d.t); this._setPaused(false); }       // resumed after interruption
    },
    onEnded(d) { const L = this.layer; if (L && d.id === L.id && !this.paused) this._ended(L); },
    adopt(id, buf, kind, t, playing) {
      this.init(); seq = Math.max(seq, id);
      this.layer = { id, buf, kind, base: 1 }; this.waiting = false; body.classList.remove("is-waiting");
      this._mark(t); this.pausedAt = t; this._setPaused(!playing);
    },
  };

  /* ------------------------------------------------------------- spectrum frames (base64 bytes) */
  const unb64 = (s, out) => { const bin = atob(s); for (let i = 0; i < bin.length && i < out.length; i++) out[i] = bin.charCodeAt(i); };
  function onSpec(d) {
    if (d.f) unb64(d.f, NE.freq);
    if (d.w) { const tmp = new Uint8Array(256); unb64(d.w, tmp); for (let i = 0; i < 2048; i++) NE.wave[i] = tmp[i >> 3]; }
  }

  /* ------------------------------------------------------------- public */
  window.NativeEngine = {
    install(E) {
      const keep = { setWaiting: E.setWaiting, _setPaused: E._setPaused, _ended: E._ended };
      Object.keys(NE).forEach(k => { const d = Object.getOwnPropertyDescriptor(NE, k); Object.defineProperty(E, k, { ...d, configurable: true }); });
      E._setPaused = keep._setPaused; E._ended = keep._ended;
      E.ctx = null; E.layer = null; E.paused = true; E.pausedAt = 0; E.waiting = false;
      NativeEngine.E = E;
      return E;
    },
    /* fetchDecode replacement. pcm=false → just a playable handle (instant); true → with samples. */
    async fetchDecode(url, stale, pcm = true) {
      const r = await call("probe", { url: abs(url) });
      if (!r || r.error) throw new Error(r && r.error || "probe failed");
      if (stale()) throw new Error("stale");
      const b = new NBuf(url, r.dur);
      if (pcm) await attachPcm(b, stale);
      return b;
    },
    pcmLater(b, stale) { return b && b._native ? attachPcm(b, stale).catch(() => null) : Promise.resolve(b); },
    meta(t) {
      post("meta", { key: t.key, id: t.id, src: t.src, title: t.title, titleShort: t.titleShort || t.title, artist: t.artist, album: t.album || "",
        cover: t.cover || "", coverXL: t.coverXL || "", duration: t.duration || 0, art: abs(img(t.coverXL || t.cover)) });
    },
    plan(items) {
      const sig = items.map(t => t.key).join("|");
      if (sig === NativeEngine._planSig) return;
      NativeEngine._planSig = sig;
      post("plan", { items: items.map(t => ({ key: t.key, id: t.id, src: t.src, cover: t.cover || "", coverXL: t.coverXL || "", title: t.title, titleShort: t.titleShort || t.title, artist: t.artist, album: t.album || "",
        duration: t.duration || 0, art: abs(img(t.coverXL || t.cover)), preview: t.preview ? abs(`/api/audio?u=${encodeURIComponent(t.preview)}&k=${encodeURIComponent(t.key)}`) : "" })) });
    },
    haptic(kind = "light") { post("haptic", { kind }); },
    NBuf,
  };

  /* events from Swift: window.RNB.ev(name, data) */
  window.RNB = {
    ev(name, d) {
      const E = NativeEngine.E; if (!E) return;
      try {
        if (name === "state") E.onState(d);
        else if (name === "spec") onSpec(d);
        else if (name === "ended") { post("ack"); E.onEnded(d); }
        else if (name === "cmd") {
          post("ack");
          if (d.c === "next") next(); else if (d.c === "prev") prev();
          else if (d.c === "toggle") togglePlay();
          else if (d.c === "play") { if (E.paused) togglePlay(); } else if (d.c === "pause") { if (!E.paused) togglePlay(); }
          else if (d.c === "seek") E.seek(d.t);
        } else if (name === "resync") window.adoptNative && adoptNative(d);
        else if (name === "foreground") document.documentElement.classList.remove("bg");
        else if (name === "background") document.documentElement.classList.add("bg");
      } catch (e) { console.error("RNB", name, e); }
    },
  };
  // keep the native autopilot's idea of "what comes next" current
  setInterval(() => { if (window.upcomingTracks && NativeEngine.E) NativeEngine.plan(upcomingTracks(8)); }, 3000);
  // after every page script has run, so a resync (song kept playing while the page was gone) has somewhere to land
  addEventListener("load", () => post("ready", { v: RN.version || "" }));
})();
