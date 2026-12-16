#!/usr/bin/env python3
"""
RESONANCE — local music search / recommend / playlist server.
Python 3.8+ standard library only. Binds to 127.0.0.1 only.

  python server.py            -> http://127.0.0.1:8642
  python server.py --port 9000 --no-browser

Data lives in ./data:
  library.json   your playlists (the source of truth)
  config.json    optional Last.fm API key
  cache/         cached cover art + 30s previews (safe to delete)
  meta.json      cached tag lookups (safe to delete)
  full/          full-length tracks pulled from YouTube via yt-dlp (safe to delete)

Full tracks: on first run the server pip-installs yt-dlp (+ yt-dlp-ejs) and a Deno
JavaScript runtime, which yt-dlp now needs for YouTube. Disable with --no-autoinstall.
"""
import argparse
import hashlib
import json
import math
import os
import re
import importlib
import shutil
import site
import ssl
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "1.9.7"
ROOT = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(ROOT, "web")
DATA = os.path.abspath(os.environ.get("RESONANCE_DATA") or os.path.join(ROOT, "data"))   # the Mac/iOS apps keep data in Application Support
# Running inside the iPhone app: no subprocesses (no pip, no ffmpeg, no Deno), yt-dlp ships in the
# app bundle and can be updated into DATA/pylib, and JavaScriptCore solves YouTube's JS challenges.
IOS = sys.platform == "ios" or os.environ.get("RESONANCE_IOS") == "1"
PYLIB = os.path.join(DATA, "pylib")
CACHE = os.path.join(DATA, "cache")
LIB_FILE = os.path.join(DATA, "library.json")
CFG_FILE = os.path.join(DATA, "config.json")
META_FILE = os.path.join(DATA, "meta.json")
UA = f"Resonance/{VERSION} (local personal music app; https://github.com/)"

VIDEO_DIR = os.path.join(DATA, "video")
VIDEO_IDX = os.path.join(VIDEO_DIR, "index.json")
FULL_DIR = os.path.join(DATA, "full")
ALIGN_FILE = os.path.join(DATA, "lyrics_align.json")      # vocal-aligned lyric timings, once per song+recording
FULL_IDX = os.path.join(FULL_DIR, "index.json")
os.makedirs(CACHE, exist_ok=True)
os.makedirs(FULL_DIR, exist_ok=True)
os.makedirs(VIDEO_DIR, exist_ok=True)

SSL_CTX = ssl.create_default_context()
# Two pools so nested fan-out can't starve itself: SEEDS runs per-seed work (which waits on
# HTTP calls), POOL runs only leaf HTTP calls that never submit or wait on other pool work.
POOL = ThreadPoolExecutor(max_workers=16, thread_name_prefix="leaf")
SEEDS = ThreadPoolExecutor(max_workers=6, thread_name_prefix="seed")
LOCK = threading.Lock()

# Hosts the media proxies are allowed to fetch from (keeps the proxy from being an open relay).
MEDIA_HOSTS = ("dzcdn.net", "deezer.com", "mzstatic.com", "apple.com", "coverartarchive.org", "archive.org")


# ----------------------------------------------------------------------------- json store
def read_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def write_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def default_library():
    return {"version": 1, "active": "pl-main",
            "playlists": [{"id": "pl-main", "name": "Heavy Rotation", "created": int(time.time() * 1000), "tracks": []}]}


META = {k: v for k, v in read_json(META_FILE, {}).items() if time.time() - (v or {}).get("t", 0) < 30 * 86400}
META_DIRTY = [False]


def meta_get(key, max_age=7 * 86400):
    v = META.get(key)
    if v and time.time() - v.get("t", 0) < max_age:
        return v["d"]
    return None


def meta_put(key, data):
    with LOCK:
        META[key] = {"t": time.time(), "d": data}
        META_DIRTY[0] = True


def meta_flusher():
    while True:
        time.sleep(5)
        if "FULL_DIRTY" in globals() and FULL_DIRTY[0]:
            FULL_DIRTY[0] = False
            with JOBS_LOCK:
                try:
                    write_json(FULL_IDX, FULL_INDEX)
                except OSError:
                    pass
        if META_DIRTY[0]:
            with LOCK:
                META_DIRTY[0] = False
                snap = dict(META)
            try:
                write_json(META_FILE, snap)
            except OSError:
                pass


threading.Thread(target=meta_flusher, daemon=True).start()


def lastfm_key():
    return (read_json(CFG_FILE, {}).get("lastfm_key") or os.environ.get("LASTFM_API_KEY") or "").strip()


# ----------------------------------------------------------------------------- http client
def fetch(url, timeout=12, headers=None, raw=False):
    h = {"User-Agent": UA, "Accept": "*/*"}
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, headers=h)
    with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as r:
        body = r.read()
        if raw:
            return body, r.headers.get("Content-Type", "application/octet-stream")
        return json.loads(body.decode("utf-8", "replace"))


def safe(fn, *a, default=None, **kw):
    try:
        return fn(*a, **kw)
    except Exception as e:  # noqa: BLE001 - every upstream can fail; the UI degrades gracefully
        sys.stderr.write(f"  ! {fn.__name__}: {e}\n")
        return default


class RateLimiter:
    def __init__(self, interval):
        self.interval, self.last, self.lock = interval, 0.0, threading.Lock()

    def wait(self):
        with self.lock:
            d = self.last + self.interval - time.time()
            if d > 0:
                time.sleep(d)
            self.last = time.time()


MB_RATE = RateLimiter(1.1)     # MusicBrainz: 1 req / sec
ITUNES_RATE = RateLimiter(0.5)
q = urllib.parse.quote


# ----------------------------------------------------------------------------- normalizers
def norm_deezer(t):
    al, ar = t.get("album") or {}, t.get("artist") or {}
    return {
        "key": f"dz:{t.get('id')}", "src": "dz", "id": t.get("id"),
        "title": t.get("title") or t.get("title_short") or "",
        "titleShort": t.get("title_short") or t.get("title") or "",
        "artist": ar.get("name", ""), "artistId": ar.get("id"),
        "album": al.get("title", ""), "albumId": al.get("id"),
        "cover": al.get("cover_medium") or al.get("cover") or "",
        "coverXL": al.get("cover_xl") or al.get("cover_big") or al.get("cover_medium") or "",
        "preview": t.get("preview") or "", "duration": t.get("duration") or 0,
        "explicit": bool(t.get("explicit_lyrics")), "rank": t.get("rank") or 0,
        "link": t.get("link") or f"https://www.deezer.com/track/{t.get('id')}",
        "genre": "",
    }


def norm_itunes(t):
    art = t.get("artworkUrl100") or ""
    return {
        "key": f"it:{t.get('trackId')}", "src": "it", "id": t.get("trackId"),
        "title": t.get("trackName", ""), "titleShort": t.get("trackCensoredName") or t.get("trackName", ""),
        "artist": t.get("artistName", ""), "artistId": None,
        "album": t.get("collectionName", ""), "albumId": t.get("collectionId"),
        "cover": art.replace("100x100", "300x300"), "coverXL": art.replace("100x100", "1000x1000"),
        "preview": t.get("previewUrl") or "", "duration": int((t.get("trackTimeMillis") or 0) / 1000),
        "explicit": t.get("trackExplicitness") == "explicit", "rank": 0,
        "link": t.get("trackViewUrl") or "", "genre": t.get("primaryGenreName") or "",
        "year": (t.get("releaseDate") or "")[:4],
    }


def dedupe(tracks, limit=60):
    seen, out = set(), []
    for t in tracks:
        if not t or not t.get("title"):
            continue
        k = (re.sub(r"\W+", "", t["artist"].lower()), re.sub(r"\(.*?\)|\[.*?\]|\W+", "", t["title"].lower()))
        if k in seen:
            continue
        seen.add(k)
        out.append(t)
        if len(out) >= limit:
            break
    return out


# ----------------------------------------------------------------------------- sources
def deezer_search(query, limit=30):
    d = fetch(f"https://api.deezer.com/search?q={q(query)}&limit={limit}")
    if "error" in d:
        raise RuntimeError(d["error"])
    return [norm_deezer(t) for t in d.get("data", []) if t.get("type", "track") == "track"]


def itunes_search(query, limit=30):
    ITUNES_RATE.wait()
    d = fetch(f"https://itunes.apple.com/search?term={q(query)}&media=music&entity=song&limit={limit}")
    return [norm_itunes(t) for t in d.get("results", []) if t.get("kind") == "song"]


# ----------------------------------------------------------------------------- search, Spotify-style
# Songs, albums and artists are searched at once and a "top result" is picked the way a listener
# would: an album, artist or song that matches the words AND is the real thing (a full album over a
# 3-track single of slowed remakes, a famous artist over a namesake), with Apple's own ranking as a
# second opinion. The song list then leads with the top result's best songs, and fuzzy near-misses
# ("Chest Pain" for "chess") and slowed / sped-up / karaoke remakes sink.
SEARCH_CACHE = {}
DERIV_RE = re.compile(r"\b(slowed|sped up|speed up|super slowed|reverb|nightcore|8d|bass boosted|tiktok|remix|karaoke|"
                      r"instrumental|lofi|lo-fi|cover|tribute|made famous|in the style|8-bit|lullaby|piano version|"
                      r"extended|club|dub|rework|bootleg|vip|maxi|mix)\b", re.I)


def _qt(x):
    return [w for w in re.split(r"[^\w]+", (x or "").lower().replace("'", "")) if w]


def _wordmatch(qt, text):
    words = set(_qt(text))
    return all(w in words or (w + "s") in words or (w.endswith("s") and w[:-1] in words) for w in qt)


def _core(x):
    x = re.sub(r"\s*[\(\[].*?[\)\]]", "", (x or "").lower())
    return re.sub(r"[^\w]+", "", x)


def dzget(url):
    """Deezer GET that rides out its burst throttle (error code 4) instead of failing the lookup."""
    for k in range(3):
        d = fetch(url)
        err = (d or {}).get("error") if isinstance(d, dict) else None
        if not err:
            return d
        if (err.get("code") if isinstance(err, dict) else None) == 4 and k < 2:
            time.sleep(0.6 + k * 0.6)
            continue
        raise RuntimeError(err)
    return d


def itunes_album_search(query, limit=8):
    ck = f"italb:{query.lower()}"
    hit = meta_get(ck, 86400)
    if hit is not None:
        return hit
    ITUNES_RATE.wait()
    d = fetch(f"https://itunes.apple.com/search?term={q(query)}&media=music&entity=album&limit={limit}")
    out = []
    for x in d.get("results", []):
        name = x.get("collectionName", "")
        kind = "single" if name.endswith(" - Single") else "ep" if name.endswith(" - EP") else "album"
        art = x.get("artworkUrl100") or ""
        out.append({"id": x.get("collectionId"), "title": re.sub(r" - (Single|EP)$", "", name), "artist": x.get("artistName", ""),
                    "nb": x.get("trackCount") or 0, "type": kind, "year": (x.get("releaseDate") or "")[:4],
                    "cover": art.replace("100x100", "300x300"), "coverXL": art.replace("100x100", "1000x1000")})
    meta_put(ck, out)
    return out


def itunes_album(cid):
    ck = f"italbum:{cid}"
    hit = meta_get(ck, 7 * 86400)
    if hit is not None:
        return hit
    ITUNES_RATE.wait()
    d = fetch(f"https://itunes.apple.com/lookup?id={int(cid)}&entity=song&limit=200")
    res = d.get("results", [])
    col = next((x for x in res if x.get("wrapperType") == "collection"), {})
    tracks = [norm_itunes(x) for x in res if x.get("wrapperType") == "track" and x.get("kind") == "song"]
    art = col.get("artworkUrl100") or ""
    out = {"id": f"it:{cid}", "title": re.sub(r" - (Single|EP)$", "", col.get("collectionName", "")), "artist": col.get("artistName", ""),
           "artistId": None, "cover": art.replace("100x100", "300x300"), "coverXL": art.replace("100x100", "1000x1000"),
           "fans": None, "nb": col.get("trackCount") or len(tracks), "type": "album", "year": (col.get("releaseDate") or "")[:4], "tracks": tracks}
    meta_put(ck, out)
    return out


def deezer_album(aid):
    if str(aid).startswith("it:"):
        return itunes_album(str(aid)[3:])
    ck = f"dzalbum2:{aid}"
    hit = meta_get(ck, 7 * 86400)
    if hit is not None:
        return hit
    a = dzget(f"https://api.deezer.com/album/{int(aid)}")
    raw = (a.get("tracks") or {}).get("data", [])
    if (a.get("nb_tracks") or 0) > len(raw):          # the album object only embeds the first 25 tracks
        full = safe(dzget, f"https://api.deezer.com/album/{int(aid)}/tracks?limit=300", default={}) or {}
        raw = full.get("data") or raw
    tracks = []
    for t in raw:
        t = dict(t, album={"id": a.get("id"), "title": a.get("title"), "cover_medium": a.get("cover_medium"),
                           "cover_xl": a.get("cover_xl"), "cover_big": a.get("cover_big")})
        n = norm_deezer(t)
        n["year"] = (a.get("release_date") or "")[:4]
        tracks.append(n)
    out = {"id": a.get("id"), "title": a.get("title", ""), "artist": (a.get("artist") or {}).get("name", ""),
           "artistId": (a.get("artist") or {}).get("id"), "cover": a.get("cover_medium") or "",
           "coverXL": a.get("cover_xl") or a.get("cover_big") or "", "fans": a.get("fans") or 0,
           "nb": a.get("nb_tracks") or len(tracks), "type": a.get("record_type") or "album",
           "year": (a.get("release_date") or "")[:4], "tracks": tracks}
    meta_put(ck, out)
    return out


# ---- versions: one song, its many versions folded under the main one
VERSION_RE = re.compile(r"\b(slowed|sped up|speed up|reverb|nightcore|8d|remix|remixed|mix|edit|karaoke|instrumental|lofi|lo-fi|"
                        r"cover|tribute|made famous|in the style|acoustic|live|remaster|remastered|version|unplugged|demo|mono|"
                        r"stereo|piano|orchestral|a cappella|acapella|re-recorded|rerecorded|extended|club|dub|rework|bootleg|vip|"
                        r"radio|session|stripped|sessions|reprise)\b", re.I)


def _vkey(title):
    x = (title or "").lower()
    x = re.sub(r"\s*[\(\[].*?[\)\]]", "", x)
    x = re.sub(r"\s+[-–—]\s+.*$", "", x)
    return re.sub(r"[^\w]+", "", x)


def _primary(artist):
    return re.sub(r"[^\w]+", "", re.split(r",|&| feat\.?| ft\.?| x | and | with ", (artist or "").lower())[0])


COVER_RE = re.compile(r"\b(remix|remixed|cover|slowed|sped up|speed up|reverb|nightcore|karaoke|acoustic|piano|instrumental|"
                      r"lullaby|lullabies|for babies|tribute|made famous|in the style|rework|bootleg|a cappella|acapella|"
                      r"bossa|salsa|jazz|lofi|lo-fi|8d|medieval|bardcore|country version|like a version|orchestral|string quartet|"
                      r"originally|cover version)\b", re.I)


COVER_ALBUM_RE = re.compile(r"\b(covers?|coverz|tribute|karaoke|lullab(y|ies)|for babies|bossa nova|pop hits|hits covers?|"
                            r"in the style|made famous|piano (covers|hits|versions)|string quartet|8-bit|lo-?fi (covers|hits)|"
                            r"acoustic (covers|hits|versions)|workout|fitness|party hits|sing like|backing track)\b", re.I)


def _cover_marked(t):
    return bool(COVER_RE.search(t["title"]) or COVER_ALBUM_RE.search(t.get("album") or ""))


def group_versions(tracks):
    """Flat list in, flat list out: each song's main version, followed by its other versions (vof = parent key).
    1. Main versions: plain tracks (no version marker) start a group per (song, artist).
    2. A marked track joins its own artist's group for that song if there is one (live, remaster, remix, edit…).
    3. Otherwise it may join another artist's group only as a cover-type version (remix, cover, slowed, acoustic,
       karaoke…), or when its title names that artist, and only if that original is clearly more popular.
    Same title, other artist, no such marker: a different song, kept separate."""
    order, groups, by_song = [], {}, {}
    def gid(t): return (_vkey(t["title"]), _primary(t["artist"]))
    for t in tracks:                                   # pass 1: main versions
        k = _vkey(t["title"])
        if not k or VERSION_RE.search(t["title"]) or COVER_ALBUM_RE.search(t.get("album") or ""):
            continue
        g = gid(t)
        if g in groups:
            continue
        groups[g] = [t, []]
        by_song.setdefault(k, []).append(g)
        order.append(g)
    loose = []
    for t in tracks:                                   # pass 2: everything else finds a home
        g = gid(t)
        if g in groups and groups[g][0] is t:
            continue
        k = _vkey(t["title"])
        home = groups.get(g) if g in groups else None
        if home is None and k in by_song:
            tl = re.sub(r"[^\w]+", "", t["title"].lower())
            for og in sorted(by_song[k], key=lambda x: -(groups[x][0].get("rank") or 0)):
                p = groups[og][0]
                names_parent = og[1] and og[1] in tl
                popular = (p.get("rank") or 0) >= 1.5 * max(1, t.get("rank") or 0)
                if names_parent or (_cover_marked(t) and popular):
                    home = groups[og]
                    break
        if home is not None:
            home[1].append(t)
        elif g in groups:                              # a duplicate key whose head is another track
            groups[g][1].append(t)
        else:                                          # a version with nothing to belong to: it stands alone,
            groups[g] = [t, []]                        # and later versions of it can join it
            by_song.setdefault(k, []).append(g)
            order.append(g)
            loose.append(t)
    # keep the list's order: a group sits where its earliest member was
    pos = {id(t): i for i, t in enumerate(tracks)}
    order.sort(key=lambda g: min([pos[id(groups[g][0])]] + [pos[id(c)] for c in groups[g][1]]))
    out = []
    for g in order:
        p, kids = groups[g]
        out.append(dict(p, versions=len(kids)))
        for c in sorted(kids, key=lambda c: -(c.get("rank") or 0)):
            out.append(dict(c, vof=p["key"], versions=0))
    return out


def exact_dedupe(tracks, limit=80):
    seen, out = set(), []
    for t in tracks:
        if not t or not t.get("title"):
            continue
        k = (re.sub(r"\W+", "", t["artist"].lower()), re.sub(r"\W+", "", t["title"].lower()))
        if k in seen:
            continue
        seen.add(k)
        out.append(t)
        if len(out) >= limit:
            break
    return out


def smart_search(query, debug=False):
    hit = SEARCH_CACHE.get(query.lower())
    if hit and time.time() - hit[0] < 900 and not debug:
        return hit[1]
    t0 = time.time()
    # Apple's album ranking decides most top results, so it goes first in Apple's queue
    fut = {
        "ia": POOL.submit(safe, itunes_album_search, query, 8, default=[]),
        "tr": POOL.submit(safe, deezer_search, query, 40, default=[]),
        "al": POOL.submit(safe, dzget, f"https://api.deezer.com/search/album?q={q(query)}&limit=15", default={}),
        "ar": POOL.submit(safe, dzget, f"https://api.deezer.com/search/artist?q={q(query)}&limit=8", default={}),
        "it": POOL.submit(safe, itunes_search, query, 25, default=[]),
    }
    dzr = fut["tr"].result() or []
    albums = (fut["al"].result() or {}).get("data", []) or []
    artists = (fut["ar"].result() or {}).get("data", []) or []
    qt = _qt(query)
    qcore = re.sub(r"[^\w]+", "", query.lower())
    acands = [a for a in albums if _wordmatch(qt, a.get("title", "") + " " + (a.get("artist") or {}).get("name", ""))][:5]
    details = list(POOL.map(lambda a: safe(deezer_album, a["id"]), acands))

    def until(f, deadline):            # Apple: a fair wait, measured from the start, then go without it
        try:
            return f.result(timeout=max(0.05, deadline - time.time())) or []
        except Exception:  # noqa: BLE001
            return []
    ita = until(fut["ia"], t0 + 1.6)
    itr = until(fut["it"], t0 + 1.6)

    # --- album candidates: Deezer (with details, or what the search said if details failed) + Apple
    alb = []
    for a, d in zip(acands, details):
        if d:
            alb.append(dict(d, src="dz"))
        else:
            alb.append({"src": "dz", "id": a.get("id"), "title": a.get("title", ""), "artist": (a.get("artist") or {}).get("name", ""),
                        "artistId": (a.get("artist") or {}).get("id"), "cover": a.get("cover_medium") or "",
                        "coverXL": a.get("cover_xl") or a.get("cover_big") or "", "fans": None, "nb": a.get("nb_tracks") or 0,
                        "type": a.get("record_type") or "album", "year": "", "tracks": None})
    for k, x in enumerate(ita):
        if not _wordmatch(qt, x["title"] + " " + x["artist"]):
            continue
        same = next((c for c in alb if _core(c["title"])[:14] == _core(x["title"])[:14] and _qt(c["artist"])[:1] == _qt(x["artist"])[:1]), None)
        if same:
            same["itpos"] = min(same.get("itpos", 99), k)
        else:
            alb.append(dict(x, src="it", id=f"it:{x['id']}", artistId=None, fans=None, tracks=None, itpos=k))
    versions_single = set()           # releases that are one song in several speeds/mixes (TikTok sounds)
    cands = []
    for c in alb:
        tr = c.get("tracks")
        top_t = max(tr, key=lambda t: t.get("rank") or 0) if tr else None
        sc = math.log(c["fans"] + 1) if c.get("fans") is not None else 5.5
        sc += 2.0 if c["nb"] >= 8 and c["type"] in ("album", "compile") else (0.6 if c["type"] == "ep" else 0)
        sc += 1.2 if _core(c["title"]) == qcore else 0.4
        why = []
        if DERIV_RE.search(c["title"]) or (top_t and DERIV_RE.search(top_t["title"])):
            sc -= 4; why.append("remake")
        if tr and len(tr) > 1 and sum(1 for t in tr if _core(t["title"]) == _core(c["title"])) / len(tr) >= 0.5:
            sc -= 3; why.append("one song, many versions")
            versions_single.add(str(c["id"]))
        if c.get("itpos") is not None:
            sc += [4, 3, 2.2, 1.6][c["itpos"]] if c["itpos"] < 4 else 1.0; why.append(f"Apple #{c['itpos'] + 1}")
        cands.append((sc, "album", c, why))
    for a in artists:
        name, fans = a.get("name", ""), a.get("nb_fan") or 0
        if not _wordmatch(qt, name):
            continue
        exact = re.sub(r"[^\w]+", "", name.lower()) == qcore
        sc = math.log(fans + 1) + (2.5 if exact and fans >= 2000 else 0) - (0 if exact else 1.5)
        cands.append((sc, "artist", {"id": a.get("id"), "title": name, "fans": fans, "cover": a.get("picture_medium") or "",
                                     "coverXL": a.get("picture_xl") or a.get("picture_big") or ""}, []))
    for t in dzr[:15]:
        if not _wordmatch(qt, t["title"] + " " + t["artist"]):
            continue
        deriv = bool(DERIV_RE.search(t["title"]))
        sc = math.log((t.get("rank") or 0) + 1) - 6 + (1.0 if _core(t["title"]) == qcore and not deriv else 0) - (4 if deriv else 0)
        why = []
        if str(t.get("albumId")) in versions_single:
            sc -= 2; why.append("from a one-song-many-versions release")
        cands.append((sc, "track", t, why))
    cands.sort(key=lambda c: -c[0])
    if True:
        sys.stderr.write(f"  · search “{query}”: " + "; ".join(f"{k} {d.get('title','')[:34]} ({d.get('artist','')[:18]}) {sc:.1f}{' ' + ','.join(w) if w else ''}"
                                                              for sc, k, d, w in cands[:5]) + "\n")
    top = None
    if cands and cands[0][0] > 5.5:
        sc, kind, d, _ = cands[0]
        if kind == "album" and _core(d["title"]) == qcore:
            songs_named = [t for t in dzr if _core(t["title"]) == qcore and not DERIV_RE.search(t["title"])]
            hit_t = max(songs_named, key=lambda t: t.get("rank") or 0) if songs_named else None
            tr = d.get("tracks") or []
            mostly_one = tr and sum(1 for t in tr if _core(t["title"]) == qcore) / len(tr) >= 0.5
            if hit_t and (d["type"] in ("single", "ep") or mostly_one or (hit_t.get("rank") or 0) >= 600000):
                kind, d = "track", hit_t
        if kind == "album":
            if d.get("tracks") is None:                # Apple-only (or details failed): fetch the track list now
                full = safe(deezer_album, d["id"]) if d["src"] == "it" else safe(deezer_album, d["id"])
                d = dict(d, tracks=(full or {}).get("tracks") or [], nb=(full or {}).get("nb") or d["nb"])
            tr = d["tracks"]
            pool_keys = {_vkey(t["title"]) for t in dzr + itr}
            if any(t.get("rank") for t in tr):
                lead = sorted([t for t in tr if not DERIV_RE.search(t["title"])] or tr, key=lambda t: -(t.get("rank") or 0))[:4]
            else:                                      # no popularity data: songs that also turned up in search, then album order
                lead = sorted(tr, key=lambda t: (_vkey(t["title"]) not in pool_keys, tr.index(t)))[:4]
            top = {"kind": "album", "id": d["id"], "title": d["title"], "artist": d["artist"], "artistId": d.get("artistId"),
                   "cover": d.get("coverXL") or d.get("cover"), "year": d.get("year", ""), "nb": d["nb"], "type": d["type"], "lead": lead}
        elif kind == "artist":
            tt = safe(dzget, f"https://api.deezer.com/artist/{d['id']}/top?limit=5", default={}) or {}
            lead = [norm_deezer(t) for t in tt.get("data", [])][:4]
            top = {"kind": "artist", "id": d["id"], "title": d["title"], "fans": d["fans"], "cover": d["coverXL"] or d["cover"], "lead": lead}
        else:
            top = {"kind": "track", "id": d["id"], "title": d["title"], "artist": d["artist"], "cover": d.get("coverXL") or d["cover"],
                   "year": d.get("year", ""), "lead": [d], "track": d}

    # --- songs
    genres = {(t["artist"].lower(), re.sub(r"\W+", "", t["title"].lower())): t for t in itr}
    for t in dzr:
        m = genres.get((t["artist"].lower(), re.sub(r"\W+", "", t["title"].lower())))
        if m:
            t["genre"], t["year"] = m["genre"], m.get("year", "")
    pool = dzr + [dict(t, rank=int(math.exp(11.5 - k * 0.15))) for k, t in enumerate(itr)]
    top_artist = (top or {}).get("artist") if top and top["kind"] != "artist" else (top or {}).get("title")

    def rank_key(t):
        deriv = DERIV_RE.search(t["title"]) and not DERIV_RE.search(query)
        sc = math.log((t.get("rank") or 0) + 1) + (1.5 if _core(t["title"]) == qcore and not deriv else 0)
        sc -= 4 if deriv else 0
        sc -= 2 if str(t.get("albumId")) in versions_single else 0
        sc += 2 if top_artist and t["artist"] == top_artist else 0
        return (0 if _wordmatch(qt, t["title"] + " " + t["artist"] + " " + (t.get("album") or "")) else 1, -sc)
    ranked = sorted(pool, key=rank_key)
    songs = group_versions(exact_dedupe(((top or {}).get("lead") or []) + ranked, 80))
    via = (["Deezer"] if dzr else []) + (["iTunes"] if itr or ita else [])
    res = {"tracks": songs, "via": via, "top": top}
    if debug:
        res["debug"] = [{"kind": k, "title": d.get("title"), "artist": d.get("artist"), "score": round(sc, 2), "why": w} for sc, k, d, w in cands[:10]]
    SEARCH_CACHE[query.lower()] = (time.time(), res)
    if len(SEARCH_CACHE) > 300:
        for k in sorted(SEARCH_CACHE, key=lambda k: SEARCH_CACHE[k][0])[:100]:
            SEARCH_CACHE.pop(k, None)
    return res

def deezer_artist_id(name):
    d = safe(fetch, f"https://api.deezer.com/search/artist?q={q(name)}&limit=5", default={}) or {}
    arts = d.get("data", [])
    exact = [a for a in arts if a.get("name", "").lower() == name.lower()]
    return (exact or arts or [{}])[0].get("id")


def resolve_one(artist, title):
    """Find a playable Deezer track for an artist/title pair (used for Last.fm results)."""
    ck = f"res:{artist.lower()}|{title.lower()}"
    hit = meta_get(ck, 30 * 86400)
    if hit is not None:
        return hit or None
    res = safe(deezer_search, f'artist:"{artist}" track:"{title}"', 3, default=[]) or \
        safe(deezer_search, f"{artist} {title}", 3, default=[])
    t = res[0] if res else None
    meta_put(ck, t or {})
    return t


def resolve_many(pairs, limit=24):
    pairs = pairs[: limit + 8]
    out = list(POOL.map(lambda p: safe(resolve_one, p[0], p[1]), pairs))
    return dedupe([t for t in out if t], limit)


def lastfm(method, **params):
    key = lastfm_key()
    if not key:
        return None
    qs = urllib.parse.urlencode({"method": method, "api_key": key, "format": "json", "autocorrect": 1, **params})
    d = fetch(f"https://ws.audioscrobbler.com/2.0/?{qs}")
    if isinstance(d, dict) and d.get("error"):
        raise RuntimeError(d.get("message"))
    return d


def mb_recording_tags(artist, title):
    MB_RATE.wait()
    query = f'recording:"{title}" AND artist:"{artist}"'
    d = fetch(f"https://musicbrainz.org/ws/2/recording?query={q(query)}&limit=3&fmt=json")
    tags, artist_id = {}, None
    for rec in d.get("recordings", [])[:3]:
        if rec.get("score", 0) < 70:
            continue
        for tg in rec.get("tags", []) or []:
            tags[tg["name"]] = tags.get(tg["name"], 0) + max(1, tg.get("count", 1))
        if not artist_id:
            ac = rec.get("artist-credit") or []
            if ac:
                artist_id = (ac[0].get("artist") or {}).get("id")
    if artist_id:
        MB_RATE.wait()
        a = fetch(f"https://musicbrainz.org/ws/2/artist/{artist_id}?inc=genres+tags&fmt=json")
        for tg in (a.get("genres") or []) + (a.get("tags") or []):
            tags[tg["name"]] = tags.get(tg["name"], 0) + max(1, tg.get("count", 1))
    return tags


JUNK_TAGS = re.compile(r"^(seen live|favorites?|favourite|my |albums i own|\d{4}s?$|awesome|love|beautiful|"
                       r"under \d+|spotify|check out|best|cool|good|amazing|fav|male vocalists?|female vocalists?$)", re.I)


def get_tags(artist, title, album_id=None, genre=""):
    ck = f"tags:{artist.lower()}|{title.lower()}"
    hit = meta_get(ck)
    if hit is not None:
        return hit
    bag = {}  # name -> {"w": weight, "s": set(sources)}

    def add(name, w, src):
        name = (name or "").strip().lower()
        if not name or len(name) > 32 or JUNK_TAGS.search(name):
            return
        e = bag.setdefault(name, {"w": 0.0, "s": set()})
        e["w"] += w
        e["s"].add(src)

    if genre:
        add(genre, 60, "itunes")
    jobs = {}
    if album_id:
        jobs["dz"] = POOL.submit(safe, fetch, f"https://api.deezer.com/album/{album_id}", default={})
    jobs["mb"] = POOL.submit(safe, mb_recording_tags, artist, title, default={})
    if lastfm_key():
        jobs["lt"] = POOL.submit(safe, lastfm, "track.getTopTags", artist=artist, track=title, default=None)
        jobs["la"] = POOL.submit(safe, lastfm, "artist.getTopTags", artist=artist, default=None)

    dz = jobs["dz"].result() if "dz" in jobs else {}
    for g in ((dz or {}).get("genres") or {}).get("data", []):
        add(g.get("name"), 70, "deezer")
    mb = jobs["mb"].result() or {}
    top = max(mb.values()) if mb else 1
    for name, c in mb.items():
        add(name, 25 + 50 * c / top, "musicbrainz")
    for k, scale in (("lt", 1.0), ("la", 0.6)):
        d = jobs[k].result() if k in jobs else None
        for tg in ((d or {}).get("toptags") or {}).get("tag", [])[:12]:
            add(tg.get("name"), scale * float(tg.get("count") or 0), "lastfm")

    out = sorted(({"name": n, "weight": round(e["w"], 1), "sources": sorted(e["s"])} for n, e in bag.items()),
                 key=lambda x: -x["weight"])[:18]
    if out:
        meta_put(ck, out)
    return out


def by_tag(tag, limit=30):
    ck = f"bytag2:{tag.lower()}"
    hit = meta_get(ck, 2 * 86400)
    if hit:
        return hit
    results, source = [], []
    if lastfm_key():
        d = safe(lastfm, "tag.getTopTracks", tag=tag, limit=45, default=None)
        pairs = [((t.get("artist") or {}).get("name", ""), t.get("name", ""))
                 for t in ((d or {}).get("tracks") or {}).get("track", [])]
        if pairs:
            results += resolve_many(pairs, 26)
            source.append("Last.fm tag chart")
    if len(results) < limit:
        # No-key path: the best public Deezer playlist matching the vibe.
        pls = safe(fetch, f"https://api.deezer.com/search/playlist?q={q(tag)}&limit=6", default={}) or {}
        for pl in sorted(pls.get("data", []), key=lambda p: -(p.get("nb_tracks") or 0) if (p.get("nb_tracks") or 0) < 400 else 0)[:2]:
            tr = safe(fetch, f"https://api.deezer.com/playlist/{pl['id']}/tracks?limit=50", default={}) or {}
            got = [norm_deezer(t) for t in tr.get("data", []) if t.get("preview") and t.get("readable", True)]
            if got:
                results += got
                source.append(f"Deezer playlist “{pl.get('title', '')}”")
            if len(results) >= limit * 1.5:
                break
    if len(results) < 10:
        results += safe(deezer_search, tag, 25, default=[]) or []
        source.append("Deezer search")
    out = {"tracks": dedupe(results, limit), "via": source}
    meta_put(ck, out)
    return out


def similar(artist, title, artist_id=None, limit=30):
    ck = f"sim:{artist.lower()}|{title.lower()}"
    hit = meta_get(ck, 2 * 86400)
    if hit:
        return hit
    results, via = [], []
    if lastfm_key():
        d = safe(lastfm, "track.getSimilar", artist=artist, track=title, limit=40, default=None)
        pairs = [((t.get("artist") or {}).get("name", ""), t.get("name", ""))
                 for t in ((d or {}).get("similartracks") or {}).get("track", [])]
        if pairs:
            results += resolve_many(pairs, 24)
            via.append("Last.fm listening data")
    if not artist_id:
        artist_id = deezer_artist_id(artist)
    if artist_id and len(results) < limit:
        radio = safe(fetch, f"https://api.deezer.com/artist/{artist_id}/radio?limit=40", default={}) or {}
        results += [norm_deezer(t) for t in radio.get("data", [])]
        via.append("Deezer artist radio")
        rel = safe(fetch, f"https://api.deezer.com/artist/{artist_id}/related?limit=6", default={}) or {}
        tops = list(POOL.map(lambda a: safe(fetch, f"https://api.deezer.com/artist/{a['id']}/top?limit=3", default={}),
                             rel.get("data", [])[:6]))
        for tp in tops:
            results += [norm_deezer(t) for t in (tp or {}).get("data", [])]
        if rel.get("data"):
            via.append("related artists")
    # Push the seed artist down so it doesn't dominate "similar".
    seed = artist.lower()
    results.sort(key=lambda t: t["artist"].lower() == seed)
    out = {"tracks": dedupe(results, limit), "via": via}
    meta_put(ck, out)
    return out


def recommend(seeds, limit=36):
    """seeds: list of {artist,title,artistId}. Blends similar() of a few seeds."""
    seeds = seeds[:5]
    outs = list(SEEDS.map(lambda s: safe(similar, s.get("artist", ""), s.get("title", ""), s.get("artistId"),
                                        default={"tracks": []}), seeds))
    mixed, i = [], 0
    while any(i < len(o["tracks"]) for o in outs):  # round-robin interleave
        for o in outs:
            if i < len(o["tracks"]):
                mixed.append(o["tracks"][i])
        i += 1
    return {"tracks": dedupe(mixed, limit), "via": ["blend of " + ", ".join(s.get("artist", "") for s in seeds)]}


# ----------------------------------------------------------------------------- radio / autoplay
# Modeled on how streaming autoplay works: collaborative-filtering candidates from several
# seeds (the last few songs played), scored by agreement, then filtered and diversified.
VERSION_WORDS = ["remix", "live", "sped up", "speed up", "slowed", "reverb", "acoustic", "instrumental", "karaoke",
                 "cover", "edit", "rework", "demo", "mix", "version", "nightcore", "8d", "bootleg", "flip", "vip",
                 "extended", "a cappella", "acapella", "orchestral", "piano", "lofi", "lo-fi", "mashup", "tribute"]


def base_title(t):
    t = (t or "").lower()
    t = re.sub(r"\(.*?\)|\[.*?\]", " ", t)
    t = re.split(r"\s[-–—]\s", t)[0]
    t = re.sub(r"\b(feat|ft|featuring)\b.*", " ", t)
    return re.sub(r"[^a-z0-9]+", "", t)


def version_tags(t):
    t = (t or "").lower()
    return {w for w in VERSION_WORDS if re.search(r"(?<![a-z])" + re.escape(w) + r"(?![a-z])", t)}


def radio_candidates(seed):
    """→ list of (track, source_weight, rank) for one seed song. Cached per seed."""
    artist, title = seed.get("artist", ""), seed.get("title", "")
    ck = f"radio:{artist.lower()}|{title.lower()}"
    hit = meta_get(ck, 3 * 86400)
    if hit is not None:
        return [(c[0], c[1], c[2]) for c in hit]
    out = []
    jobs = {}
    if lastfm_key():
        jobs["lf"] = POOL.submit(safe, lastfm, "track.getSimilar", artist=artist, track=title, limit=40, default=None)
    aid = seed.get("artistId") or deezer_artist_id(artist)
    if aid:
        jobs["radio"] = POOL.submit(safe, fetch, f"https://api.deezer.com/artist/{aid}/radio?limit=50", default={})
        jobs["rel"] = POOL.submit(safe, fetch, f"https://api.deezer.com/artist/{aid}/related?limit=12", default={})
    if "lf" in jobs:
        d = jobs["lf"].result()
        pairs = [((t.get("artist") or {}).get("name", ""), t.get("name", ""))
                 for t in ((d or {}).get("similartracks") or {}).get("track", [])]
        for i, t in enumerate(resolve_many(pairs, 30)):
            out.append((t, 1.0, i))                       # listening-data similarity (strongest signal)
    if "radio" in jobs:
        for i, t in enumerate((jobs["radio"].result() or {}).get("data", [])):
            if t.get("readable", True):
                out.append((norm_deezer(t), 0.8, i))          # Deezer's own artist radio
    if "rel" in jobs:
        rel = (jobs["rel"].result() or {}).get("data", [])[:12]
        tops = list(POOL.map(lambda a: safe(fetch, f"https://api.deezer.com/artist/{a['id']}/top?limit=5", default={}), rel))
        for ai, tp in enumerate(tops):
            for ti, t in enumerate((tp or {}).get("data", [])):
                out.append((norm_deezer(t), 0.6 / (1 + ai * 0.08), ti * 3 + ai))   # related artists' best songs
    meta_put(ck, [list(c) for c in out])
    return out


def radio(seeds, history, library_artists, skipped_artists, n=20):
    seeds = [s for s in seeds if s.get("artist")][:4]
    if not seeds:
        return {"tracks": [], "via": []}
    seed_w = [1.0, 0.7, 0.5, 0.35]
    hist_keys = {h.get("key") for h in history}
    hist_pairs = {(h.get("artist", "").lower(), base_title(h.get("title"))) for h in history}
    seed_bases = {base_title(s.get("title")) for s in seeds}
    seed_versions = set().union(*[version_tags(s.get("title")) for s in seeds])
    lib = {a.lower() for a in library_artists}
    skipped = {a.lower() for a in skipped_artists}
    pool = {}
    for w, cands in zip(seed_w, SEEDS.map(lambda s: safe(radio_candidates, s, default=[]), seeds)):
        for t, sw, rank in cands:
            if not t or not t.get("key") or not t.get("title"):
                continue
            k = t["key"]
            if k in hist_keys:
                continue
            bt, ar = base_title(t["title"]), t["artist"].lower()
            if not bt or (ar, bt) in hist_pairs or bt in seed_bases:
                continue                                   # already heard, or the same song again (covers, versions)
            if version_tags(t["title"]) - seed_versions:
                continue                                   # remixes / live / sped-up etc. unless you were already on one
            e = pool.setdefault(k, {"t": t, "score": 0.0, "hits": 0})
            e["score"] += w * sw / (1 + rank / 8)
            e["hits"] += 1
    best_by_song = {}
    for e in pool.values():
        t = e["t"]
        pop = min(1.0, (t.get("rank") or 0) / 900000)
        e["score"] *= (0.85 + 0.3 * pop) * (1 + 0.15 * min(e["hits"] - 1, 3))   # consensus across seeds/sources
        if t["artist"].lower() in lib:
            e["score"] *= 1.1                              # a little familiarity
        if t["artist"].lower() in skipped:
            e["score"] *= 0.3                              # you skipped this artist recently
        sk = (t["artist"].lower(), base_title(t["title"]))
        if sk not in best_by_song or e["score"] > best_by_song[sk]["score"]:
            best_by_song[sk] = e
    ranked = sorted(best_by_song.values(), key=lambda e: -e["score"])
    recent_artists = [h.get("artist", "").lower() for h in history[-3:]]
    picks, counts = [], {}
    explore = [e for e in ranked[8:40] if e["t"]["artist"].lower() not in lib]
    i = 0
    while len(picks) < n and (ranked or explore):
        # every 4th slot is an exploration pick: a lower-ranked artist you don't have yet
        src = explore if (i % 4 == 3 and explore) else ranked
        for idx, e in enumerate(src):
            a = e["t"]["artist"].lower()
            last = recent_artists + [p["artist"].lower() for p in picks]
            if a in last[-3:] or counts.get(a, 0) >= 2:
                continue                                   # keep artists spread out
            picks.append(e["t"])
            counts[a] = counts.get(a, 0) + 1
            src.pop(idx)
            for other in (ranked, explore):
                if e in other:
                    other.remove(e)
            break
        else:
            if src is explore:
                explore = []
            else:
                # artist rules too strict for what's left: relax them
                if ranked:
                    picks.append(ranked.pop(0)["t"])
        i += 1
    return {"tracks": picks, "via": ["similar to " + ", ".join(s.get("title", "") for s in seeds[:2])]}


def lyrics(artist, title, album="", duration=0):
    ck = f"lyr4:{artist.lower()}|{title.lower()}|{int(duration or 0) // 4}"
    hit = meta_get(ck, 30 * 86400)
    if hit is not None:
        return hit
    hdr = {"Lrclib-Client": UA}
    params = {"artist_name": artist, "track_name": title}
    if album:
        params["album_name"] = album
    if duration:
        params["duration"] = int(duration)
    d = safe(fetch, "https://lrclib.net/api/get?" + urllib.parse.urlencode(params), headers=hdr, default=None)
    if not d or not (d.get("plainLyrics") or d.get("syncedLyrics")):
        # the exact lookup failed (it needs the duration within 2 s): search, but prefer the same version.
        # Timestamps from a live / extended / re-recorded version are offset from this recording.
        lst = safe(fetch, "https://lrclib.net/api/search?" + urllib.parse.urlencode(
            {"artist_name": artist, "track_name": title}), headers=hdr, default=[]) or []
        far = lambda x: abs(float(x.get("duration") or 0) - float(duration or 0)) if duration and x.get("duration") else 99.0
        lst = sorted([x for x in lst if x.get("syncedLyrics") or x.get("plainLyrics")], key=lambda x: (far(x), not x.get("syncedLyrics")))
        d = next((x for x in lst if x.get("syncedLyrics") and far(x) <= 6), None) or (lst[0] if lst else None)
        if d and d.get("syncedLyrics") and far(d) > 6:
            d = dict(d, syncedLyrics="")          # keep the words, drop timings from another version
    out = {"plain": (d or {}).get("plainLyrics") or "", "synced": (d or {}).get("syncedLyrics") or "",
           "instrumental": bool((d or {}).get("instrumental")),
           "duration": float((d or {}).get("duration") or 0)}      # the version LRCLIB's timings belong to
    meta_put(ck, out)
    return out


def fresh_track(src, tid):
    if src == "dz":
        return norm_deezer(fetch(f"https://api.deezer.com/track/{int(tid)}"))
    ITUNES_RATE.wait()
    r = fetch(f"https://itunes.apple.com/lookup?id={int(tid)}&entity=song").get("results", [])
    return norm_itunes(r[0]) if r else None


# ----------------------------------------------------------------------------- media cache
def media_path(url, key=None):
    h = hashlib.sha1((key or url).encode()).hexdigest()[:24]
    ext = ".mp3" if ("mp3" in url or "dzcdn" in url and "preview" in url) else (".m4a" if "m4a" in url or "aac" in url else ".jpg")
    return os.path.join(CACHE, h + ext)


def allowed_media(url):
    try:
        p = urllib.parse.urlparse(url)
    except ValueError:
        return False
    host = (p.hostname or "").lower()
    return p.scheme in ("http", "https") and any(host == h or host.endswith("." + h) for h in MEDIA_HOSTS)


def get_media(url, key=None):
    path = media_path(url, key)
    if os.path.exists(path) and os.path.getsize(path) > 0:
        try:
            os.utime(path)          # recency for the cache's least-recently-used eviction
        except OSError:
            pass
        return path
    if not allowed_media(url):
        raise PermissionError("host not allowed")
    body, _ = fetch(url, timeout=20, raw=True)
    tmp = path + ".part"
    with open(tmp, "wb") as f:
        f.write(body)
    os.replace(tmp, path)
    MEDIA_WRITES[0] += 1
    if MEDIA_WRITES[0] % 25 == 0:
        threading.Thread(target=enforce_caps, daemon=True).start()
    return path


MEDIA_WRITES = [0]


# ----------------------------------------------------------------------------- listening memory
# Everything Resonance learns about how you listen stays in two local files:
#   listening.json  per-song and per-artist tallies (what autoplay and Change me read)
#   listening.log   one line per listen, for the recap ("your last 30 days")
LISTEN_FILE = os.path.join(DATA, "listening.json")
LISTEN_LOG = os.path.join(DATA, "listening.log")
LISTEN = read_json(LISTEN_FILE, {"v": 1, "tracks": {}, "artists": {}})
LISTEN_LOCK = threading.Lock()
LISTEN_DIRTY = [False]
OUTCOMES = ("complete", "partial", "skip", "early", "replay")


def record_listen(ev):
    key = str(ev.get("key") or "")[:80]
    if not key:
        return
    o = ev.get("o") if ev.get("o") in OUTCOMES else "partial"
    secs = max(0.0, min(float(ev.get("secs") or 0), 7200.0))
    hour = int(ev.get("hour") or 0) % 24
    now = time.time()
    with LISTEN_LOCK:
        t = LISTEN["tracks"].setdefault(key, {"plays": 0, "completes": 0, "skips": 0, "early": 0, "replays": 0, "secs": 0.0,
                                              "first": now, "last": now, "hours": [0] * 24, "moodSkips": []})
        for f in ("title", "artist", "album", "cover", "src", "id"):
            if ev.get(f):
                t[f] = ev[f] if f == "id" else str(ev[f])[:300]
        if o == "replay":
            t["replays"] += 1
        else:
            t["secs"] = round(t["secs"] + secs, 1)
            if o == "complete" or secs >= 30:
                t["plays"] += 1
                t["hours"][hour] += 1
            if o == "complete":
                t["completes"] += 1
            elif o in ("skip", "early"):
                t["skips"] += 1
                if o == "early":
                    t["early"] += 1
                m = ev.get("mood")     # skipped during Change me: remember the mood it was asked to be
                if isinstance(m, dict) and "v" in m and "e" in m:
                    t["moodSkips"] = (t["moodSkips"] + [[round(float(m["v"]), 2), round(float(m["e"]), 2)]])[-8:]
        t["last"] = now
        a = LISTEN["artists"].setdefault(t.get("artist") or ev.get("artist") or "?", {"plays": 0, "completes": 0, "skips": 0, "hours": [0] * 24})
        if o != "replay":
            if o == "complete" or secs >= 30:
                a["plays"] += 1
                a["hours"][hour] += 1
            if o == "complete":
                a["completes"] += 1
            elif o in ("skip", "early"):
                a["skips"] += 1
        LISTEN_DIRTY[0] = True
        line = {"t": round(now), "k": key, "a": t.get("artist", ""), "ti": t.get("title", ""), "c": t.get("cover", ""),
                "o": o, "s": round(secs), "h": hour}
        with open(LISTEN_LOG, "a", encoding="utf-8") as f:
            f.write(json.dumps(line, ensure_ascii=False) + "\n")


def listen_flusher():
    while True:
        time.sleep(4)
        if LISTEN_DIRTY[0]:
            with LISTEN_LOCK:
                LISTEN_DIRTY[0] = False
                snap = json.loads(json.dumps(LISTEN))
            write_json(LISTEN_FILE, snap)


threading.Thread(target=listen_flusher, daemon=True).start()


def taste_summary():
    """Compact view for the page: enough to rank autoplay, steer Change me and wear the records."""
    with LISTEN_LOCK:
        tracks = sorted(LISTEN["tracks"].items(), key=lambda kv: -kv[1].get("last", 0))[:4000]
        return {
            "tracks": {k: [v["plays"], v["completes"], v["skips"], v["early"], v["replays"], round(v.get("last", 0)), v.get("moodSkips") or []]
                       for k, v in tracks},
            "artists": {k: [v["plays"], v["completes"], v["skips"], v["hours"]] for k, v in LISTEN["artists"].items()},
        }


def memory_recap(days=30):
    since = time.time() - days * 86400 if days else 0
    lines = []
    try:
        with open(LISTEN_LOG, encoding="utf-8") as f:
            for ln in f:
                try:
                    e = json.loads(ln)
                except ValueError:
                    continue
                if e.get("t", 0) >= since:
                    lines.append(e)
    except OSError:
        pass
    listens = [e for e in lines if e.get("o") != "replay"]
    secs = sum(e.get("s", 0) for e in listens)
    hours = [0] * 24
    songs, artists, skipped = {}, {}, {}
    day_set = set()
    for e in listens:
        played = e.get("o") == "complete" or e.get("s", 0) >= 30
        day_set.add(time.strftime("%Y-%m-%d", time.localtime(e["t"])))
        if played:
            hours[e.get("h", 0) % 24] += 1
            s = songs.setdefault(e["k"], {"key": e["k"], "title": e.get("ti", ""), "artist": e.get("a", ""), "cover": e.get("c", ""), "n": 0})
            s["n"] += 1
            artists[e.get("a", "")] = artists.get(e.get("a", ""), 0) + 1
        if e.get("o") in ("skip", "early"):
            k = skipped.setdefault(e["k"], {"key": e["k"], "title": e.get("ti", ""), "artist": e.get("a", ""), "cover": e.get("c", ""), "n": 0})
            k["n"] += 1
    # longest run of consecutive days with music
    days_sorted = sorted(day_set)
    streak = best = 0
    prev = None
    for d in days_sorted:
        cur = time.mktime(time.strptime(d, "%Y-%m-%d"))
        streak = streak + 1 if prev is not None and abs(cur - prev - 86400) < 7200 else 1
        best = max(best, streak)
        prev = cur
    with LISTEN_LOCK:
        worn = sorted(({"key": k, "title": v.get("title", ""), "artist": v.get("artist", ""), "cover": v.get("cover", ""), "n": v["plays"]}
                       for k, v in LISTEN["tracks"].items() if v["plays"] >= 5), key=lambda x: -x["n"])[:12]
        since_first = min((v.get("first", time.time()) for v in LISTEN["tracks"].values()), default=time.time())
    return {"days": days, "listens": len(listens), "minutes": round(secs / 60), "songs": len(songs), "artists": len(artists),
            "activeDays": len(day_set), "streak": best, "hours": hours,
            "topSongs": sorted(songs.values(), key=lambda x: -x["n"])[:12],
            "topArtists": [{"name": a, "n": n} for a, n in sorted(artists.items(), key=lambda kv: -kv[1])[:10] if a],
            "skipped": sorted(skipped.values(), key=lambda x: -x["n"])[:6], "worn": worn, "since": round(since_first)}


def forget_listening(key=None):
    with LISTEN_LOCK:
        if key:
            LISTEN["tracks"].pop(key, None)
            try:
                with open(LISTEN_LOG, encoding="utf-8") as f:
                    keep = [ln for ln in f if f'"k": "{key}"' not in ln]
                with open(LISTEN_LOG, "w", encoding="utf-8") as f:
                    f.writelines(keep)
            except OSError:
                pass
        else:
            LISTEN["tracks"].clear()
            LISTEN["artists"].clear()
            try:
                os.remove(LISTEN_LOG)
            except OSError:
                pass
        LISTEN_DIRTY[0] = True


# ----------------------------------------------------------------------------- liner notes
# The back of the sleeve: who wrote it, who played on it, who produced it, what it samples and
# who sampled it. Deezer gives the ISRC (the recording's barcode), MusicBrainz the credits.
def _mb(path):
    for attempt in range(3):       # MusicBrainz answers 503 when it's busy or we're a little too quick
        MB_RATE.wait()
        try:
            return fetch(f"https://musicbrainz.org/ws/2/{path}{'&' if '?' in path else '?'}fmt=json", timeout=15)
        except urllib.error.HTTPError as e:
            if e.code != 503 or attempt == 2:
                raise
            time.sleep(1.5 + attempt)


ROLE_NAMES = {"producer": "Produced by", "mix": "Mixed by", "engineer": "Engineered by", "recording": "Recorded by",
              "mastering": "Mastered by", "vocal": "Vocals", "instrument": "Instruments", "performer": "Performed by",
              "conductor": "Conductor", "orchestra": "Orchestra", "arranger": "Arranged by", "programming": "Programming",
              "composer": "Composed by", "lyricist": "Lyrics by", "writer": "Written by", "librettist": "Libretto by"}


def liner_notes(src, tid, artist, title):
    ck = f"liner2:{src}:{tid}"
    hit = meta_get(ck, 30 * 86400)
    if hit is not None:
        return hit
    out = {"credits": [], "samples": [], "sampledBy": [], "released": "", "label": "", "isrc": "", "cover": False,
           "covers": "", "mbid": "", "sources": []}
    isrc = ""
    try:
        if src == "dz":
            d = fetch(f"https://api.deezer.com/track/{int(tid)}")
            isrc = d.get("isrc") or ""
            out["released"] = d.get("release_date") or ""
            contrib = [c.get("name") for c in d.get("contributors") or [] if c.get("name")]
            if len(contrib) > 1:
                out["credits"].append({"role": "Artists", "names": contrib})
            alb = (d.get("album") or {}).get("id")
            if alb:
                a = fetch(f"https://api.deezer.com/album/{int(alb)}")
                out["label"] = a.get("label") or ""
            out["sources"].append("Deezer")
        elif src == "it":
            ITUNES_RATE.wait()
            r = fetch(f"https://itunes.apple.com/lookup?id={int(tid)}").get("results", [])
            if r:
                out["released"] = (r[0].get("releaseDate") or "")[:10]
            out["sources"].append("Apple")
    except Exception:  # noqa: BLE001
        pass
    out["isrc"] = isrc
    rec = None
    try:
        if isrc:
            r = _mb(f"isrc/{urllib.parse.quote(isrc)}?inc=artist-credits")
            recs = r.get("recordings") or []
            rec = recs[0] if recs else None
        if not rec:
            q = f'recording:"{title}" AND artist:"{artist}"'
            r = _mb(f"recording?query={urllib.parse.quote(q)}&limit=3")
            recs = [x for x in r.get("recordings") or [] if (x.get("score") or 0) >= 90]
            rec = recs[0] if recs else None
        if rec:
            out["mbid"] = rec["id"]
            d = _mb(f"recording/{rec['id']}?inc=artist-rels+work-rels+recording-rels+artist-credits")
            out["released"] = out["released"] or d.get("first-release-date") or ""
            roles = {}
            work_ids = []
            for rel in d.get("relations") or []:
                tt = rel.get("type", "")
                if rel.get("target-type") == "artist" and tt in ROLE_NAMES:
                    label = ROLE_NAMES[tt]
                    attrs = [x for x in rel.get("attributes") or [] if x not in ("additional", "guest", "co")]
                    if tt in ("instrument", "vocal") and attrs:
                        label = ", ".join(a[:1].upper() + a[1:] for a in attrs[:2])
                    nm = (rel.get("artist") or {}).get("name")
                    if nm and nm not in roles.setdefault(label, []):
                        roles[label].append(nm)
                elif rel.get("target-type") == "work" and tt == "performance":
                    work_ids.append((rel.get("work") or {}).get("id"))
                    if "cover" in (rel.get("attributes") or []):
                        out["cover"] = True
                elif rel.get("target-type") == "recording" and tt == "samples material":
                    r2 = rel.get("recording") or {}
                    ac = "".join((c.get("name", "") + c.get("joinphrase", "")) for c in r2.get("artist-credit") or [])
                    item = {"title": r2.get("title", ""), "artist": ac}
                    (out["samples"] if rel.get("direction") == "forward" else out["sampledBy"]).append(item)
            for wid in [w for w in work_ids if w][:1]:
                w = _mb(f"work/{wid}?inc=artist-rels")
                for rel in w.get("relations") or []:
                    tt = rel.get("type", "")
                    if rel.get("target-type") == "artist" and tt in ("composer", "lyricist", "writer", "librettist", "arranger"):
                        nm = (rel.get("artist") or {}).get("name")
                        if nm and nm not in roles.setdefault(ROLE_NAMES[tt], []):
                            roles[ROLE_NAMES[tt]].append(nm)
            order = ["Written by", "Composed by", "Lyrics by", "Produced by", "Arranged by", "Vocals", "Performed by"]
            for label in sorted(roles, key=lambda x: order.index(x) if x in order else 99):
                out["credits"].append({"role": label, "names": roles[label][:8]})
            out["samples"], out["sampledBy"] = out["samples"][:8], out["sampledBy"][:8]
            out["sources"].append("MusicBrainz")
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)[:120]
    if "error" not in out:
        meta_put(ck, out)
    return out


# ----------------------------------------------------------------------------- full tracks (YouTube via yt-dlp)
YT = {"state": "checking", "msg": "", "version": "", "runtime": "", "runtime_path": "", "ffmpeg": "" if IOS else (shutil.which("ffmpeg") or "")}
YTDLP = [None]
FULL_INDEX = read_json(FULL_IDX, {})
JOBS = {}
JOBS_LOCK = threading.Lock()
FG_SEM = threading.Semaphore(2)   # songs you're listening to right now
BG_SEM = threading.Semaphore(1)   # prefetch / playlist downloads


def _pip_install(pkgs):
    base = [sys.executable, "-m", "pip", "install", "--upgrade", "--disable-pip-version-check", "-q"]
    for extra in ([], ["--user"], ["--user", "--break-system-packages"]):
        r = subprocess.run(base + extra + pkgs, capture_output=True, text=True)
        if r.returncode == 0:
            return True, ""
        last = (r.stderr or r.stdout).strip().splitlines()[-1:] or ["pip failed"]
    return False, last[0]


def _find_runtime():
    try:
        import deno  # pip package that ships the Deno binary
        p = deno.find_deno_bin()
        if p and os.path.exists(p):
            return "deno", p
    except Exception:  # noqa: BLE001
        pass
    for name, exe in (("deno", "deno"), ("node", "node"), ("bun", "bun"), ("quickjs", "qjs")):
        p = shutil.which(exe)
        if p:
            return name, p
    return "", ""


def _ios_pylib_first():
    """A yt-dlp downloaded by the in-app updater wins over the copy bundled in the app."""
    if os.path.isdir(os.path.join(PYLIB, "yt_dlp")) and PYLIB not in sys.path:
        sys.path.insert(0, PYLIB)


def _ios_update_ytdlp():
    """pip can't run on iOS, but yt-dlp and its solver scripts are pure Python wheels (zip files).
    Fetch the newest ones from PyPI and unpack them into DATA/pylib. Used on the next launch."""
    import zipfile
    import io
    tmp = PYLIB + ".new"
    shutil.rmtree(tmp, ignore_errors=True)
    os.makedirs(tmp, exist_ok=True)
    versions = {}
    for pkg in ("yt-dlp", "yt-dlp-ejs"):
        meta = fetch(f"https://pypi.org/pypi/{pkg}/json", timeout=20)
        whl = next(u for u in meta["urls"] if u["filename"].endswith("-py3-none-any.whl"))
        req = urllib.request.Request(whl["url"], headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=60, context=SSL_CTX) as r:
            data = r.read()
        if hashlib.sha256(data).hexdigest() != whl["digests"]["sha256"]:
            raise RuntimeError(f"{pkg} download was corrupted")
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            for n in z.namelist():
                if ".dist-info/" in n or n.startswith(("../", "/")):
                    continue
                z.extract(n, tmp)
        versions[pkg] = meta["info"]["version"]
    # the JavaScriptCore solver plugs into yt-dlp's EJS provider; refuse a version that moved it
    if not os.path.exists(os.path.join(tmp, "yt_dlp", "extractor", "youtube", "jsc", "_builtin", "ejs.py")):
        shutil.rmtree(tmp, ignore_errors=True)
        raise RuntimeError("this yt-dlp version changed its JavaScript solver; keeping the current one")
    shutil.rmtree(PYLIB, ignore_errors=True)
    os.replace(tmp, PYLIB)
    return versions


def yt_setup(autoinstall=True, force_update=False):
    if IOS:
        return _yt_setup_ios(autoinstall, force_update)
    try:
        cfg = read_json(CFG_FILE, {})
        stale = time.time() - cfg.get("yt_updated", 0) > 3 * 86400
        try:
            if force_update:
                raise ImportError
            import yt_dlp  # noqa: F401
            have = True
            already = True
        except ImportError:
            have = False
            already = False
        if (not have or force_update or stale) and autoinstall:
            YT["state"] = "installing"
            YT["msg"] = "installing yt-dlp + Deno (one time)…" if not have else "updating yt-dlp…"
            print(f"  ⇣ {YT['msg']}")
            ok, err = _pip_install(["yt-dlp[default]", "deno"])
            if ok:
                cfg = read_json(CFG_FILE, {})
                cfg["yt_updated"] = time.time()
                write_json(CFG_FILE, cfg)
            elif not have:
                YT.update(state="missing", msg=f"pip install failed: {err}")
                print(f"  ! {YT['msg']}")
                return
        usp = site.getusersitepackages()
        if usp not in sys.path:
            sys.path.append(usp)
        importlib.invalidate_caches()
        # Import once per process. yt-dlp patches urllib3 on import, so re-importing it in the same
        # process double-wraps that patch and breaks its HTTP handler. After an in-place update
        # the new version takes effect on the next launch.
        already = "yt_dlp" in sys.modules
        import yt_dlp
        if already and force_update:
            YT["msg"] = "yt-dlp updated. Restart Resonance to use the new version."
        YTDLP[0] = yt_dlp
        YT["version"] = yt_dlp.version.__version__
        YT["runtime"], YT["runtime_path"] = _find_runtime()
        YT["state"] = "ready"
        if not YT["runtime"]:
            YT["msg"] = "no JavaScript runtime found — YouTube downloads may fail"
        elif not (already and force_update):
            YT["msg"] = ""
        print(f"  ✓ yt-dlp {YT['version']} · JS runtime: {YT['runtime'] or 'none'} · ffmpeg: {'yes' if YT['ffmpeg'] else 'no'}")
    except Exception as e:  # noqa: BLE001
        YT.update(state="missing", msg=str(e))
        print(f"  ! yt-dlp unavailable: {e}")


def _yt_setup_ios(autoinstall=True, force_update=False):
    try:
        cfg = read_json(CFG_FILE, {})
        stale = time.time() - cfg.get("yt_updated", 0) > 3 * 86400
        _ios_pylib_first()
        already = "yt_dlp" in sys.modules
        import yt_dlp
        import resonance_jsc
        YTDLP[0] = yt_dlp
        YT["version"] = yt_dlp.version.__version__
        YT["runtime"] = "javascriptcore" if resonance_jsc.available() else ""
        YT["state"] = "ready"
        YT["msg"] = "" if YT["runtime"] else "JavaScriptCore bridge missing — YouTube downloads may fail"
        print(f"  ✓ yt-dlp {YT['version']} · JS: {YT['runtime'] or 'none'} · iOS")
        if (force_update or (stale and autoinstall)):
            if force_update:
                YT["msg"] = "updating yt-dlp…"
            try:
                v = _ios_update_ytdlp()
                cfg = read_json(CFG_FILE, {})
                cfg["yt_updated"] = time.time()
                write_json(CFG_FILE, cfg)
                newer = v.get("yt-dlp") != YT["version"]
                if force_update or newer:
                    YT["msg"] = (f"yt-dlp {v.get('yt-dlp')} downloaded. Close and reopen Resonance to use it."
                                 if newer else "yt-dlp is up to date.")
            except Exception as e:  # noqa: BLE001
                if force_update:
                    YT["msg"] = f"update failed: {e}"
        del already
    except Exception as e:  # noqa: BLE001
        YT.update(state="missing", msg=str(e))
        print(f"  ! yt-dlp unavailable: {e}")


def ydl_opts(**extra):
    o = {"quiet": True, "no_warnings": True, "noprogress": True, "noplaylist": True, "retries": 3,
         "fragment_retries": 3, "socket_timeout": 20, "concurrent_fragment_downloads": 4}
    if YT["runtime"] and YT["runtime"] != "javascriptcore":
        o["js_runtimes"] = {YT["runtime"]: {"path": YT["runtime_path"]}}
    if YT["ffmpeg"]:
        o["ffmpeg_location"] = YT["ffmpeg"]
    cb = None if IOS else read_json(CFG_FILE, {}).get("cookies_browser")
    if cb:
        o["cookiesfrombrowser"] = (cb, None, None, None)
    o.update(extra)
    return o


BAD_WORDS = ["live", "cover", "karaoke", "instrumental", "remix", "sped up", "slowed", "reverb", "8d", "nightcore",
             "bass boosted", "1 hour", "10 hours", "loop", "reaction", "tutorial", "lesson", "piano version",
             "acoustic", "mashup", "extended", "fan made", "fanmade", "teaser", "trailer", "shorts", "cuplikan",
             "hz", "lofi", "lo-fi", "chipmunk", "minecraft", "fortnite", "gta", "roblox", "concert", "session",
             "behind the scenes", "interview", "demo", "rehearsal", "with lyrics on screen"]


def _words(x):
    return [w for w in re.split(r"[^\w]+", (x or "").lower()) if w]


def score_video(e, artist, title, duration):
    t = (e.get("title") or "").lower()
    ch = (e.get("channel") or e.get("uploader") or "").lower()
    d = e.get("duration") or 0
    want = title.lower()
    s = 0.0
    if duration and d:
        diff = abs(d - duration)
        s -= diff * 3
        if diff > 25:
            s -= 400
    elif not d:
        s -= 60
    tw = [w for w in _words(re.sub(r"\(.*?\)|\[.*?\]", "", title)) if len(w) > 1]
    if tw:
        s += 40 * sum(w in t for w in tw) / len(tw)
    aw = _words(artist)
    squash = lambda x: re.sub(r"[^a-z0-9]", "", x)
    if aw and all(w in t for w in aw):
        s += 12
    if aw and (squash(artist.lower()) in squash(ch) or all(w in ch for w in aw)):
        s += 45          # uploaded by the artist (official channel, VEVO or "Artist - Topic")
    if ch.endswith(" - topic"):
        s += 34          # YouTube's auto-generated album audio: exact studio cut
    if "official audio" in t:
        s += 26
    if "official video" in t or "official music video" in t or "music video" in t:
        s += 18
    if "lyric" in t:
        s -= 4
    for b in BAD_WORDS:
        if re.search(r"(?<![a-z])" + re.escape(b) + r"(?![a-z])", t) and b not in want:
            s -= 70
    return round(s, 1)


def _yt_search(query, n):
    yd = YTDLP[0]
    with yd.YoutubeDL(ydl_opts(skip_download=True, extract_flat="in_playlist")) as y:
        r = y.extract_info(f"ytsearch{n}:{query}", download=False)
    return [e for e in (r or {}).get("entries", []) or [] if e and e.get("id")]


def yt_candidates(artist, title, duration, n=10):
    queries = [f"{artist} - {title}", f"{artist} {title} official audio"]
    results = list(POOL.map(lambda qq: safe(_yt_search, qq, n, default=[]), queries))
    seen, out = set(), []
    for e in (x for r in results for x in r):
        if e["id"] in seen:
            continue
        seen.add(e["id"])
        out.append({"id": e["id"], "title": e.get("title") or "", "channel": e.get("channel") or e.get("uploader") or "",
                    "duration": e.get("duration") or 0, "score": score_video(e, artist, title, duration)})
    out.sort(key=lambda c: -c["score"])
    return out


def _strip_video(path):
    """Container still has a picture track → keep only the audio (no re-encode when possible)."""
    if not YT["ffmpeg"]:
        return path
    out = os.path.splitext(path)[0] + ".audio.m4a"
    for codec in (["-c:a", "copy"], ["-c:a", "aac", "-b:a", "192k"]):
        r = subprocess.run([YT["ffmpeg"], "-y", "-loglevel", "error", "-i", path, "-vn", "-map", "0:a:0", *codec, out],
                           capture_output=True)
        if r.returncode == 0 and os.path.exists(out) and os.path.getsize(out) > 0:
            try:
                os.remove(path)
            except OSError:
                pass
            return out
    return path


def _public(j):
    return {k: v for k, v in j.items() if k not in ("thread", "preempt", "lane")}


def _status_unlocked(key):
    """Caller must hold JOBS_LOCK."""
    j = JOBS.get(key)
    if j and j["state"] != "ready":
        return _public(j)
    ent = FULL_INDEX.get(key)
    if ent and os.path.exists(os.path.join(FULL_DIR, ent["file"])):
        return {"state": "ready", "pct": 100, "video": ent.get("video"), "candidates": ent.get("candidates", []),
                "stripped": ent.get("stripped", False), "rev": ent["file"]}
    if YT["state"] in ("checking", "installing"):
        return {"state": "setup", "msg": YT["msg"] or "preparing yt-dlp…"}
    if YT["state"] != "ready":
        return {"state": "unavailable", "msg": YT["msg"]}
    return {"state": "none"}


def full_status(key):
    with JOBS_LOCK:
        return _status_unlocked(key)


def full_start(key, artist, title, duration, video_id=None, background=False):
    if YT["state"] in ("checking", "installing"):
        return {"state": "setup", "msg": YT["msg"] or "preparing yt-dlp…"}
    if YT["state"] != "ready":
        return {"state": "unavailable", "msg": YT["msg"]}
    with JOBS_LOCK:
        if not background:
            # whatever was "now playing" before isn't anymore: give its fast lane to this song
            for k2, j2 in JOBS.items():
                if k2 != key and j2["state"] not in ("ready", "error"):
                    j2["fg"] = False
                    if j2.get("lane"):            # running in either lane: pause it until this one is done
                        j2["preempt"] = True
        j = JOBS.get(key)
        if j and j["state"] not in ("ready", "error"):
            if not background:
                j["fg"] = True
                j["preempt"] = False
            return _public(j)
        ent = FULL_INDEX.get(key)
        if not video_id and ent and os.path.exists(os.path.join(FULL_DIR, ent["file"])):
            return _status_unlocked(key)
        j = {"state": "queued", "pct": 0, "msg": "", "video": None, "candidates": [], "fg": not background}
        JOBS[key] = j
    threading.Thread(target=_run_job, args=(key, j, artist, title, float(duration or 0), video_id), daemon=True).start()
    return _public(j)


class Preempted(Exception):
    pass


def _fg_wanted():
    with JOBS_LOCK:
        return any(j2.get("fg") and j2["state"] not in ("ready", "error") for j2 in JOBS.values())


def _acquire_slot(j):
    """Foreground (now playing) jobs get their own lane. Background work (prefetch, playlist songs,
    songs you skipped past) waits while any foreground download is active, so it never competes
    with the song you're listening to for bandwidth."""
    while True:
        if j["fg"] and FG_SEM.acquire(blocking=False):
            return FG_SEM
        if not j["fg"] and not _fg_wanted() and BG_SEM.acquire(blocking=False):
            return BG_SEM
        time.sleep(0.15)


def _download(pick, key, j):
    base = hashlib.sha1(f"{key}|{pick['id']}".encode()).hexdigest()[:20]

    def hook(d):
        if j.get("preempt") or (not j.get("fg") and _fg_wanted()):
            raise Preempted()
        if d.get("status") == "downloading":
            tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            if tot:
                j["pct"] = round(100 * (d.get("downloaded_bytes") or 0) / tot, 1)

    # YouTube serves audio and picture as separate streams, so asking for the audio stream
    # is the visuals-stripped soundtrack straight from the source. Only if a video has no
    # separate audio stream do we fetch the combined file and strip the picture with ffmpeg.
    # (iOS plays audio with AVFoundation, which can't open WebM/Opus, so it only takes AAC/M4A)
    fmt = ("bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]" if IOS else
           "bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]/bestaudio" + ("/best[height<=480]/best" if YT["ffmpeg"] else ""))
    with YTDLP[0].YoutubeDL(ydl_opts(format=fmt, outtmpl=os.path.join(FULL_DIR, base + ".%(ext)s"),
                                     progress_hooks=[hook])) as y:
        info = y.extract_info(f"https://www.youtube.com/watch?v={pick['id']}", download=True)
        path = ((info.get("requested_downloads") or [{}])[0].get("filepath")) or y.prepare_filename(info)
    return path, info


def _run_job(key, j, artist, title, duration, video_id):
    cands = None
    while True:
        sem = _acquire_slot(j)
        j["lane"] = "fg" if sem is FG_SEM else "bg"
        if j["lane"] == "fg" and not j.get("fg"):
            j["preempt"] = True
        try:
            j["state"] = "searching"
            if cands is None:
                cands = yt_candidates(artist, title, duration)
                j["candidates"] = cands[:8]
            if j.get("preempt") or (not j.get("fg") and _fg_wanted()):
                raise Preempted()
            pick = next((c for c in cands if c["id"] == video_id), None) if video_id else (cands[0] if cands else None)
            if video_id and not pick:
                pick = {"id": video_id, "title": video_id, "channel": "", "duration": 0, "score": 0}
            if not pick:
                raise RuntimeError("no YouTube match")
            order = [pick] + ([] if video_id else [c for c in cands[1:3] if c["score"] > pick["score"] - 60])
            path = info = None
            last_err = None
            for pick in order:
                j["video"] = pick
                j["state"] = "downloading"
                j["pct"] = 0
                try:
                    path, info = _download(pick, key, j)
                    break
                except Exception as e:  # noqa: BLE001
                    if j.get("preempt"):
                        raise Preempted() from e
                    last_err = e
                    if "confirm you" in str(e) and "bot" in str(e):
                        raise       # account/IP-level block: another video won't help
            if not info:
                raise last_err or RuntimeError("download failed")
            stripped = False
            if (info.get("vcodec") or "none") != "none":
                j["state"] = "stripping"
                path = _strip_video(path)
                stripped = True
            if not os.path.exists(path):
                raise RuntimeError("download produced no file")
            with JOBS_LOCK:
                old = FULL_INDEX.get(key)
                if old and old.get("file") != os.path.basename(path):
                    try:
                        os.remove(os.path.join(FULL_DIR, old["file"]))
                    except OSError:
                        pass
                FULL_INDEX[key] = {"file": os.path.basename(path), "video": pick, "candidates": j["candidates"],
                                   "stripped": stripped, "t": time.time(), "used": time.time(), "artist": artist,
                                   "title": title, "size": os.path.getsize(path)}
                write_json(FULL_IDX, FULL_INDEX)
            j["pct"] = 100
            j["state"] = "ready"
            threading.Thread(target=enforce_caps, daemon=True).start()
            return
        except Preempted:
            # bumped by a song you started more recently: requeue in the background lane
            # (yt-dlp keeps the .part file, so the download resumes where it stopped)
            j.update(state="queued", fg=False, preempt=False, pct=0)
            continue
        except Exception as e:  # noqa: BLE001
            msg = str(e)
            if "confirm you" in msg and "bot" in msg:
                msg = "YouTube asked for a sign-in (bot check). Pick your browser under Settings → cookies."
            elif "403" in msg:
                msg = "YouTube refused the download (403). Try 'Update yt-dlp' or browser cookies in Settings."
            elif "Requested format is not available" in msg:
                msg = "no audio stream available for that video"
            j.update(state="error", msg=re.sub(r"\x1b\[[0-9;]*m", "", msg)[:300])
            sys.stderr.write(f"  ! full track {artist} – {title}: {j['msg']}\n")
            return
        finally:
            j.pop("lane", None)
            sem.release()


def _playlist_keys():
    lib = read_json(LIB_FILE, {}) or {}
    return {t.get("key") for p in lib.get("playlists", []) for t in p.get("tracks", [])}


def _dir_size(d):
    tot = 0
    for f in os.listdir(d):
        try:
            tot += os.path.getsize(os.path.join(d, f))
        except OSError:
            pass
    return tot


CAP_LOCK = threading.Lock()


def enforce_caps():
    """Keep data/full and data/cache under their limits, least-recently-played first.
    Songs in a playlist are evicted only after everything else."""
    if not CAP_LOCK.acquire(blocking=False):
        return
    try:
        cfg = read_json(CFG_FILE, {})
        full_cap = int(cfg.get("full_cap_mb", 3000)) * 1_000_000
        cache_cap = int(cfg.get("cache_cap_mb", 600)) * 1_000_000
        if full_cap > 0:
            with JOBS_LOCK:
                busy = {k for k, j in JOBS.items() if j["state"] not in ("ready", "error")}
                ents = [(k, e) for k, e in FULL_INDEX.items() if k not in busy]
            keep = _playlist_keys()
            ents.sort(key=lambda ke: (ke[0] in keep, ke[1].get("used") or ke[1].get("t") or 0))
            total = _dir_size(FULL_DIR)
            removed = []
            for k, e in ents[:-3] if len(ents) > 3 else []:      # never evict the 3 most recent
                if total <= full_cap:
                    break
                fp = os.path.join(FULL_DIR, e["file"])
                try:
                    sz = os.path.getsize(fp)
                    os.remove(fp)
                    total -= sz
                except OSError:
                    pass
                removed.append(k)
            if removed:
                with JOBS_LOCK:
                    for k in removed:
                        FULL_INDEX.pop(k, None)
                    write_json(FULL_IDX, FULL_INDEX)
                print(f"  ⌫ storage cap: removed {len(removed)} least-recently-played full tracks")
        video_cap = int(cfg.get("video_cap_mb", 5000)) * 1_000_000
        if video_cap > 0:
            with JOBS_LOCK:
                vbusy = {k for k, j in VJOBS.items() if j["state"] not in ("ready", "error", "uncertain")}
                vents = [(k, e) for k, e in VIDEO_INDEX.items() if e.get("file") and k not in vbusy]
            keep = _playlist_keys()
            vents.sort(key=lambda ke: (ke[0] in keep, ke[1].get("used") or ke[1].get("t") or 0))
            total = _dir_size(VIDEO_DIR)
            vremoved = []
            for k, e in vents[:-2] if len(vents) > 2 else []:
                if total <= video_cap:
                    break
                for f in (e.get("file"), e.get("afile")):
                    if f and not (e.get("source") == "import" and f != e.get("file")):
                        fp = os.path.join(VIDEO_DIR, f)
                        try:
                            total -= os.path.getsize(fp)
                            os.remove(fp)
                        except OSError:
                            pass
                vremoved.append(k)
            if vremoved:
                with JOBS_LOCK:
                    for k in vremoved:
                        VIDEO_INDEX.pop(k, None)
                    write_json(VIDEO_IDX, VIDEO_INDEX)
                print(f"  ⌫ video budget: removed {len(vremoved)} least-recently-watched videos")
        if cache_cap > 0:
            files = []
            for f in os.listdir(CACHE):
                fp = os.path.join(CACHE, f)
                try:
                    st = os.stat(fp)
                    files.append((st.st_mtime, st.st_size, fp))
                except OSError:
                    pass
            total = sum(f[1] for f in files)
            for _, sz, fp in sorted(files):
                if total <= cache_cap:
                    break
                try:
                    os.remove(fp)
                    total -= sz
                except OSError:
                    pass
    finally:
        CAP_LOCK.release()


def touch_full(key):
    with JOBS_LOCK:
        e = FULL_INDEX.get(key)
        if e:
            e["used"] = time.time()
            FULL_DIRTY[0] = True


FULL_DIRTY = [False]


# ----------------------------------------------------------------------------- music videos
# Lowest-priority work in the app: a video job only runs while no audio download is active,
# and yields (pauses, resumes later) the moment one starts.
VIDEO_INDEX = read_json(VIDEO_IDX, {})
VJOBS = {}
V_SEM = threading.Semaphore(1)
VIDEO_ALGO = 5          # bump to invalidate cached sync maps when the aligner changes

MV_BAD = ["lyric", "lyrics", "official audio", "audio only", "visualizer", "visualiser", "live", "cover", "reaction",
          "remix", "karaoke", "8d", "sped up", "slowed", "nightcore", "fan made", "fanmade", "teaser", "trailer",
          "behind the scenes", "making of", "dance practice", "tutorial", "lesson", "instrumental", "1 hour",
          "loop", "concert", "acoustic", "reverb", "bass boosted", "edit audio", "fortnite", "minecraft", "roblox",
          "audio", "tour", "world tour", "dvd", "festival", "awards", "vmas", "grammys", "brits", "amas", "snl",
          "performance", "live at", "tiny desk", "unplugged", "session", "rehearsal", "fmv", "amv", "fan video",
          "unofficial", "traducida", "traduzione", "legendado", "subtitulado", "sub español", "letra", "vietsub",
          "speed up", "8k remaster", "4k remaster", "upscaled", "extended", "full album"]


def score_mv(e, artist, title, duration):
    t = (e.get("title") or "").lower()
    ch = (e.get("channel") or e.get("uploader") or "").lower()
    d = e.get("duration") or 0
    want = title.lower()
    sq = lambda x: re.sub(r"[^a-z0-9]", "", x)
    s = 0.0
    tw = [w for w in _words(re.sub(r"\(.*?\)|\[.*?\]", "", title)) if len(w) > 1]
    frac = sum(w in _words(t) for w in tw) / len(tw) if tw else 1
    s += 40 * frac
    if frac < 0.75:
        s -= 80                                   # a different song (even from the right artist)
    aw = _words(artist)
    if aw and all(w in t for w in aw):
        s += 10
    # the artist's own channel: their exact name, optionally with VEVO / "official" / "music" / "TV".
    # A fan channel ("Ariana Grande Chile", "Taylor Swift Updates") contains the name but isn't theirs.
    a_sq, c_sq = sq(artist.lower()), sq(ch.replace(" - topic", ""))
    official_ch = bool(aw and a_sq and (c_sq in {a_sq + x for x in ("", "vevo", "official", "officiel", "music", "tv", "channel")}
                                         or (e.get("channel_is_verified") and c_sq.startswith(a_sq) and len(c_sq) - len(a_sq) <= 8)))
    if official_ch:
        s += 40                                   # posted by the artist / their VEVO
    else:
        s -= 12                                   # third-party upload
    if ch.endswith(" - topic"):
        s -= 90                                   # auto-generated album audio: a still image
    if "official music video" in t or "official video" in t:
        s += 38 if official_ch else 18            # anyone can type "official" into a title
    elif "music video" in t or "(video)" in t or "[video]" in t:
        s += 18
    for b in MV_BAD:
        if re.search(r"(?<![a-z])" + re.escape(b) + r"(?![a-z])", t) and b not in want:
            s -= 55
    if duration and d:
        if d < duration - 10:
            s -= 50                               # shorter than the song: an edit or a teaser
        extra = d - duration
        if extra > 300:
            s -= 60
        else:
            s -= max(0.0, extra - 25) * 0.12      # long intros are normal for music videos; mildly penalized
    elif not d:
        s -= 30
    conf = 1 / (1 + math.exp(-(s - 55) / 11))
    return round(s, 1), round(conf, 3)


def video_candidates(artist, title, duration):
    queries = [f"{artist} - {title} official music video", f"{artist} {title} official video"]
    results = list(POOL.map(lambda qq: safe(_yt_search, qq, 10, default=[]), queries))
    seen, out = set(), []
    for e in (x for r in results for x in r):
        if e["id"] in seen:
            continue
        seen.add(e["id"])
        sc, conf = score_mv(e, artist, title, duration)
        out.append({"id": e["id"], "title": e.get("title") or "", "channel": e.get("channel") or e.get("uploader") or "",
                    "duration": e.get("duration") or 0, "score": sc, "conf": conf})
    out.sort(key=lambda c: -c["score"])
    return out[:10]


def _audio_busy():
    with JOBS_LOCK:
        return any(j["state"] not in ("ready", "error") for j in JOBS.values())


def _v_public(key):
    """Caller must hold JOBS_LOCK."""
    j = VJOBS.get(key)
    ent = VIDEO_INDEX.get(key)
    if j and j["state"] not in ("ready",):
        out = {k: v for k, v in j.items() if k not in ("preempt", "skip", "cancel")}
        if ent and ent.get("file") and j["state"] == "error":
            out["previous"] = True
        return out
    if ent and ent.get("none"):
        return {"state": "none_chosen", "candidates": ent.get("candidates", [])}
    if ent and ent.get("file") and os.path.exists(os.path.join(VIDEO_DIR, ent["file"])):
        fe = FULL_INDEX.get(key) or {}
        return {"state": "ready", "video": ent.get("video"), "candidates": [c for c in ent.get("candidates", []) if c.get("id") not in ent.get("rejected", [])],
                "conf": ent.get("conf"), "rev": ent["file"], "source": ent.get("source", "yt"),
                "sameSource": bool(ent.get("same_source") and fe.get("video", {}).get("id") == (ent.get("video") or {}).get("id")),
                "map": ent.get("map") if (ent.get("map") or {}).get("algo") == VIDEO_ALGO else None,
                "offsetMs": ent.get("offsetMs", 0), "w": ent.get("w"), "h": ent.get("h"), "chosen": bool(ent.get("chosen")),
                "hq": {"pct": HQ["pct"], "target": HQ["target"]} if HQ["key"] == key else None}
    if ent and ent.get("candidates") and not ent.get("file"):
        return {"state": "uncertain", "candidates": [c for c in ent["candidates"] if c.get("id") not in ent.get("rejected", [])]}
    if YT["state"] != "ready":
        return {"state": "unavailable", "msg": YT["msg"] or "yt-dlp not ready"}
    return {"state": "none"}


def video_status(key):
    with JOBS_LOCK:
        return _v_public(key)


def video_start(key, artist, title, duration, video_id=None, force=False):
    cfg = read_json(CFG_FILE, {})
    with JOBS_LOCK:
        ent = VIDEO_INDEX.get(key) or {}
        j = VJOBS.get(key)
        if j and j["state"] not in ("ready", "error"):
            return _v_public(key)
        if not video_id and not force:
            if ent.get("none") or (ent.get("file") and os.path.exists(os.path.join(VIDEO_DIR, ent["file"]))):
                return _v_public(key)
            if ent.get("candidates") and not ent.get("file") and ent.get("t", 0) > time.time() - 7 * 86400:
                return _v_public(key)       # searched recently and nothing was confident enough: wait for you to pick
        if YT["state"] != "ready":
            return {"state": "unavailable", "msg": YT["msg"] or "yt-dlp not ready"}
        if not video_id and not cfg.get("video_auto", True):
            return {"state": "off"}
        j = {"state": "queued", "pct": 0, "msg": "", "video": None, "candidates": ent.get("candidates", []),
             "skip": set(ent.get("rejected", []))}
        VJOBS[key] = j
    threading.Thread(target=_run_vjob, args=(key, j, artist, title, float(duration or 0), video_id), daemon=True).start()
    return video_status(key)


# ----------------------------------------------------------------------------- playlist import
# Brings in playlists from elsewhere (Spotify text, Spotify links, CSV exports): every song is
# matched to a Deezer track (iTunes as a fallback) by title, artists, album, length and version.
IMPORTS = {}
DZ_RATE = RateLimiter(0.11)             # Deezer allows 50 requests per 5 seconds
IMPORT_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="import")
VERSION_TAGS = ["live", "remix", "acoustic", "instrumental", "karaoke", "sped up", "slowed", "demo", "cover",
                "radio edit", "extended", "remaster", "mono", "edit", "version", "mix", "a cappella", "acapella"]


def _clean_title(x):
    x = (x or "").lower()
    x = re.sub(r"\s*[\(\[](feat\.?|ft\.?|with)[^\)\]]*[\)\]]", "", x)      # (feat. X) isn't part of the title
    x = re.sub(r"\s+-\s+(feat\.?|ft\.?).*$", "", x)
    return x


def _tokens(x):
    return [w for w in re.split(r"[^\w']+", x.lower()) if w and w not in ("the", "a", "an", "and", "&")]


def _sim(a, b):
    ta, tb = set(_tokens(a)), set(_tokens(b))
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def _match_score(item, t):
    title, arts, album, dur = item.get("title", ""), item.get("artists") or [], item.get("album", ""), float(item.get("duration") or 0)
    ct, tt = _clean_title(title), _clean_title(t["title"])
    core = lambda x: re.sub(r"\s*[\(\[].*?[\)\]]|\s+-\s+.*$", "", x).strip()
    s = 60 * max(_sim(ct, tt), _sim(core(ct), core(tt)))
    if re.sub(r"\W+", "", core(ct)) == re.sub(r"\W+", "", core(tt)):
        s += 25
    a = t["artist"].lower()
    if arts:
        best = max(_sim(x, a) for x in arts)
        if any(re.sub(r"\W+", "", x.lower()) == re.sub(r"\W+", "", a) for x in arts):
            best = 1
        s += 40 * best - (30 if best < 0.3 else 0)
    if album and t.get("album"):
        s += 10 * _sim(album, t["album"])
    if dur and t.get("duration"):
        d = abs(dur - t["duration"])
        s += 12 if d <= 3 else (-min(30, (d - 3) * 1.2))
    for v in VERSION_TAGS:   # don't swap the studio cut for a live/remix version (or the other way round)
        inn, out = re.search(rf"\b{v}\b", title.lower()), re.search(rf"\b{v}\b", t["title"].lower() + " " + (t.get("album") or "").lower())
        if bool(inn) != bool(out):
            s -= 18
    return s


def match_track(item):
    title, arts = item.get("title", ""), item.get("artists") or []
    a0 = arts[0] if arts else ""
    ct = re.sub(r"\s*[\(\[].*?[\)\]]", "", _clean_title(title)).strip() or title
    seen, cands = set(), []
    queries = [f'artist:"{a0}" track:"{ct}"' if a0 else ct, f"{a0} {ct}".strip()]
    for qq in queries:
        DZ_RATE.wait()
        for t in safe(deezer_search, qq, 10, default=[]) or []:
            if t["key"] not in seen:
                seen.add(t["key"]); cands.append(t)
        if cands and max(_match_score(item, t) for t in cands) > 110:
            break
    if not cands or max(_match_score(item, t) for t in cands) < 70:
        for t in safe(itunes_search, f"{a0} {ct}".strip(), 8, default=[]) or []:
            if t["key"] not in seen and t.get("preview"):
                seen.add(t["key"]); cands.append(t)
    if not cands:
        return {"track": None, "conf": 0, "alts": []}
    ranked = sorted(((_match_score(item, t), t) for t in cands), key=lambda x: -x[0])
    sc, best = ranked[0]
    conf = round(1 / (1 + math.exp(-(sc - 75) / 12)), 3)
    return {"track": best if conf >= 0.4 else None, "conf": conf, "guess": best, "alts": [t for _, t in ranked[1:5]]}


def _next_data(html):
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    return json.loads(m.group(1)) if m else None


def _find(obj, pred):
    stack = [obj]
    while stack:
        o = stack.pop()
        if isinstance(o, dict):
            if pred(o):
                return o
            stack.extend(o.values())
        elif isinstance(o, list):
            stack.extend(o)
    return None


def spotify_embed(kind, sid):
    body, _ = fetch(f"https://open.spotify.com/embed/{kind}/{sid}", raw=True,
                    headers={"User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
                             "Accept": "text/html"})
    return _next_data(body.decode("utf-8", "replace"))


def spotify_track(sid):
    d = spotify_embed("track", sid)
    e = _find(d, lambda o: o.get("type") == "track" and (o.get("name") or o.get("title")))
    if not e:
        return None
    arts = [a.get("name") for a in (e.get("artists") or []) if a.get("name")] or [x.strip() for x in (e.get("subtitle") or "").split(",") if x.strip()]
    dur = e.get("duration") or (e.get("audioPreview") or {}).get("duration") or 0
    return {"title": e.get("name") or e.get("title"), "artists": arts, "duration": dur / 1000 if dur > 1000 else dur}


def spotify_list(kind, sid):
    d = spotify_embed(kind, sid)
    ent = _find(d, lambda o: isinstance(o.get("trackList"), list))
    if not ent:
        return None, []
    items = []
    for t in ent["trackList"]:
        dur = t.get("duration") or 0
        items.append({"title": t.get("title") or t.get("name") or "",
                      "artists": [x.strip() for x in (t.get("subtitle") or "").replace(" ", " ").split(",") if x.strip()],
                      "duration": dur / 1000 if dur > 1000 else dur})
    return ent.get("name") or ent.get("title"), items


def _import_job(jid, payload):
    J = IMPORTS[jid]
    try:
        items = [i for i in (payload.get("items") or []) if i.get("title")]
        links = payload.get("links") or []
        if links:
            J["state"] = "reading Spotify"
            lists = [l for l in links if l[0] in ("playlist", "album")]
            for kind, sid in lists:
                name, its = spotify_list(kind, sid)
                if name and not J.get("name"):
                    J["name"] = name
                items += its
            tids = [sid for kind, sid in links if kind == "track"]
            J["total"] = len(tids)
            got = list(IMPORT_POOL.map(lambda sid: safe(spotify_track, sid), tids))
            items += [g for g in got if g]
            if (lists or tids) and not items:
                raise RuntimeError("Spotify didn't return any songs for that link. Try pasting the songs' text instead.")
        J.update(state="matching", total=len(items), done=0, results=[None] * len(items), log=[])

        def one(ix):
            r = match_track(items[ix])
            r["item"] = items[ix]
            J["results"][ix] = r
            J["log"].append(ix)                   # completion order, so the page can fetch only what's new
            J["done"] += 1
        list(IMPORT_POOL.map(one, range(len(items))))
        J["state"] = "done"
    except Exception as e:  # noqa: BLE001
        J.update(state="error", msg=str(e)[:300])


def import_start(payload):
    jid = uuid.uuid4().hex[:10]
    IMPORTS[jid] = {"state": "starting", "done": 0, "total": 0, "results": [], "name": payload.get("name") or "", "t": time.time()}
    for k in [k for k, v in IMPORTS.items() if time.time() - v["t"] > 3600]:
        IMPORTS.pop(k, None)
    threading.Thread(target=_import_job, args=(jid, payload), daemon=True).start()
    return {"id": jid}


# ----------------------------------------------------------------------------- "Change me" mood pools
# Each mood is a point on a valence (sad→happy) × energy (calm→intense) map, with the words people use
# to title playlists for it. No single user playlist is trustworthy, but agreement is: a song found in
# several different people's "sad songs" playlists reliably sounds sad. Pools are cached for a week.
MOOD_ANCHORS = {
    "sad":        (0.12, 0.25, ["sad songs", "sad hits", "crying songs"]),
    "heartbreak": (0.15, 0.40, ["heartbreak songs", "breakup songs", "sad love songs"]),
    "lonely":     (0.18, 0.28, ["lonely", "alone songs", "lonely nights"]),
    "angry":      (0.18, 0.90, ["angry songs", "rage", "anger"]),
    "anxious":    (0.28, 0.45, ["anxiety songs", "anxious", "overthinking songs"]),
    "tired":      (0.42, 0.14, ["tired", "sleepy songs", "lazy sunday"]),
    "melancholy": (0.30, 0.32, ["melancholy", "rainy day songs", "bittersweet songs"]),
    "mellow":     (0.48, 0.30, ["acoustic chill", "mellow", "chill acoustic"]),
    "calm":       (0.62, 0.15, ["calming songs", "relaxing acoustic", "peaceful songs"]),   # "relaxing songs" playlists are full of rock
    "hopeful":    (0.62, 0.50, ["hopeful songs", "uplifting songs", "healing songs"]),
    "feelgood":   (0.76, 0.62, ["feel good songs", "good vibes", "feel good hits"]),
    "confident":  (0.74, 0.80, ["confidence boost", "main character", "boss songs"]),
    "happy":      (0.86, 0.72, ["happy hits", "happy songs", "songs that make you happy"]),
    "party":      (0.90, 0.90, ["party hits", "pop party", "dance pop hits"]),
    "hyped":      (0.80, 0.97, ["hype songs", "workout hits", "pump up songs"]),
}


def _playlist_tracks(pid):
    d = safe(dzget, f"https://api.deezer.com/playlist/{int(pid)}/tracks?limit=120", default={}) or {}
    return [norm_deezer(t) for t in d.get("data", []) if t.get("readable", True) and t.get("preview")]


def mood_pool(anchor):
    if anchor not in MOOD_ANCHORS:
        return {"error": "unknown mood"}
    ck = f"moodpool2:{anchor}"
    hit = meta_get(ck, 7 * 86400)
    if hit is not None:
        return hit
    v, e, phrases = MOOD_ANCHORS[anchor]
    pls = []
    for ph in phrases:
        DZ_RATE.wait()
        d = safe(dzget, f"https://api.deezer.com/search/playlist?q={q(ph)}&limit=12", default={}) or {}
        # big enough to be someone's real collection, not so big it's "every song I like"
        pls += [p for p in d.get("data", []) if 15 <= (p.get("nb_tracks") or 0) <= 400][:6]
    seen_pl, counts, tracks = set(), {}, {}
    pls = [p for p in pls if not (p["id"] in seen_pl or seen_pl.add(p["id"]))][:16]
    for lst in IMPORT_POOL.map(lambda p: _playlist_tracks(p["id"]), pls):
        for t in {t["key"]: t for t in lst}.values():
            k = (re.sub(r"\W+", "", t["artist"].lower()), _vkey(t["title"]))
            counts[k] = counts.get(k, 0) + 1
            if k not in tracks or (t.get("rank") or 0) > (tracks[k].get("rank") or 0):
                tracks[k] = t
    out = []
    for k, t in tracks.items():
        c, r = counts[k], t.get("rank") or 0
        if c < 2 and r < 400000:           # one person's pick and not a known song: skip
            continue
        if r < 60000 and c < 3:
            continue
        out.append(dict(t, mcount=c, mscore=round(c * 1.6 + math.log(r + 1), 2)))
    out.sort(key=lambda t: -t["mscore"])
    res = {"anchor": anchor, "v": v, "e": e, "tracks": out[:80], "playlists": len(pls)}
    if out:
        meta_put(ck, res)
    return res


class VPreempted(Exception):
    pass


# ----------------------------------------------------------------------------- HQ video upgrade
# The first video download is deliberately small so the picture (and its sync) is ready quickly.
# Once nothing more important needs the connection (no full-track audio job, no first-pass video
# job), the videos you've actually watched are re-fetched at high quality, newest first, and
# swapped in. Same video id → same timeline, so the saved sync map stays valid.
CAPS = {"vp9": True, "av1": False}       # what the player can decode; the page reports this at startup
HQ = {"key": None, "pct": 0, "target": 0, "cancel": False}


def _codec_filter():
    ok = ["avc1"] + (["vp9", "vp09"] if CAPS.get("vp9") else []) + (["av01"] if CAPS.get("av1") else [])
    return "[vcodec~='^(" + "|".join(ok) + ")']"


def _first_pass_busy():
    with JOBS_LOCK:
        return any(j["state"] in ("queued", "searching", "downloading", "downloading audio") for j in VJOBS.values())


def _hq_pick(target):
    now = time.time()
    with JOBS_LOCK:
        cands = [(e.get("used", 0), k) for k, e in VIDEO_INDEX.items()
                 if e.get("source", "yt") == "yt" and e.get("file") and not e.get("none")
                 and (e.get("h") or 0) < target - 8 and e.get("hq_tried") != target
                 and now - e.get("used", 0) < 3 * 86400 and (e.get("video") or {}).get("id")
                 and os.path.exists(os.path.join(VIDEO_DIR, e["file"]))]
    return max(cands)[1] if cands else None


def _hq_loop():
    while True:
        time.sleep(2.5)
        try:
            target = int(read_json(CFG_FILE, {}).get("video_hq", 1080))
            if not target or YT["state"] != "ready" or _audio_busy() or _first_pass_busy():
                continue
            key = _hq_pick(target)
            if key:
                _hq_fetch(key, target)
        except Exception as e:  # noqa: BLE001
            sys.stderr.write(f"  ! hq loop: {e}\n")


def _hq_fetch(key, target):
    with JOBS_LOCK:
        e = dict(VIDEO_INDEX.get(key) or {})
    vid, cur_h = e["video"]["id"], e.get("h") or 0
    HQ.update(key=key, pct=0, target=target, cancel=False)
    base = "v_" + hashlib.sha1(f"{key}|{vid}|hq{target}".encode()).hexdigest()[:18]

    def hook(d):
        if _audio_busy() or _first_pass_busy() or HQ["cancel"]:
            raise VPreempted()
        if d.get("status") == "downloading":
            tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            if tot:
                HQ["pct"] = round(100 * (d.get("downloaded_bytes") or 0) / tot, 1)

    fmt = f"bestvideo[height<={target}][height>{cur_h}]{_codec_filter()}"
    try:
        with YTDLP[0].YoutubeDL(ydl_opts(format=fmt, outtmpl=os.path.join(VIDEO_DIR, base + ".%(ext)s"),
                                         progress_hooks=[hook], format_sort=["res", "fps"])) as y:
            info = y.extract_info(f"https://www.youtube.com/watch?v={vid}", download=True)
            path = ((info.get("requested_downloads") or [{}])[0].get("filepath")) or y.prepare_filename(info)
    except VPreempted:
        for f in os.listdir(VIDEO_DIR):          # partial file; it'll be resumed from scratch later
            if f.startswith(base):
                try:
                    os.remove(os.path.join(VIDEO_DIR, f))
                except OSError:
                    pass
        HQ.update(key=None)
        return
    except Exception as ex:  # noqa: BLE001
        msg = str(ex)
        with JOBS_LOCK:
            if key in VIDEO_INDEX:
                VIDEO_INDEX[key]["hq_tried"] = target      # e.g. no higher resolution exists
                write_json(VIDEO_IDX, VIDEO_INDEX)
        if "requested format" not in msg.lower():
            sys.stderr.write(f"  ! hq video {key}: {re.sub(chr(27) + r'\[[0-9;]*m', '', msg)[:200]}\n")
        HQ.update(key=None)
        return
    with JOBS_LOCK:
        cur = VIDEO_INDEX.get(key)
        if not cur or (cur.get("video") or {}).get("id") != vid:     # replaced meanwhile: discard
            try:
                os.remove(path)
            except OSError:
                pass
        else:
            old = cur.get("file")
            # the first-pass file stays the alignment audio source only if it is the afile itself
            if old and old != os.path.basename(path) and old != cur.get("afile"):
                try:
                    os.remove(os.path.join(VIDEO_DIR, old))
                except OSError:
                    pass
            cur.update(file=os.path.basename(path), w=info.get("width"), h=info.get("height"), hq_tried=target,
                       hq=info.get("height"))
            write_json(VIDEO_IDX, VIDEO_INDEX)
            sys.stderr.write(f"  ✓ video {cur.get('artist', '')} – {cur.get('title', '')} upgraded to {info.get('height')}p\n")
    HQ.update(key=None)
    threading.Thread(target=enforce_caps, daemon=True).start()


def _run_vjob(key, j, artist, title, duration, video_id):
    cfg = read_json(CFG_FILE, {})
    q = int(cfg.get("video_quality", 480))      # quick first pass; the HQ pass upgrades it later
    while True:
        while _audio_busy() or not V_SEM.acquire(blocking=False):
            time.sleep(0.4)
        try:
            j["state"] = "searching"
            cands = j.get("candidates") or []
            if not cands or not video_id:
                cands = video_candidates(artist, title, duration)
                j["candidates"] = cands
            if video_id:
                pick = next((c for c in cands if c["id"] == video_id), None) or {"id": video_id, "title": video_id, "channel": "", "duration": 0, "score": 0, "conf": 1.0}
            else:
                pick = next((c for c in cands if c["id"] not in j.get("skip", ())), None)
                if not pick or pick["conf"] < 0.6:
                    with JOBS_LOCK:
                        e = VIDEO_INDEX.setdefault(key, {})
                        e.update(candidates=cands, t=time.time(), artist=artist, title=title)
                        write_json(VIDEO_IDX, VIDEO_INDEX)
                    j["state"] = "uncertain"
                    return
            j["video"] = pick
            if _audio_busy():
                raise VPreempted()
            base = "v_" + hashlib.sha1(f"{key}|{pick['id']}".encode()).hexdigest()[:18]

            def hook(d):
                if _audio_busy() or j.get("cancel"):
                    raise VPreempted()
                if d.get("status") == "downloading":
                    tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                    if tot:
                        j["pct"] = round(100 * (d.get("downloaded_bytes") or 0) / tot, 1)

            url = f"https://www.youtube.com/watch?v={pick['id']}"
            j["state"] = "downloading"
            # picture only (the song's audio comes from the full track; the video is always muted)
            vfmt = (f"bestvideo[height<={q}][vcodec^=avc1][ext=mp4]/bestvideo[height<={q}]{_codec_filter()}/"
                    f"best[height<={q}]")
            with YTDLP[0].YoutubeDL(ydl_opts(format=vfmt, outtmpl=os.path.join(VIDEO_DIR, base + ".%(ext)s"),
                                             progress_hooks=[hook])) as y:
                info = y.extract_info(url, download=True)
                vpath = ((info.get("requested_downloads") or [{}])[0].get("filepath")) or y.prepare_filename(info)
            # the video's own soundtrack, used only to work out where the song sits in the video
            fe = FULL_INDEX.get(key) or {}
            same = (fe.get("video") or {}).get("id") == pick["id"] and os.path.exists(os.path.join(FULL_DIR, fe.get("file", "")))
            apath = None
            if not same:
                j["state"] = "downloading audio"
                with YTDLP[0].YoutubeDL(ydl_opts(format="bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]" + ("" if IOS else "/bestaudio"), progress_hooks=[hook],
                                                 outtmpl=os.path.join(VIDEO_DIR, base + ".a.%(ext)s"))) as y:
                    ainfo = y.extract_info(url, download=True)
                    apath = ((ainfo.get("requested_downloads") or [{}])[0].get("filepath")) or y.prepare_filename(ainfo)
            with JOBS_LOCK:
                old = VIDEO_INDEX.get(key) or {}
                for f in (old.get("file"), old.get("afile")):
                    if f and f not in (os.path.basename(vpath), os.path.basename(apath or "")):
                        try:
                            os.remove(os.path.join(VIDEO_DIR, f))
                        except OSError:
                            pass
                VIDEO_INDEX[key] = {"file": os.path.basename(vpath), "afile": os.path.basename(apath) if apath else None,
                                    "same_source": same, "video": pick, "candidates": cands, "conf": pick.get("conf"),
                                    "source": "yt", "t": time.time(), "used": time.time(), "artist": artist, "title": title,
                                    "chosen": bool(video_id), "rejected": old.get("rejected", []),
                                    "w": info.get("width"), "h": info.get("height"), "offsetMs": old.get("offsetMs", 0)
                                    if old.get("video", {}).get("id") == pick["id"] else 0}
                write_json(VIDEO_IDX, VIDEO_INDEX)
            j["state"] = "ready"
            threading.Thread(target=enforce_caps, daemon=True).start()
            return
        except VPreempted:
            if j.get("cancel"):
                j["state"] = "error"; j["msg"] = "cancelled"
                return
            j.update(state="queued", pct=0)     # audio needed the connection; resume afterwards
            continue
        except Exception as e:  # noqa: BLE001
            msg = re.sub(r"\x1b\[[0-9;]*m", "", str(e))
            if "confirm you" in msg and "bot" in msg:
                msg = "YouTube asked for a sign-in (bot check). Pick your browser under Settings → cookies."
            elif "age" in msg.lower() and "restrict" in msg.lower():
                msg = "This video is age-restricted on YouTube."
            elif "Private video" in msg or "unavailable" in msg.lower():
                msg = "This video isn't available."
                # removed / region-locked: fall back to the next confident candidate
                if not video_id and j.get("video") and len(j.setdefault("skip", set())) < 3:
                    j["skip"].add(j["video"]["id"])
                    sys.stderr.write(f"  · video {artist} – {title}: {j['video']['id']} unavailable, trying the next match\n")
                    j.update(state="queued", pct=0, video=None)
                    continue
            j.update(state="error", msg=msg[:300])
            sys.stderr.write(f"  ! video {artist} – {title}: {j['msg']}\n")
            return
        finally:
            try:
                V_SEM.release()
            except ValueError:
                pass


def video_set(key, **fields):
    with JOBS_LOCK:
        e = VIDEO_INDEX.setdefault(key, {})
        e.update(fields)
        write_json(VIDEO_IDX, VIDEO_INDEX)
        return _v_public(key)


def video_delete(key, mark_none=False):
    with JOBS_LOCK:
        e = VIDEO_INDEX.pop(key, None) or {}
        for f in (e.get("file"), e.get("afile")):
            if f:
                try:
                    os.remove(os.path.join(VIDEO_DIR, f))
                except OSError:
                    pass
        if mark_none:
            VIDEO_INDEX[key] = {"none": True, "candidates": e.get("candidates", []), "t": time.time()}
        j = VJOBS.get(key)
        if j:
            j["cancel"] = True
        VJOBS.pop(key, None)
        write_json(VIDEO_IDX, VIDEO_INDEX)
        return _v_public(key)


def full_disk():
    tot = 0
    for f in os.listdir(FULL_DIR):
        try:
            tot += os.path.getsize(os.path.join(FULL_DIR, f))
        except OSError:
            pass
    return round(tot / 1e6, 1)


# ----------------------------------------------------------------------------- handler
MIME = {".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
        ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
        ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".ico": "image/x-icon", ".txt": "text/plain"}


class Handler(BaseHTTPRequestHandler):
    server_version = f"Resonance/{VERSION}"

    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("  " + (fmt % args) + "\n")

    # -- helpers
    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, cache=True):
        ext = os.path.splitext(path)[1].lower()
        size = os.path.getsize(path)
        start, end = 0, size - 1
        rng = self.headers.get("Range")
        code = 200
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                if m.group(1):
                    start = int(m.group(1))
                    end = int(m.group(2)) if m.group(2) else size - 1
                elif m.group(2):
                    start = max(0, size - int(m.group(2)))
                end = min(end, size - 1)
                code = 206
        self.send_response(code)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        ext_cacheable = ext in (".woff2", ".jpg", ".png", ".mp3", ".m4a", ".webm", ".opus")
        self.send_header("Cache-Control", "public, max-age=31536000" if cache and ext_cacheable else "no-cache")
        self.end_headers()
        with open(path, "rb") as f:
            f.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 20_000_000:
            raise ValueError("too large")
        return json.loads(self.rfile.read(n).decode("utf-8")) if n else {}

    # -- routes
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        p = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        path = u.path
        try:
            if path.startswith("/api/"):
                return self.api_get(path[5:], p)
            rel = "index.html" if path in ("/", "") else urllib.parse.unquote(path.lstrip("/"))
            full = os.path.realpath(os.path.join(WEB, rel))
            if not full.startswith(os.path.realpath(WEB)) or not os.path.isfile(full):
                return self.send_json({"error": "not found"}, 404)
            self.send_file(full, cache=not full.endswith(".html"))
        except (BrokenPipeError, ConnectionResetError):
            pass

    def api_get(self, route, p):
        try:
            if route == "search":
                query = (p.get("q") or "").strip()
                if not query:
                    return self.send_json({"tracks": []})
                return self.send_json(smart_search(query, debug=p.get("debug") == "1"))
            if route == "album":
                d = safe(deezer_album, p.get("id"))         # "it:123" ids are Apple albums
                return self.send_json({"tracks": (d or {}).get("tracks", []), "album": {k: v for k, v in (d or {}).items() if k != "tracks"},
                                       "via": ["Deezer"]})
            if route == "tags":
                return self.send_json({"tags": get_tags(p.get("artist", ""), p.get("title", ""),
                                                        p.get("albumId") or None, p.get("genre", ""))})
            if route == "bytag":
                return self.send_json(by_tag(p.get("tag", "")))
            if route == "similar":
                return self.send_json(similar(p.get("artist", ""), p.get("title", ""), p.get("artistId") or None))
            if route == "artist":
                aid = p.get("artistId")
                if not aid:
                    aid = deezer_artist_id(p.get("artist", ""))
                d = safe(fetch, f"https://api.deezer.com/artist/{aid}/top?limit=30", default={}) if aid else {}
                return self.send_json({"tracks": group_versions([norm_deezer(t) for t in (d or {}).get("data", [])]), "via": ["Deezer top tracks"]})
            if route == "lyrics":
                return self.send_json(lyrics(p.get("artist", ""), p.get("title", ""), p.get("album", ""),
                                             float(p.get("duration") or 0)))
            if route == "taste":
                return self.send_json(taste_summary())
            if route == "memory":
                return self.send_json(memory_recap(int(p.get("days") or 30)))
            if route == "liner":
                return self.send_json(liner_notes(p.get("src", "dz"), p.get("id", "0"), p.get("artist", ""), p.get("title", "")))
            if route == "track":
                return self.send_json({"track": safe(fresh_track, p.get("src"), p.get("id"))})
            if route == "img":
                return self.send_file(get_media(p.get("u", "")))
            if route == "audio":
                url, key = p.get("u", ""), p.get("k") or None
                try:
                    return self.send_file(get_media(url, key))
                except urllib.error.HTTPError as e:
                    # Deezer preview URLs expire: refresh by track id and retry once.
                    if key and key.startswith("dz:") and e.code in (403, 404, 410):
                        t = safe(fresh_track, "dz", key[3:])
                        if t and t.get("preview"):
                            return self.send_file(get_media(t["preview"], key))
                    raise
            if route == "full/status":
                return self.send_json(full_status(p.get("key", "")))
            if route == "full/file":
                ent = FULL_INDEX.get(p.get("key", ""))
                fp = os.path.join(FULL_DIR, ent["file"]) if ent else ""
                if not fp or not os.path.exists(fp):
                    return self.send_json({"error": "not downloaded"}, 404)
                touch_full(p.get("key", ""))
                return self.send_file(fp, cache=False)
            if route == "import/status":
                J = IMPORTS.get(p.get("id", ""))
                if not J:
                    return self.send_json({"state": "error", "msg": "import not found"}, 404)
                since = int(p.get("since") or 0)
                log = J.get("log", [])
                return self.send_json({k: v for k, v in J.items() if k not in ("results", "log")} | {
                    "seen": len(log), "results": [[i, J["results"][i]] for i in log[since:]]})
            if route == "moodpool":
                return self.send_json(mood_pool(p.get("anchor", "")))
            if route == "moods":
                return self.send_json({k: {"v": v, "e": e} for k, (v, e, _) in MOOD_ANCHORS.items()})
            if route == "lyrics/align":
                with LOCK:
                    e = read_json(ALIGN_FILE, {}).get(p.get("key", ""))
                ok = e and e.get("arev") == p.get("arev") and e.get("h") == p.get("h")
                return self.send_json(e["data"] if ok else {"miss": True})
            if route == "video/status":
                return self.send_json(video_status(p.get("key", "")))
            if route in ("video/file", "video/afile"):
                k = p.get("key", "")
                with JOBS_LOCK:
                    e = VIDEO_INDEX.get(k) or {}
                    if route == "video/file":
                        e["used"] = time.time()
                if route == "video/file":
                    fp = os.path.join(VIDEO_DIR, e.get("file") or "")
                elif e.get("same_source"):
                    fe = FULL_INDEX.get(k) or {}
                    fp = os.path.join(FULL_DIR, fe.get("file") or "")
                else:
                    fp = os.path.join(VIDEO_DIR, e.get("afile") or e.get("file") or "")
                if not e or not os.path.isfile(fp):
                    return self.send_json({"error": "no video"}, 404)
                return self.send_file(fp, cache=False)
            if route == "yt":
                cfg = read_json(CFG_FILE, {})
                return self.send_json({**YT, "cookies": cfg.get("cookies_browser", ""), "diskMB": full_disk(),
                                       "count": len(FULL_INDEX), "capMB": int(cfg.get("full_cap_mb", 3000)),
                                       "cacheMB": round(_dir_size(CACHE) / 1e6, 1),
                                       "videoMB": round(_dir_size(VIDEO_DIR) / 1e6, 1), "videoCount": sum(1 for e in VIDEO_INDEX.values() if e.get("file")),
                                       "videoCapMB": int(cfg.get("video_cap_mb", 5000)), "videoQuality": int(cfg.get("video_quality", 480)), "videoHq": int(cfg.get("video_hq", 1080)),
                                       "videoAuto": bool(cfg.get("video_auto", True))})
            if route == "library":
                lib = read_json(LIB_FILE, None)
                if not lib:
                    lib = default_library()
                    write_json(LIB_FILE, lib)
                return self.send_json(lib)
            if route == "config":
                k = lastfm_key()
                return self.send_json({"lastfm": bool(k), "lastfmHint": (k[:4] + "…") if k else "", "version": VERSION,
                                       "dataDir": DATA})
            return self.send_json({"error": "unknown route"}, 404)
        except PermissionError as e:
            return self.send_json({"error": str(e)}, 403)
        except Exception as e:  # noqa: BLE001
            sys.stderr.write(f"  ! {route}: {e}\n")
            return self.send_json({"error": str(e)}, 502)

    def do_PUT(self):
        return self.do_POST()

    def video_import(self):
        q = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).items()}
        key, name = q.get("key", ""), q.get("name", "video.mp4")
        ext = os.path.splitext(name)[1].lower()
        if not key or ext not in (".mp4", ".webm", ".mov", ".m4v", ".mkv"):
            return self.send_json({"error": "use an .mp4, .webm, .mov or .mkv file"}, 400)
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 8_000_000_000:
            return self.send_json({"error": "bad size"}, 400)
        fn = "imp_" + hashlib.sha1(f"{key}|{name}|{n}|{time.time()}".encode()).hexdigest()[:18] + (".mp4" if ext == ".m4v" else ext)
        fp = os.path.join(VIDEO_DIR, fn)
        with open(fp + ".part", "wb") as f:
            left = n
            while left > 0:
                chunk = self.rfile.read(min(1 << 20, left))
                if not chunk:
                    break
                f.write(chunk)
                left -= len(chunk)
        if left > 0:
            os.remove(fp + ".part")
            return self.send_json({"error": "upload interrupted"}, 400)
        os.replace(fp + ".part", fp)
        with JOBS_LOCK:
            old = VIDEO_INDEX.get(key) or {}
            for f in (old.get("file"), old.get("afile")):
                if f:
                    try:
                        os.remove(os.path.join(VIDEO_DIR, f))
                    except OSError:
                        pass
            VIDEO_INDEX[key] = {"file": fn, "afile": None, "same_source": False, "source": "import",
                                "video": {"id": "import", "title": name, "channel": "Imported file", "duration": 0},
                                "candidates": old.get("candidates", []), "conf": 1.0, "t": time.time(), "used": time.time()}
            VJOBS.pop(key, None)
            write_json(VIDEO_IDX, VIDEO_INDEX)
        threading.Thread(target=enforce_caps, daemon=True).start()
        return self.send_json(video_status(key))

    def do_POST(self):
        route = urllib.parse.urlparse(self.path).path
        if route == "/api/video/import":
            try:
                return self.video_import()
            except (BrokenPipeError, ConnectionResetError):
                return
        try:
            data = self.body_json()
            if route == "/api/library":
                if not isinstance(data, dict) or not isinstance(data.get("playlists"), list):
                    return self.send_json({"error": "bad library"}, 400)
                with LOCK:
                    if os.path.exists(LIB_FILE):
                        shutil.copyfile(LIB_FILE, LIB_FILE + ".bak")
                    write_json(LIB_FILE, data)
                return self.send_json({"ok": True, "saved": int(time.time() * 1000)})
            if route == "/api/config":
                cfg = read_json(CFG_FILE, {})
                if "lastfm_key" in data and data["lastfm_key"] is not None:
                    cfg["lastfm_key"] = str(data["lastfm_key"]).strip()
                write_json(CFG_FILE, cfg)
                for capk in ("full_cap_mb", "cache_cap_mb", "video_cap_mb", "video_quality", "video_hq"):
                    if capk in data:
                        cfg[capk] = max(0, int(data[capk] or 0))
                        write_json(CFG_FILE, cfg)
                        threading.Thread(target=enforce_caps, daemon=True).start()
                if "video_auto" in data:
                    cfg["video_auto"] = bool(data["video_auto"])
                    write_json(CFG_FILE, cfg)
                if "cookies_browser" in data:
                    cfg["cookies_browser"] = str(data["cookies_browser"] or "").strip().lower()
                    write_json(CFG_FILE, cfg)
                return self.send_json({"ok": True, "lastfm": bool(cfg.get("lastfm_key"))})
            if route == "/api/full/start":
                return self.send_json(full_start(data.get("key", ""), data.get("artist", ""), data.get("title", ""),
                                                 data.get("duration", 0), data.get("videoId"), bool(data.get("background"))))
            if route == "/api/video/start":
                return self.send_json(video_start(data.get("key", ""), data.get("artist", ""), data.get("title", ""),
                                                  data.get("duration", 0), data.get("videoId"), bool(data.get("force"))))
            if route == "/api/video/map":
                k = data.get("key", "")
                with JOBS_LOCK:
                    e = VIDEO_INDEX.get(k)
                    if not e or e.get("file") != data.get("rev"):
                        return self.send_json({"error": "video changed"}, 409)
                m = data.get("map")
                if isinstance(m, dict):
                    m["algo"] = VIDEO_ALGO
                return self.send_json(video_set(k, map=m) if "map" in data else video_set(k, offsetMs=int(data.get("offsetMs") or 0)))
            if route == "/api/import/start":
                return self.send_json(import_start(data))
            if route == "/api/moodcache":
                # measured moods, so each song is analysed once: {get:[keys]} and/or {put:{key: mood}}
                with LOCK:
                    allm = read_json(os.path.join(DATA, "moods.json"), {})
                    if data.get("put"):
                        allm.update({k: v for k, v in data["put"].items() if isinstance(v, dict)})
                        if len(allm) > 8000:
                            for k in list(allm)[:len(allm) - 8000]:
                                allm.pop(k, None)
                        write_json(os.path.join(DATA, "moods.json"), allm)
                return self.send_json({k: allm[k] for k in (data.get("get") or []) if k in allm})
            if route == "/api/lyrics/align":
                with LOCK:
                    allv = read_json(ALIGN_FILE, {})
                    allv[data.get("key", "")] = {"arev": data.get("arev"), "h": data.get("h"), "data": data.get("data"), "t": time.time()}
                    if len(allv) > 3000:          # keep the newest
                        for k in sorted(allv, key=lambda k: allv[k].get("t", 0))[:len(allv) - 3000]:
                            allv.pop(k, None)
                    write_json(ALIGN_FILE, allv)
                return self.send_json({"ok": True})
            if route == "/api/video/reject":
                # the page's sync analysis found this auto-picked video is a different recording
                # (live, edit, other version): drop it and try the next confident candidate
                k = data.get("key", "")
                with JOBS_LOCK:
                    e = VIDEO_INDEX.get(k)
                    if not e or e.get("file") != data.get("rev") or e.get("chosen") or e.get("source") != "yt":
                        return self.send_json(_v_public(k))
                    rej = list(set(e.get("rejected", []) + [(e.get("video") or {}).get("id")]))
                    for f in (e.get("file"), e.get("afile")):
                        if f:
                            try:
                                os.remove(os.path.join(VIDEO_DIR, f))
                            except OSError:
                                pass
                    VIDEO_INDEX[k] = {"candidates": e.get("candidates", []), "rejected": rej, "t": time.time(),
                                      "artist": e.get("artist"), "title": e.get("title")}
                    write_json(VIDEO_IDX, VIDEO_INDEX)
                sys.stderr.write(f"  · video {e.get('artist')} – {e.get('title')}: different recording, trying the next match\n")
                return self.send_json(video_start(k, data.get("artist") or e.get("artist", ""), data.get("title") or e.get("title", ""),
                                                  data.get("duration", 0), force=True))
            if route == "/api/video/caps":
                CAPS.update(vp9=bool(data.get("vp9")), av1=bool(data.get("av1")))
                return self.send_json({"ok": True, "caps": CAPS})
            if route == "/api/video/offset":
                return self.send_json(video_set(data.get("key", ""), offsetMs=int(data.get("offsetMs") or 0)))
            if route == "/api/video/none":
                return self.send_json(video_delete(data.get("key", ""), mark_none=True))
            if route == "/api/video/delete":
                return self.send_json(video_delete(data.get("key", "")))
            if route == "/api/video/clear":
                with JOBS_LOCK:
                    for f in os.listdir(VIDEO_DIR):
                        if f != "index.json":
                            try:
                                os.remove(os.path.join(VIDEO_DIR, f))
                            except OSError:
                                pass
                    VIDEO_INDEX.clear()
                    VJOBS.clear()
                    write_json(VIDEO_IDX, VIDEO_INDEX)
                return self.send_json({"ok": True})
            if route == "/api/listen":
                record_listen(data)
                return self.send_json({"ok": True})
            if route == "/api/memory/forget":
                forget_listening(data.get("key"))
                return self.send_json({"ok": True})
            if route == "/api/yt/update":
                threading.Thread(target=yt_setup, kwargs={"force_update": True}, daemon=True).start()
                return self.send_json({"ok": True})
            if route == "/api/full/clear":
                with JOBS_LOCK:
                    for f in os.listdir(FULL_DIR):
                        if f != "index.json":
                            try:
                                os.remove(os.path.join(FULL_DIR, f))
                            except OSError:
                                pass
                    FULL_INDEX.clear()
                    write_json(FULL_IDX, FULL_INDEX)
                    JOBS.clear()
                return self.send_json({"ok": True})
            if route == "/api/radio":
                return self.send_json(radio(data.get("seeds") or [], data.get("history") or [],
                                            data.get("libraryArtists") or [], data.get("skipped") or [],
                                            int(data.get("n") or 20)))
            if route == "/api/recommend":
                return self.send_json(recommend(data.get("seeds") or []))
            return self.send_json({"error": "unknown route"}, 404)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # noqa: BLE001
            return self.send_json({"error": str(e)}, 500)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8642)
    ap.add_argument("--no-browser", action="store_true")
    ap.add_argument("--no-autoinstall", action="store_true", help="don't pip-install/update yt-dlp + Deno")
    a = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    url = f"http://127.0.0.1:{a.port}"
    print(f"\n  RESONANCE v{VERSION}\n  ▶ {url}\n  data: {DATA}\n  Last.fm key: {'yes' if lastfm_key() else 'no (optional)'}\n  Ctrl+C to stop\n")
    threading.Thread(target=yt_setup, kwargs={"autoinstall": not a.no_autoinstall}, daemon=True).start()
    threading.Thread(target=enforce_caps, daemon=True).start()
    threading.Thread(target=_hq_loop, daemon=True).start()
    if not a.no_browser and not IOS:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  bye")
        if META_DIRTY[0]:
            write_json(META_FILE, META)


if __name__ == "__main__":
    main()
