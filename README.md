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
- `data/lyrics_align.json` holds the vocal-aligned lyric timings.
- `data/video/` holds downloaded or imported music videos and their saved sync maps (see Music videos).
- `data/meta.json` caches tag and lyric lookups. Also safe to delete.
- `data/full/` holds the full tracks pulled from YouTube (about 4 MB each). It's capped at 3 GB by default (Settings → Full tracks): when it's full, the songs you played longest ago are removed first, and songs in your playlists go last. The preview and cover cache in `data/cache/` is capped at 600 MB the same way.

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
