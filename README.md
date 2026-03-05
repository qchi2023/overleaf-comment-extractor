# Overleaf Comment Exporter

Extract all comments and highlighted text from any Overleaf project. Overleaf doesn't support exporting comments — this script does it via the browser console.

## What It Exports

- All **unresolved** comment threads (author, date, message)
- All **highlighted text** that comments are attached to (in document order)
- Downloads everything as a text file

## Usage

1. Open your Overleaf project in the browser
2. Click the **Review** icon (speech bubble) in the toolbar to open the comments panel
3. Press **F12** → click the **Console** tab
4. If prompted, type `allow pasting` and press Enter
5. Paste the script from `extract_comments.js` and press Enter
6. A file called `overleaf_comments_export.txt` will download automatically

## How It Works

1. **Fetches comment threads** from Overleaf's internal API (`/project/{id}/threads`)
2. **Filters** to only unresolved (active) comments
3. **Auto-scrolls** through the entire document to find all highlighted text (class `.ol-cm-change-c`)
4. **Deduplicates** and saves both lists to a downloadable file

The project ID is auto-detected from the browser URL — no configuration needed.

## Limitations

- Requires an active Overleaf session (must be logged in)
- Comments and highlighted texts are listed separately — Overleaf does not expose thread IDs in the editor DOM, so direct linking is not possible
- Only works with Overleaf's Source Editor (CodeMirror 6)
- Very short highlighted fragments may be missed during auto-scroll

## Output Format

The exported file contains two sections:

**Comments section** lists each unresolved comment with author, timestamp, message, and thread ID.

**Highlighted texts section** lists all commented text in document order.

## License

MIT
