# Scripts

- **Purpose:** Regenerates square toolbar PNG icons (`16x16`, `48x48`, `128x128`) from `../icons/overleaf-o-logo-primary.png`.
- **Script:** `generate_icons.py` (uses Pillow `PIL.Image` with `Resampling.LANCZOS`).
- **Outputs:** `../icons/icon16.png`, `../icons/icon48.png`, `../icons/icon128.png`
- **Regeneration:** `python3 scripts/generate_icons.py`
- **Status:** Final helper script.
