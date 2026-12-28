# Tests

- **Purpose:** Automated verification of `manifest.json`, read-only HTTP-method enforcement in `src/extractor.js`, and all parsing, anchoring, filtering, and Markdown/JSON rendering in `src/core.js`.
- **Run command:** `node --test tests/core.test.js`
- **Dependencies:** Node.js built-in `node:test` and `node:assert/strict` (zero third-party packages).
- **Caveat:** Tests use mock Overleaf payloads; live verification against a real Overleaf project tab happens after loading the extension unpacked in Chrome, Edge, or Firefox.
