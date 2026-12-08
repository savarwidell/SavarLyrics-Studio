# 🎵 SavarLyrics Studio

<p align="center"><img src="./assets/logo.svg" width="120" alt="SavarLyrics Studio Logo"></p>

**A modern, browser-based lyrics synchronization tool that turns any song or video into perfectly timed subtitles — no installs, no accounts, no uploads.**

Load a track, paste your lyrics, tap along, and export polished subtitles for your next video. SavarLyrics Studio runs entirely in your browser and keeps your media on your device.

---

## The Problem & The Solution

Timing lyrics by hand is tedious. You replay the same section again and again, nudge timestamps by milliseconds, and still end up with lines that drift out of sync. Dedicated subtitle tools can be expensive, complicated, or tied to a single editor.

**SavarLyrics Studio makes it fast, free, and private.** It combines a tap-to-sync recorder with a visual timeline, a live karaoke-style preview, and one-click subtitle export — all in a single web page.

- **Fast:** tap one key while the song plays and the timings are captured for you.
- **Free:** no subscription, no trial limits, no watermark.
- **Private:** your audio, video, and lyrics never leave your browser. Optional lyric and artwork lookups send only search text — never your files.

---

## Key Features

- **Find or import lyrics** — auto-fetch via LRCLIB when your filename looks like `Artist - Title`, search LRCLIB or Unison with the provider selector, or import your own `.lrc`/`.srt` subtitles with **Import Lyrics**. Matches are imported with their timings in one click.
- **Multi-track support** — work on two lyric tracks at once (for example, the original lyrics plus a translation). Both tracks share the same timestamps, and both can be exported.
- **Timeline editor with multi-selection and bulk actions** — select a range or individual blocks, then drag, resize, nudge, or duplicate them together. Zoom, pan, snap to audio peaks, split, merge, and undo/redo without losing your place.
- **Real-time Spotify-style Preview** — see the previous lines, the current line, and what's coming next. The active line glows and animates smoothly, album artwork is displayed when available, and clicking any line jumps straight to that moment.
- **Export to SRT, VTT, and ASS** — industry-standard subtitle files that drop cleanly into Filmora, Premiere Pro, DaVinci Resolve, YouTube, and any editor that accepts standard captions. Optional bold/italic styling, selected-lines-only export, and a separate SRT for each lyric track.

### Built for real workflows

- Hold or toggle recording modes with configurable keys.
- Adjustable global offset to fix early or late timings in one move.
- Overlap and short-cue warnings before you export.
- Autosave, so a refresh doesn't cost you your session.
- Dark and light themes, adjustable interface scale, and a player position that suits your screen.

<p align="center"><img src="./assets/screenshot.png" width="800" alt="SavarLyrics Studio Interface"></p>

*The SavarLyrics Studio interface in dark mode.*

---

## How to Use

The whole workflow takes just a few minutes.

### Step 1 — Load your song

Click **Open media** and choose your audio or video file (MP3, WAV, OGG, M4A, MP4, or WebM). The waveform appears as soon as the file is ready.

> Tip: name your file `Artist - Title.mp3` to give the automatic lyric lookup the best chance of finding a match.

### Step 2 — Paste your lyrics

Paste your lyrics into **Lyrics 1**, one line per row. Then click **Generate lines** to create the line list.

Want a translation too? Open **Lyrics 2**, paste the translated lines in the same order, and generate that track as well. Both tracks will share timings line by line.

If LRCLIB finds a match, accept it from the green banner or use **Search Lyrics** to choose LRCLIB or Unison — the lyrics and their timings are imported for you. Unison results are credited to their submitters. You can also click **Import Lyrics** to paste LRC/SRT subtitles or load a `.lrc`/`.srt` file.

### Step 3 — Click "Start Capture" and tap along

Click **Start Capture**. Playback begins and the lyrics editor locks so you can focus on the music.

- **Hold mode (default):** hold `Space` while a line is sung, release at the end.
- **Toggle mode:** press `T` at the start of a line and again at the end.

The active line advances and auto-scrolls as you go. Click **Stop** when you're done — your timings are saved.

### Step 4 — Fine-tune on the timeline

Drag blocks to move them, or drag either edge to resize. Blocks snap to neighboring segments and detected audio peaks, so small adjustments feel natural.

- `Ctrl` + mouse wheel zooms the timeline; `Shift` + mouse wheel pans.
- `Shift` + click selects a range; `Ctrl`/`Command` + click toggles individual blocks.
- Drag any selected block to move the whole group.
- Use **Split** and **Merge** for long or short lines.
- Click **Fit** to reset the view and see the full waveform.
- Fix a consistent drift with **Global Offset** instead of moving every block.

### Step 5 — Preview and export

Click **Preview** to watch the result. The current line is highlighted, upcoming lines fade in, and clicking a line seeks to it. Close the preview with `Esc`.

When everything looks right, click **Export**:

1. Choose **SRT**, **WebVTT**, or **ASS**.
2. Optionally enable **Export selected lines only** to export just the blocks you selected.
3. Review any overlap or short-cue warnings.
4. Download the file and import it into your editor.

When both tracks are filled, the SRT dialog can also download a separate file for each track.

---

## Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Play / pause | `K` |
| Stop playback | `L` |
| Record a line (Hold mode) | `Space` |
| Record a line (Toggle mode) | `T` |
| Seek backward / forward | `Left` / `Right` |
| Fine seek | `Shift` + `Left` / `Right` |
| Previous / next line | `Up` / `Down` or `Enter` |
| Delete selected timings | `Delete` |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| Nudge selected blocks by 10 ms | `Ctrl+Left` / `Ctrl+Right` |
| Duplicate selected blocks | `Ctrl+D` |
| Generate lines from lyrics | `Ctrl+Enter` |
| Increase / decrease interface scale | `Ctrl++` / `Ctrl+-` |
| Move player to top / bottom | `Ctrl+P` |
| Toggle theme | `Ctrl+Alt+T` |
| Close a dialog / cancel capture | `Esc` |

Shortcuts are ignored while you're typing in a text field. Recording keys can be reassigned in **Settings → Recording keys**.

---

## Run Locally (For Developers)

SavarLyrics Studio has **no build step and no dependencies** — just serve the project folder over HTTP and open it in a browser.

> **Why a server?** The app is built from native ES modules (`<script type="module">`). Browsers block module imports when a page is opened directly with `file://`, so the app must be loaded from `http://` or `https://`.

### Python (built into most systems)

```bash
python -m http.server 8765 --bind 127.0.0.1
```

Then open <http://127.0.0.1:8765>.

### Node.js

```bash
npx serve .
```

Open the URL printed in the terminal.

### VS Code Live Server

1. Open the project folder in VS Code.
2. Install the **Live Server** extension.
3. Right-click `index.html` and choose **Open with Live Server**.

### Any static file server

Any server that serves the folder as-is works — for example `php -S localhost:8765`, `caddy file-server`, or IIS. No rewrites or special headers are required.

---

## Project Structure

```text
SavarLyrics/
├── index.html              # Application shell, panels, and dialogs
├── README.md
├── assets/
│   ├── logo.svg            # App icon (also used as the header logo)
│   └── screenshot.png      # README interface screenshot
├── css/
│   ├── tokens.css          # Design tokens and theme variables
│   ├── base.css            # Reset, typography, global rules
│   ├── layout.css          # App shell, header, player, panels
│   └── components.css      # Buttons, timeline, preview, modals
└── js/
    ├── main.js             # Bootstrapping and feature wiring
    ├── config.js           # Constants, defaults, and storage keys
    ├── audio/
    │   ├── engine.js       # Playback, seeking, and media handling
    │   ├── recorder.js     # Capture-mode timing recorder
    │   └── waveform.js     # Canvas waveform and timeline interaction
    ├── core/
    │   ├── state.js        # Lyrics, timings, selection, and settings
    │   └── history.js      # Undo/redo history stack
    ├── export/
    │   ├── formats.js      # SRT, WebVTT, and ASS generation
    │   └── download.js     # File download helpers
    ├── lyrics/
    │   ├── model.js        # Line model and timing utilities
    │   ├── view.js         # Lyrics editor and line list rendering
    │   ├── lrclib.js       # LRCLIB search and LRC parsing
    │   ├── unison.js       # Unison search, fetch, and TTML parsing
    │   ├── subtitles.js    # Manual LRC/SRT import and format detection
    │   └── attribution.js  # Provider attribution metadata and URL safety
    ├── storage/
    │   ├── project.js      # Autosave and JSON project import/export
    │   └── media-db.js     # IndexedDB media cache
    ├── ui/
    │   ├── player.js       # Player controls and artwork lookup
    │   ├── preview.js      # Synchronized preview overlay
    │   ├── export-dialog.js# Export options and validation messages
    │   ├── shortcuts.js    # Global keyboard shortcuts
    │   ├── modals.js       # Dialog open/close behavior
    │   ├── theme.js        # Dark/light theme switching
    │   └── toasts.js       # Notification toasts
    └── utils/
        ├── dom.js          # Small DOM helpers
        ├── time.js         # Timestamp formatting and parsing
        └── formatted-text.js # Bold/italic tag handling
```

---

## Technical Overview & Privacy

SavarLyrics Studio is a static single-page app built with **vanilla JavaScript (ES modules)** — no frameworks, bundlers, or runtime dependencies. Audio playback, precise timing, and the waveform use the **Web Audio API** and **Canvas**, while projects are saved with `localStorage` and `IndexedDB`.

There is **no backend**. Audio, video, lyrics, timings, and project data never leave your device. The only network requests are optional third-party lookups:

- **LRCLIB** (`lrclib.net`) for synchronized lyrics — receives only the track/artist search text.
- **iTunes Search API** (`itunes.apple.com`) for album artwork — receives only a query derived from the media filename.

No analytics, tracking, or accounts are used, and the app works offline apart from those optional lookups.

---
