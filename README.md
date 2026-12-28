# Overleaf Comment Exporter (Browser Extension)

Read-only browser extension for **Chrome, Edge, and Firefox (109+)** that exports Overleaf comments, replies, LaTeX context, and optional tracked changes to **Markdown (`.md`) and JSON (`.json`)** so you can work on them against your local IDE copy without giving any AI access to Overleaf.

## Read-Only Guarantee

- Issues **only** same-origin `GET` requests inside your already signed-in Overleaf tab when you click **Export Files** or **Copy MD**.
- Never sends `POST`, `PUT`, `PATCH`, or `DELETE` requests and never modifies Overleaf text or comment state.
- Does not request `cookies`, `<all_urls>`, or external network permissions, and has no background service worker.

## Features

- **Full comment threads:** Keeps every reply in chronological order with author, UTC timestamp, status (`open`/`resolved`), and thread ID.
- **Exact LaTeX anchors:** Uses Overleaf's `/threads`, `/resolved-thread-ids`, `/ranges`, `/entities`, and BOM-preserving doc download endpoints to resolve exact file paths, 1-based line numbers, highlighted snippets, surrounding `±2` LaTeX lines, nearest section heading, and figure/table context in `\input`/`\include` reading order.
- **Deleted-text anchor recovery:** Checks project history (`/changes`) when live commented text was deleted and flags approximate line numbers explicitly.
- **DOM fallback:** Automatically falls back to an improved CodeMirror 6 DOM scan if Overleaf ever changes `/ranges`.
- **Filters:** Optional toggles for resolved comments, tracked changes, current file only, and reviewer name/email filter.
- **Outputs (saved directly to `Downloads/` with no subfolders):**
  - `overleaf_comments_<project>_<YYYY-MM-DD_HH-MM>.md` — Reading-order review report with quoted LaTeX context, threaded replies, and bottom checklist.
  - `overleaf_comments_<project>_<YYYY-MM-DD_HH-MM>.json` — Full structured export.
- **Copy MD** button for one-click clipboard copy and **Stop Export** cancellation for large projects.

## Load Unpacked

### Chrome / Brave
1. Open `chrome://extensions/`
2. Enable **Developer mode**
3. Click **Load unpacked** and select this repository folder (`<cloned-repo-folder>`).

### Microsoft Edge
1. Open `edge://extensions/`
2. Enable **Developer mode**
3. Click **Load unpacked** and select this repository folder (`<cloned-repo-folder>`).

### Firefox
1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on...**
3. Select `manifest.json` inside this folder.

## Local Validation & Asset Regeneration

- Regenerate icons: `python3 scripts/generate_icons.py`
- Syntax check: `node --check src/core.js && node --check src/extractor.js && node --check popup.js`
- Run unit tests: `node --test tests/core.test.js`

## Caveats

- Overleaf's internal endpoints (`/threads`, `/resolved-thread-ids`, `/ranges`, `/entities`, `/Project/{id}/doc/{docId}/download`, `/changes`) are undocumented and may change in future Overleaf updates; if `/ranges` fails, the extension falls back to DOM scanning of the open editor.
- Workflow ideas (such as reading-order `\input` traversal and BOM-preserving offsets) were inspired by the MIT-licensed `Mangluu/overleaf-comments-export` project and your original `qchi2023/overleaf-comment-extractor` script.
