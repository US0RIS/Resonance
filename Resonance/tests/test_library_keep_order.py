"""Regression test: "Keep this order" in the Library must never drop tracks hidden by the search filter.

Runs the real app headless against a temporary data folder (your library is never touched).
    pip install playwright && python -m playwright install chromium
    python tests/test_library_keep_order.py
Exit code 0 = pass.
"""
import asyncio
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from collections import Counter

from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TITLES = ["Zebra Song", "Midnight City", "Apple Tree", "Moonlight", "Blinding Lights", "Mercy",
          "Kite", "Delta", "Mirrors", "Echo", "Yellow", "Harbour"]


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def track(i, title):
    return {"key": f"dz:{1000 + i}", "src": "dz", "id": 1000 + i, "title": title, "titleShort": title,
            "artist": f"Artist {chr(65 + (i * 7) % 12)}", "album": f"Album {i % 4}", "cover": "", "coverXL": "",
            "preview": "", "duration": 150 + i * 7, "added": 1_700_000_000_000 + i * 1000}


async def run(port, data):
    fails = []

    def check(cond, msg):
        print(("  ok   " if cond else "  FAIL ") + msg)
        if not cond:
            fails.append(msg)

    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 1500, "height": 950})
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        await pg.goto(f"http://127.0.0.1:{port}/")
        await pg.wait_for_function("typeof LIB !== 'undefined' && S.lib && S.lib.playlists")
        tracks = [track(i, t) for i, t in enumerate(TITLES)]
        await pg.evaluate("""ts => { S.lib.playlists.push({ id: "pl-test", name: "Keep order test", created: Date.now(), tracks: ts });
                                    save(); LIB.open("pl-test"); }""", tracks)
        await pg.wait_for_selector("#plmRows .plm-row")
        original = [t["key"] for t in tracks]

        print("1. filter + sort + Keep this order")
        await pg.fill("#plmFilter", "mi")                     # matches only 2 of 12 titles
        await pg.wait_for_timeout(150)
        shown = await pg.evaluate("document.querySelectorAll('#plmRows .plm-row').length")
        check(0 < shown < len(TITLES), f"filter hides songs ({shown} of {len(TITLES)} shown)")
        await pg.click("#plmSort [data-s=title]")
        await pg.click("#plmKeep")
        await pg.wait_for_timeout(600)                        # save() is debounced (350 ms)
        after = await pg.evaluate("S.lib.playlists.find(p => p.id === 'pl-test').tracks")
        keys = [t["key"] for t in after]
        check(len(after) == len(TITLES), f"all {len(TITLES)} tracks still in the playlist (got {len(after)})")
        check(Counter(keys) == Counter(original), "the same tracks, none lost or duplicated")
        check([t["title"] for t in after] == sorted(TITLES, key=str.lower), "the whole playlist is now in title order")
        disk = json.load(open(os.path.join(data, "library.json")))
        dpl = next(p for p in disk["playlists"] if p["id"] == "pl-test")
        check(Counter(t["key"] for t in dpl["tracks"]) == Counter(original), "library.json on disk has every track")
        check(await pg.input_value("#plmFilter") == "mi", "the filter is still applied on screen")

        print("2. sort with no filter, then the reorder guard")
        await pg.fill("#plmFilter", "")
        await pg.click("#plmSort [data-s=duration]")
        await pg.click("#plmKeep")
        await pg.wait_for_timeout(100)
        after2 = await pg.evaluate("S.lib.playlists.find(p => p.id === 'pl-test').tracks")
        check(Counter(t["key"] for t in after2) == Counter(original), "sorting by length keeps every track")
        check([t["duration"] for t in after2] == sorted(t["duration"] for t in tracks), "and orders by length")
        g = await pg.evaluate("""() => { const T = k => ({ key: k }), f = LIB._sameTracks, A = [T("a"), T("b"), T("c")];
            return { perm: f(A, [T("c"), T("a"), T("b")]), lost: f(A, [T("a"), T("b")]),
                     dup: f(A, [T("a"), T("a"), T("b")]), swapped: f(A, [T("a"), T("b"), T("x")]) }; }""")
        check(g["perm"], "guard allows a true reorder")
        check(not g["lost"] and not g["dup"] and not g["swapped"], "guard refuses a lost, duplicated or swapped track")
        check(not errs, "no page errors" + (f": {errs}" if errs else ""))
        await b.close()
    return fails


def main():
    port, data = free_port(), tempfile.mkdtemp(prefix="resonance-test-")
    env = dict(os.environ, RESONANCE_DATA=data)
    srv = subprocess.Popen([sys.executable, os.path.join(ROOT, "server.py"), "--port", str(port), "--no-browser", "--no-autoinstall"],
                           cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/api/yt", timeout=1); break
            except Exception:
                time.sleep(0.1)
        fails = asyncio.run(run(port, data))
    finally:
        srv.terminate()
    print("PASS" if not fails else f"FAIL ({len(fails)})")
    sys.exit(1 if fails else 0)


if __name__ == "__main__":
    main()
