# Changelog

Every version that reached main (the live site). Newest first.

## v1.4.2 — 2027-01-01

- Load the restricted Firebase web key from the deployment configuration

## v1.4.1 — 2027-01-01

- Bundle all 2,096 pronunciations, balance their volume and make browser speech opt-in

## v1.4.0 — 2027-01-01

- Settings: the browser's own voice can be turned off
- Pronunciation: stopping a clip that is still loading no longer reads the old name aloud
- Screen readers hear each question and whether the answer was right
- Keyboard access: tab reaches every button outside a quiz, and focus survives redraws
- Unit tests for the kana input and theme colour maths (npm test)

## v1.3.0 — 2026-12-24

- All 217 themes retuned for readable text, borders and maps; the old colours are a switch away
- Faster first load: font files are no longer packed into the CSS (about 40% smaller)
- Add-on hooks for dev-only extras; memos stay folded outside 学習

## v1.2.0 — 2026-12-05

- Releases: npm run release bumps, tags, writes the changelog and fast-forwards main
- ふりかえりマップ: pick a miss to see its arrow, the rest of the map steps back
- Settings: resets move to a 危険ゾーン at the bottom, with a themed confirm dialog
- README and credits: map layers, the new 色分け views, layer data sources

## v1.1.0 — 2026-12-05

- First tagged version. Earlier history is in `git log`.
