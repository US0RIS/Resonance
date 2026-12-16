# RESONANCE

A local, private music search, recommendation and playlist site.

## Run it
- **Windows:** double-click `Start Resonance.bat`
- **macOS / Linux:** double-click `Start Resonance.command` (or `python3 server.py`)

It opens http://127.0.0.1:8642. Needs Python 3.8+ (standard library only, nothing to install).
The server listens on 127.0.0.1 only, so other devices on your network can't reach it.

## Full tracks
When you play a song, the 30-second preview starts right away. In the background the server:
1. searches YouTube (two queries) and picks the best upload, scored on length matching the real track, the uploader being the artist, and filtering out live, cover, sped-up and similar versions;
2. downloads it with **yt-dlp**. It requests the audio stream on its own, which YouTube serves separately from the picture, so that is the soundtrack with the visuals already stripped. If a video has no separate audio stream, it downloads the combined file and strips the picture with ffmpeg (only needed in that case);
3. hands the file to the browser, which finds where the preview sits inside the full song (envelope cross-correlation, then refined to the exact sample) and matches loudness;
4. crossfades from the preview into the full song at the same moment, timed to the sample on the Web Audio clock.

If the download takes longer than the preview, playback holds and then continues from where the preview ended. Songs you've played before, the next song in the queue, and songs you add to a playlist are downloaded ahead of time, so they start as full tracks.

**Setup is automatic:** the first launch runs `pip install "yt-dlp[default]" deno`. yt-dlp now needs a JavaScript runtime for YouTube, and the `deno` package provides one. Updates are checked every 3 days. Use `--no-autoinstall` to manage it yourself.

**"Confirm you're not a bot":** choose a browser under Settings → Full tracks so yt-dlp can use your YouTube cookies. Firefox works most reliably. Click the status chip in the player bar to see which video was used, or pick a different one.

## What plays next
This works like Spotify's queue and autoplay:
- **A song from search or an artist's list** plays on its own (not the other 39 results), then autoplay takes over.
- **A genre, "similar to", or recommendations list** plays through, because those lists are already a mix.
- **A playlist, or Play all** plays in order, then autoplay continues.

Autoplay builds a radio from the last few songs you played. It gathers candidates from Last.fm listening data (when you've added a key), Deezer's artist radio, and top songs by related artists, then scores them higher when several sources agree. It removes remixes, live and sped-up versions and covers of songs you've just heard, keeps the same artist from playing twice in a row, and gives every fourth slot to an artist who isn't in your playlists. If you skip an autoplay song within its first 30 seconds, that artist is played less for the rest of the session. Press `Q` or the queue button to see and edit what's coming up, or switch autoplay off.

## Change me
Press **J** (or the curve button in the player bar) for a journey: music that meets your mood and moves it, song by song. Music therapists call this the iso principle: start with music that matches how you feel, then shift gradually, rather than jumping straight to cheerful songs that feel wrong.

Pick how you feel (sad, heartbroken, lonely, anxious, angry, tired) and where you'd like to end up (happy, party, confident, hyped, calm), or drag the two points on the mood map; choose 6, 10 or 15 songs; optionally pick a song to land on (APT., say), or start from the song that's playing. Music starts within a few seconds and the rest is planned while it plays. The map and the list show every song's mood as it's picked; Next follows the journey; playing anything else ends it; when it finishes, autoplay carries on from the last song.

**How moods are judged.** Spotify's valence/energy data is closed to new apps, so Resonance works it out:
- **Sad ↔ happy** comes from people: for each mood, songs are collected from many playlists titled for it ("sad songs", "hopeful", "happy hits", "party hits"…) and kept only when several different playlists agree and the song is reasonably known. Agreement is reliable where any single user playlist isn't.
- **Calm ↔ intense** is measured from the song's 30-second preview: brightness, note density, loudness and beat strength. On test songs this separated sad (0.13), calm (0.39) and happy (0.88) cleanly.
- Happiness measured from audio alone is weak (a sad song can be in a major key, an angry one can be bright), so the playlists lead. But playlists named for a theme rather than a sound ("overthinking", "late night thoughts") collect upbeat songs with sad lyrics, so how much the playlists count depends on how many agree: with only two, the song's sound weighs nearly as much. The opening songs must also sound like the starting mood (no lively outliers), every step has to fit its point's energy, and if nothing measured fits, more candidates are measured before one is picked.

Each step picks the song closest to its point on the route, with an easy tempo hand-off from the previous song, no backsliding, and no repeated artists; the last song favours one everybody knows. Mood pools are cached for a week and measured moods are kept in `data/moods.json`, so later journeys start faster.

## Your listening
Resonance remembers how each listen ended: **finished**, **partial**, **skipped** before halfway, skipped **early** (under 30 seconds), or **replayed**. This is kept in `listening.json` / `listening.log` in the data folder and never leaves the device. It's used three ways:
- **Autoplay re-ranks:** songs you finish and replay rise, and songs you skip sink. A song you've skipped early twice without ever finishing stops being suggested, and so does an artist you nearly always skip. There's also a small nudge toward artists you usually play at this hour.
- **Change me learns:** if you skip a song while it's playing the "anxious" step, Change me stops picking it for that mood. Your own skips outweigh the playlist labels.
- **Records wear:** the more a song has been played, the more its vinyl shows faint scratches, its label fades, and the record's ring rubs into the sleeve.

Open it with the ring button in the header (on a phone, "Your listening" on the Library page) to see time listened, the hours you listen, your most-worn records, what's on repeat, your top artists and what you skip. Each skipped song has a "Forget" button. Settings ▸ Your listening turns remembering off or forgets everything. On the iPhone app, songs that played on their own while the screen was locked are added when you come back.

## Songs that mix into each other
When the current song and the next are both full tracks, Resonance mixes one into the other instead of stopping and starting:
- **How it plans:** about 50 seconds before the end, it loads the next song and finds both songs' tempo and beat grid. It works out which beat starts each bar, where the current song's outro begins, and where the next song actually starts (skipping any silence at the top).
- **Matching tempos:** if the tempos agree within 4% (half or double time counts), the next song starts on a downbeat lined up with a downbeat of this one, and they crossfade over 16 beats. The fade is shortened if needed so the two songs never drift apart by more than a few milliseconds.
- **Different tempos:** it does a 3-second crossfade on a bar line.
- **Pitch never changes,** because nothing is time-stretched.

It uses the same sample-clock handoff as the preview→full swap, so it works in the browser, the Mac app and the iPhone app. Tested on synthetic songs at 90–174 BPM: tempo within 0.2 BPM, mix points within 5 ms of the beat. The chip reads **Mixing** and the tonearm lifts while it happens. Turn it off under Settings ▸ Playback. It doesn't run when shuffle or repeat-one is on, and it doesn't run on the locked iPhone autopilot, which plays songs back to back.

## Liner notes and crates
These and record wear make up the **record shop** look. Settings ▸ Look ▸ Record shop turns all three off and brings back the plain look; listening memory and mixing keep working either way.

- **Liner notes:** the back of the sleeve. It lists who wrote, produced and played on the song, what it samples and who sampled it, the release date and label, and your own history with it. The credits come from MusicBrainz, matched by the ISRC Deezer provides. You can read them three ways:
  - the **Liner notes** tab in a song's details
  - click the cover in the details to **turn it over**
  - on a phone, tap the sleeve in Now Playing

  Tap a sample to search for it.
- **Crates:** "Dig" on a playlist (Library header, or the playlist drawer) lets you flip through it like a crate of records. Scroll, swipe or use the arrow keys, and tap the front record to play it.

## Library and importing from Spotify
Press **O** (or the Library button in the header, or Manage in the playlists drawer) for the full playlist manager: every playlist with its cover mosaic, song count and length; rename by clicking the name; play, shuffle, get recommendations, duplicate, delete (with undo); remove duplicates; find within a playlist; sort by title, artist, album, date added or length (and "Keep this order" to make it permanent). Select songs with click, Shift-click and ⌘/Ctrl-click (⌘A for all); drag them to reorder, or onto a playlist on the left to add them (Shift-drop moves them). The bar at the bottom plays, adds, moves or removes the selection; Delete removes, and every removal can be undone.

**Import from Spotify** accepts any of these:
- **Desktop app:** open the playlist, click a song, press ⌘A then ⌘C. That copies a link for every song (no row limit), and Resonance reads each from Spotify's public pages.
- **Web player:** Ctrl+A, Ctrl+C on the playlist page and paste. The page's own text is parsed (title, artists, album, length; sidebar and recommendations are ignored). Spotify only renders about 50 rows at a time, so for long playlists scroll and paste the rest.
- **A playlist link** (Share → Copy link). Best-effort: it reads Spotify's public embed page, which may stop working if Spotify changes it, and is limited to the songs that page includes.
- **CSV exports** (Exportify, TuneMyMusic, Soundiiz) and plain "Artist - Title" lists.

Each song is matched to Deezer (iTunes as a fallback) by title, artists, album and length, keeping the same version: a live or acoustic track maps to that version, not the studio cut. The review shows every match with its confidence; anything not found or uncertain can be searched and picked by hand, or left out. Then create a new playlist or add to an existing one.

## Mac app
`macOS/` builds **Resonance.app**: the same interface in a native window, with the traffic lights set into the header, media keys and Control Center (title, artist, artwork, scrubbing), real macOS full screen for Cinema, menus (⌘1–⌘5 for video modes, ⌘←/⌘→ for previous/next, ⌘↑/⌘↓ for volume, ⌘, for settings), native open/save panels, and music that keeps playing when you close the window (click the Dock icon to bring it back).

**Build it:** double-click `macOS/Build Resonance App.command`, or run `macOS/build-mac.sh --install`. It needs the Xcode Command Line Tools (`xcode-select --install`, about 1 GB, one time) and macOS 12 or later (13+ recommended). It compiles the app, installs it in /Applications and opens it.

**First launch** sets up a private Python environment in `~/Library/Application Support/Resonance/` (using Homebrew or python.org Python 3.10+ if you have it; otherwise it downloads a private copy with `uv`, nothing installed system-wide) and installs yt-dlp there. That takes a minute once; after that the app opens in about a second. If this folder also has a `data/` folder from the browser version, the build copies your playlists and downloads into the app the first time.

The app keeps its data in `~/Library/Application Support/Resonance/data` (Help → Open Data Folder) and logs the engine to `engine.log` there (Help → Open Engine Log). It's signed ad hoc for your own Mac; it isn't notarized for sharing.

## iPhone app

`ios/` is a native iPhone app that runs the whole of Resonance on the phone: no Mac or server needed once it's installed.

**Build it (once):**
1. `bash ios/setup.sh`. This downloads python.org's official iOS build of Python 3.15 plus yt-dlp, its solver scripts and certifi (pure Python, from PyPI), then opens the Xcode project.
2. In Xcode: Resonance target ▸ Signing & Capabilities ▸ Team. A free Apple ID works; free signing has to be renewed every 7 days by pressing Run again. If Xcode says the bundle id is taken, change `local.resonance.app`.
3. Turn on Developer Mode on the iPhone, pick it as the destination, press ⌘R.

Every build copies `server.py`, `web/` and `resonance_jsc.py` from the repo, so changes made here are in the next build.

**How it works:**
- **Embedded Python.** `PythonHost.m` starts CPython inside the app (the documented embedding route) and runs the unchanged server on 127.0.0.1:8661. The Python code checks `IOS` wherever a desktop would launch a process: no pip, no ffmpeg (audio is fetched as AAC/M4A, which needs no conversion), and no browser cookies.
- **YouTube without Deno.** yt-dlp needs a JavaScript engine to solve YouTube's stream challenges, and iOS apps can't launch one. `resonance_jsc.py` registers a yt-dlp challenge provider that runs the same solver in **JavaScriptCore** (built into iOS), through a C function the Swift side hands to Python. Tested against yt-dlp's own challenge vectors: n and signature both solved correctly, in under a second.
- **yt-dlp updates.** Settings ▸ Update yt-dlp (and an automatic check every 3 days) downloads the newest wheels from PyPI into the app's data folder, checks their hashes, and uses them from the next launch.
- **Native audio.** Web Audio stops when an iPhone locks, so on the phone the page's engine (`E`) is backed by AVAudioEngine (`web/native.js` ↔ `AudioEngine.swift`) with the same interface. Preview→full handoffs are still scheduled on a sample clock, the visualizers get a native FFT matched to the browser's analyser, and you get Lock Screen / Control Center / AirPods controls, call and Siri interruptions, and a pause when headphones are unplugged.
- **Locked-screen autopilot.** The page keeps sending native a short plan of what plays next. If a song ends while the page is asleep, native plays the next one itself (downloading the full track first if needed), and catches the page up when you come back.

**The phone layout** (`web/mobile.css` + `web/mobile.js`, also used by any phone browser; `?mobile=1` or `?mobile=0` forces it on or off) came from a round of mobile music player research:
- **Navigation and playback in the bottom third**, where a thumb reaches without stretching (Hoober's thumb-zone research). The tab bar and mini player float above the content, as in Apple Music since iOS 26.
- **The mini player:** swipe it sideways to skip (Apple added this in iOS 26.1 after removing the buttons; Resonance keeps both), drag it up to bring Now Playing with your finger, or tap it. Its record spins.
- **Now Playing:** the sleeve-and-record hero doubles as a swipe-to-skip surface. Transport sits low. A short downward flick closes it; Plexamp is criticised for needing two-thirds of the screen. Lyrics, Up next, Video, Visualizer and Cover Flow are one visible tap away, because Spotify and YouTube Music both drew complaints for burying lyrics and the queue.
- **Every gesture has a visible button too,** since gestures are hidden by nature (NN/g).
- **Rows:** tapping a song plays it. The **⋯** button or a long press opens its details as a bottom sheet you swipe down to close.
- **Library tab:** the full library manager, with playlists as a swipeable row.
- **Identity kept:** cover-derived colors, Archivo, the vinyl, the spectrum scrubber, the springs, the Motion dial (now in Settings), haptics on every press.
- **Debugging:** Safari ▸ Develop ▸ your iPhone ▸ Resonance gives you a web inspector.

## Music videos
When a song plays, Resonance looks for its official music video on YouTube and downloads the picture in the background, only when no audio download needs the connection. The song's own recording always plays; the video is a muted picture kept in sync with it. It is never the audio source.

**Finding the right video.** Search results are scored on whether the title has the song's name, whether the channel is the artist's (or their VEVO or label channel), whether it says "official", and how close the length is. Lyric videos, live versions, covers, remixes, reactions and auto-generated "Topic" uploads score low. Below 60% confidence nothing downloads automatically; open the video menu (the film button, or `M` to switch modes) to pick from the candidates, import your own file (.mp4, .webm, .mov, .mkv), or mark the song as having no video. If the best match has been removed or is region-locked, the next confident match is tried.

**Keeping it in sync.** Music videos often have spoken intros, scenes cut in the middle, extended outros, or a different edit of the song. Resonance compares the video's soundtrack with the song in 8-second windows, using harmony (chroma) and rhythm features, and finds a path through the matches that allows jumps, gaps and repeated choruses. The result is a set of segments, each with its own offset and speed (for videos that run slightly fast or slow). Sections the video doesn't contain fade the picture out instead of showing the wrong scene. The analysis takes about a second, runs in the background, and is saved, so it only happens once per video. If sync looks off, nudge it ±40 ms in the menu or the Cinema controls; that's saved per song too. In Performance mode the lyrics have their own offset (the "lyrics" control, or [ and ], Shift for 5 s), also saved per song.

Tested on synthetic recordings with a 7 s intro offset, a 12 s inserted interruption, 1% speed drift, an extra repeated chorus, a replaced section, and an unrelated song: the first four sync over 100% of the song, the replaced section is left unsynced (with under a second of edge error), and the unrelated song is rejected.

**Modes** (button in the player bar, or `M`):
- **Artwork**: album art only. The video isn't decoded at all.
- **Inspector**: the video takes the cover's place in the side panel, with a soft glow from its edges.
- **Ambient**: the video plays blurred and dimmed behind the whole app. Dimming and blur are adjustable.
- **Cinema**: full-window video with an ambilight glow filling the letterbox; the controls hide when you stop moving the mouse.
- **Performance**: the video with time-synced lyrics (from LRCLIB) lighting up word by word, and a live spectrum.

While a video is showing, the app's colors come from the picture: sampled several times a second, smoothed so they drift rather than flicker, snapping quickly on scene cuts, and kept readable against the text. Each corner of the screen picks up the color from its side of the frame. "Color from video" in the menu sets how strongly this mixes with the album-art palette (0% keeps the album colors); the Motion dial also slows the color changes down.

**Quality, in two passes.** The first download is small (480p by default), so the picture and its sync are ready within seconds. Once no full-song download needs the connection, the videos you've actually watched are fetched again at high quality (1080p by default; 1440p or 4K in Settings → Music videos) and crossfaded in without a flash or a jump. The sync carries over because it's the same video. Codecs are picked from what the player can decode (H.264, VP9, and AV1 where supported). The status line under the video shows the progress ("sharpening to 1080p 40%").

**When a video is wrong.** Fan re-uploads, lyric videos, live/tour/award-show footage, translated uploads and "Topic" audio score low, and only the artist's own channel (their exact name, VEVO, or "official") counts as official. If the sync analysis finds that an automatically picked video is a different recording, it's rejected and the next confident match is tried. Videos you chose yourself are never rejected. When nothing can be synced, Cinema and Performance show the album art instead of a black screen, with a note explaining why and buttons to choose another video or play it unsynced anyway.

Videos are stored in `data/video/`, capped separately from audio at 5 GB by default (Settings → Music videos), least recently watched first, songs in playlists last. They're for personal playback on this computer only.

## Lyrics synced to the vocals
Performance mode lines lyrics up with the singing itself, not just LRCLIB's timestamps:
1. **Vocal isolation.** Vocals are mixed to the center, so Resonance keeps what's identical in both channels (level and phase), keeps the harmonic part (drums are percussive), and keeps the vocal band. This is signal processing, not a neural separator, so it's light and instant but not studio-clean.
2. **Phonetic alignment.** The lyrics are split into syllables and broad sound classes: vowels, hissing consonants (s, sh, f), stops (t, k, p), nasals and liquids. These are aligned to what the isolated vocal is doing (pitch, voiced energy, sustained hiss, bursts) with a left-to-right search. That gives a time for every word, so the karaoke highlight follows the actual singing. It also works from plain lyrics with no timestamps at all.
3. **Decisive or nothing.** The whole-song fit has to be clearly good, and (with LRCLIB timestamps) the chosen placement has to clearly beat every other one, including LRCLIB's timing as-is. In dense mixes, such as a piano ballad where the piano sits in the middle with the voice, everything fits about equally badly, so the timestamps are left exactly as they are rather than moved by noise. Each line also gets a score from how well the vocal fits, whether vowels land on sung pitch, whether hiss sounds land on hiss, and (with LRCLIB timestamps) whether the line's shift agrees with its neighbours'. Lines below the threshold keep LRCLIB's time (shifted by the offset found for the whole song) instead of being forced.
4. **Cached.** The result is saved per song, recording and lyric text in `data/lyrics_align.json`, so it runs once (about 1–2 seconds).

The same vocal features (the sung melody and where singing happens) are also used as extra evidence when lining videos up with songs.

Tested on synthesized singing over a band: with LRCLIB-style timestamps that were 2 s late and jittered ±0.6 s, lines landed within a median 15–24 ms and words within 44–76 ms. Plain lyrics did the same. With timestamps from a different version (6 s off from the bridge onward), every line was still placed correctly. The honest limit: because it matches sound classes, not words, a different lyric with the same rhythm can't be told apart from the right one. It will be placed where the singing is.

## Tests
`tests/test_library_keep_order.py` checks that sorting and saving a playlist ("Keep this order") never loses songs, including ones hidden by the search filter. It runs the app headless against a temporary data folder: `pip install playwright && python -m playwright install chromium`, then `python tests/test_library_keep_order.py`.

## Where your stuff lives
- `data/library.json` holds your playlists as plain JSON. Every change is saved here, with the previous version kept as `library.json.bak`.
- `data/cache/` holds cover art and 30-second previews you've played, so they load instantly and keep working offline. It's safe to delete.
- `data/moods.json` holds measured song moods for Change me.
- `data/lyrics_align.json` holds the vocal-aligned lyric timings.
- `data/video/` holds downloaded or imported music videos and their saved sync maps (see Music videos).
- `data/meta.json` caches tag and lyric lookups. Also safe to delete.
- `data/full/` holds the full tracks pulled from YouTube (about 4 MB each). It's capped at 3 GB by default (Settings → Full tracks): when it's full, the songs you played longest ago are removed first, and songs in your playlists go last. The preview and cover cache in `data/cache/` is capped at 600 MB the same way.

- **Listening memory:** `listening.json` (tallies) and `listening.log` (one line per listen). Delete them, or use Settings ▸ Forget everything.
- **iPhone app:** everything is kept in the app's own storage (Application Support/Resonance). Downloads are kept out of iCloud backups; playlists are backed up.
## APIs used (all free)
| What | Source | Key? |
|---|---|---|
| Search, covers, 30 s previews, artist radio, related artists | Deezer API | no |
| Extra search results and genre labels | iTunes Search API | no |
| Tags / genres | MusicBrainz, Deezer album genres | no |
| Crowd tags, listening-data "similar" | Last.fm | free key, optional (Settings) |
| Lyrics | LRCLIB | no |
| Full-length audio | YouTube via yt-dlp | no |

The browser only ever talks to the local server, which proxies every API. That avoids CORS errors, respects MusicBrainz's 1 request per second limit, and makes the visualizer work on the audio.


## Keys
`/` search · `#genre` · `~song` similar · `@artist` · `↑↓` results · `Enter` play · `A` add · `Space` play/pause · `N`/`P` next/prev · `Q` up next · `F` visualizer · `V` next style · `L` lyrics · `C` Cover Flow · `B` playlists · `?` help
