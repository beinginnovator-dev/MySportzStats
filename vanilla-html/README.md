# MySportStats - HTML + Vanilla JS

A lightweight, offline-capable sports statistics tracker for teams, players, and matches.

## Features
- Create multiple teams with player rosters
- Add players (name + number) and save them all in one go
- Create matches between teams with explicit Save
- Live scoring with goals/assists (+/-) and explicit Save Scoring
- Player stats tables (no overlapping text)
- Last viewed page is restored when the app is reopened / reloaded
- All data stored in localStorage (persists across sessions)

## Bug Fixes Addressed
1. **Player names overwritten on 3rd team**: Each team gets its own deep-cloned player objects with unique IDs. No shared references.
2. **Players not saved on first attempt**: All player inputs are collected and saved together when you click "Save Team".
3. **Always opens Scoring page**: Current page is saved to localStorage and restored on load.
4. **Player name overlaps stats in tables**: CSS uses controlled widths, padding, `white-space`, and `text-overflow` so names and stats stay separate.
5. **Match entries change automatically**: All match and scoring data is only persisted when you click the explicit Save buttons.

## How to Use
1. Open `index.html` in a browser (or serve the folder with any static server).
2. Create teams and add players.
3. Create matches.
4. Go to Scoring, select a match, adjust stats, then click **Save Scoring**.
5. View aggregated stats on the Stats page.

Data is automatically saved to the browser’s localStorage under the key `mysportstats_v1`.

## Files
- `index.html` – Structure
- `style.css` – Styling (including non-overlapping stats tables)
- `app.js` – All logic
- `manifest.json` – Basic PWA support

## Notes
- Works fully offline after first load.
- No external libraries.
- Designed to be simple and free of the common mutation / reference bugs that cause player data to overwrite or fail to save.
