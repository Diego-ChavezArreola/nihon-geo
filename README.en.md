# 日本geo

[日本語](README.md) | English

**Live beta:** https://diego-chavezarreola.github.io/nihon-geo/

A Japanese geography memory game with a monkeytype-style UI. The whole interface is in Japanese.

```
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests: kana input, colour maths (Node 22.18+)
```

## Modes

| Home card | What you do |
|---|---|
| **県** | 47 prefectures |
| **市区町村** | 1,741 municipalities. Pick which prefectures to include, whether designated cities count as one city or as separate wards (政令市＝市 / ＝区), and whether to include the Northern Territories villages |
| **ランドマーク** | 131 landmarks across all 47 prefectures, shown as pins. After every answer a card shows a photo, a Wikipedia summary and an embedded Japanese YouTube video |
| **自由探索** | Free roam. Switch between prefecture and municipality borders, show or hide landmarks and name labels, hover to see names, click for details, and search by kanji, kana or romaji |

Each quiz has four modes (旗 is available for 県 and 市区町村 only):

- **クリック**: a name is shown and you click the place on the map.
- **旗**: only the flag is shown. You click the place it belongs to, and its name is revealed after you answer.
- **読み方**: you select the place on the map, then type its reading in romaji. The app converts it to hiragana itself and reads keys from `KeyboardEvent.code`, so the OS IME and its predictive conversion never get involved.
- **読みだけ**: reading only. The name is shown and you just type its reading; nothing to click. The map highlights the place so you see where it is, and strikes work as usual.
- **ハードコア** (hardcore): no strikes. One miss (or skip) ends the run; your score is the no-miss streak.
- **かんたん**: answered places stay green or red. Clicking a filled place briefly shows its name.
- **むずかしい**: the fill fades after a moment, so you have to remember what you've already answered.
- **学習** (study): not a test. スタート opens the map (自由探索 with 学習 switched on; press `l` in 自由探索 to toggle it) with a **study list** on the left: every place in the chosen scope, in 北から順 order (prefectures, then each prefecture's towns, in rows from north to south read left to right) or shuffled, grouped by prefecture with fold-able headings. Click any place in the list or on the map to open its card with the **記憶メモ** pad for mnemonics: draw with 8 colours and 3 sizes, erase, stamp the place's shape, its flag or a photo (the mouse wheel resizes a stamp before you place it), and write notes. Tick places off as **覚えた**; ticked places turn green on the map and the list shows progress per prefecture. ↑/↓ step through the list, Enter ticks the current place and moves on, space toggles the tick, `m` jumps to the notes. Memos (IndexedDB) and ticks (localStorage) are kept per place, so they show up in every list and in 自由探索. The list's footer starts a test (かんたん) on the whole list or only on the ticked places.

**GeoGuessr:** the 学習 list has a GeoGuessr row. Its link opens Sumomo's 「市町村学習用マップ」 on GeoGuessr (one location per municipality, chosen so the town's name is visible without moving): the prefecture's own map when the list is one prefecture, a regional map when it is exactly one region (東北・関東・中部・近畿・中国・四国・九州沖縄: Sumomo's locations merged per region and published from this project's `geoguessr-regions/` files, credited to Sumomo), otherwise the whole-country map. With the dev server, 全部 / まだ also rewrite a map-making.app map 「日本geo 練習」 with just the list's places (or the ones not ticked yet) and offer a GeoGuessr JSON for GeoGuessr's Map Maker → Import. Those places come from a base map 「市区町村」 holding the same 1,741 Sumomo locations, tagged with prefecture, name and code (京都府久御山町 has no location in the source). The dev-server part (`vite.config.js`) needs `MMA_API_KEY`, `MMA_BASE_MAP` and `MMA_PRACTICE_MAP` in `.env.local`, so the key never reaches the page.

**Pronunciation:** after every answer the place name is played, and every answer and side panel has a 🔊 button (auto-play and volume are in 設定). On the public site each place has a pre-made text-to-speech clip (2,096 places). The pitch accent is set only where a dictionary (NHK, 大辞泉) lists one for that name and reading; every other place is read with the TTS default accent rather than a guessed one. In 設定 → 自分の音声サーバー you can point it at your own local audio endpoint in Yomitan's audio-source format (`http://127.0.0.1:5050/?term={term}&reading={reading}`, e.g. Yomitan's local audio server); the URL stays in your browser. Each place is looked up once, the first time it is played (one or two requests), and the answer is remembered in the browser, so replays never call the server again. With auto-play on, every new place you answer triggers a lookup, so be careful with endpoints that have rate limits or charge per request. Endpoints that browsers can't read (no CORS) won't work. Playback turns down louder clips to even out the volume. If a clip cannot play, the default is silence. To allow your device to read the name instead, turn on 設定 → 音 → ブラウザの音声. This option starts off even when upgrading from v1.4.0.

**Strikes:** a wrong click flashes yellow with a 「そこじゃないって！」-style message, and the third miss reveals the answer. You can set this to 1, 3 or 5 misses in 設定 or with `esc`. After each answer, the **詳しく** button opens a side panel with a photo carousel, the flag, facts and a Wikipedia summary. The same panel appears when you click a place in 自由探索.

**Recap map:** the result screen shows a map of your misses: the right place in red, the place you clicked in yellow, with an arrow from your answer to the right one. すべて adds the questions you got right. Clicking a row in the table flies there.

**Map:**

- `l` or the 🔒 button locks the map (no drag or wheel; clicks only answer).
- The 📍 button (or 設定 → 地図) glides the answered place to the centre, enlarges it, then goes back: off / only on misses / every answer.
- Camera moves are smooth: short hops glide, long ones zoom out and back in. Nothing animates when the system asks for reduced motion.
- In the 県 quiz, Okinawa's main island and the islands around it are shown magnified in a frame at the bottom right (the usual layout of maps of Japan) and slide back to their real place when you zoom out. The sea around Nagasaki's, Kagoshima's and Okinawa's islands is clickable too.
- In the 読みだけ (reading only) quiz the map either glides each place to the centre, or stays still and shows places too small to see in a magnifier lens at the bottom right (設定 → 地図).
- Name labels stay up and fade smoothly while you drag.
- `f` or the ふ button toggles furigana at any time (click mode and free roam).

**Cursor:** 設定 → カーソル offers crosshair, dot, ring or crosshair-dot in any colour and size, or your own image. It applies to the map only or to the whole site. The question name that follows the cursor during a test can sit to the right (default), left, above or below it.

**Memo pad:** any number of memos per place (one for the name, one for the flag, one for the shape…). Double-click a tab to rename it. ⛶ opens a big canvas (`esc` to go back).

**Free roam:** 🎨 色分け (`c`) colours municipalities by how their 市・区・町・村 is read (し / く / まち / ちょう / むら / そん), by type, by region, or by hand. The colours are made from your theme's own colours (main, caret and error first), soft enough to fill a map, and the two readings of 町 and of 村 get two tones of one colour. Click a legend entry to keep just those places in colour and grey out the rest (click again to go back). Search results are split into すべて / 同じ読み / 同じ名前 tabs (e.g. the 府中s that are read differently), can be limited to your study scope or the whole country, and light up on the map. Place cards link the **official website** (Wikidata), prefectures add **スーツ旅行** (Suit Travel) videos, and places sharing the name or reading are one click away.

**Your data:** 設定 → データ saves settings, personal bests, ticks, colours and memos to one JSON file and loads it back, no account needed.

When a municipality name appears more than once in the pool, the prefecture is shown with it (e.g. 府中市（東京都）). If the same name appears twice inside one prefecture (北海道の泊村 ×2), the 郡 and a distinguishing fact are shown instead.

Keys: `esc` command line (themes, sounds, fonts…), `tab` restart (in a quiz and on the result screen; elsewhere it moves between the buttons and `enter` presses them), `shift+enter` skip, `enter` submit or next, `1`–`4` pick a mode on the home screen, `/` search in free roam.

## Accounts and leaderboards

👤 in the header signs in (email + password, or Google); 🏆 opens the leaderboards. While signed in, each finished run is sent from the result screen (only your best per board is kept). There is a board per setting (category × mode × difficulty × count × scope) and an overall board (sum of your best points per board: correct answers × difficulty, easy 1 / hard 1.5 / hardcore 2, times accuracy, times a speed bonus of up to +50% at about 1 s per question). On each board, equal accuracy is ranked by time. Hardcore boards rank by streak.

Create a Firebase project, enable Email/Password and Google sign-in, and add the site domain to the authorized domains. Create a Firestore database and deploy `firestore.rules` after each rules change. Register a web app and copy its `authDomain`, `projectId` and `appId` into `src/firebase-config.ts`.

Set `VITE_FIREBASE_API_KEY` in the ignored `.env.local` for development and as a repository Actions secret for Pages. Without the key, local login and leaderboards stay disabled and the Pages build stops. Vite embeds the key in public JavaScript. Use a [restricted Firebase web key](https://firebase.google.com/docs/projects/api-keys) for the intended APIs and sites only. Keep server credentials out of all `VITE_` variables.

## Data (all pre-built in `public/data`)

| File | Source |
|---|---|
| `coarse.json`, `base.json`, `detail/XX.json` | MLIT 国土数値情報 行政区域 N03 (2026-01-01), projected to Lambert conformal conic, in three levels of detail: about 800 m for whole-country views, about 100 m when zoomed in a little, and about 15 m per prefecture when zoomed in close. The map switches between them automatically |
| `meta.json` | Readings from 総務省 全国地方公共団体コード |
| `landmarks.json`, `public/landmarks/*` | ja.wikipedia, Wikimedia Commons and Wikidata (CC BY-SA), plus YouTube video IDs |
| `wiki.json` | ja.wikipedia intro summaries for every prefecture and municipality (shown in free roam) |
| `media.json` | Photo galleries for every place. Photos come from the article's media list in page order, filtered to real photos, and are hot-linked from upload.wikimedia.org at standard thumbnail widths |
| `audio.json`, `public/audio/*` | **Not in this repository** (the clips are copyrighted dictionary and Forvo audio; the public site uses pre-generated speech). Locally: Native pronunciations for 1,487 places (all 47 prefectures and 20 designated cities, 1,306 of 1,898 municipalities, 114 of 131 landmarks; the rest are listed in `missing-audio.md`). Sources in order: a local Yomitan-style audio server (NHK, JapanesePod101, Shinmeikai, Forvo), a backup audio API for gaps, then forvo.com. NHK / Shinmeikai clips must match the place's reading. Forvo clips (native speakers, no reading attached) are used for every place of that name, except where we know which reading a clip uses (`FORVO_SAYS` in the script, e.g. 池田町 = いけだちょう, so 長野県池田町 いけだまち keeps TTS). Clips are screened for cut-off starts or ends, and where Forvo has several speakers the cleanest take is used. A bundled MP3 is available for every place |
| `flags.json`, `public/flags/*` | Prefecture and municipal flags: Wikidata P41, matched by 全国地方公共団体コード |
| `tts.json`, `public/tts/*` | Text-to-speech clips for the public site (2,096 places). `tts-gain.json` stores the playback level for each clip. The pitch accent is set only from a dictionary entry (NHK, 大辞泉). `scripts/tts-pitch.json` records the accent each clip was made with, so a re-run only remakes clips that are missing or whose accent changed |
| `sites.json` | Official websites of prefectures and municipalities: Wikidata P856, matched by 全国地方公共団体コード |
| `videos.json` | Suit Travel (スーツ 旅行) YouTube videos per prefecture: the channel's own search, scored by how clearly each title is about the prefecture (ride and hotel reviews and trips abroad rank low), embeddable videos only, up to three |

To rebuild everything:

```
# 1. download & unzip N03-20260101_XX_GML.zip (47 files) into <n03dir>
npm run data:map -- <n03dir> <workdir>
# 2. download the 総務省 code list xlsx
npm run data:meta -- <workdir> <code.xlsx>
# 3. landmarks (curated list in scripts/landmarks.list.mjs)
WIKI_CONTACT="you@example.com" npm run data:landmarks -- <workdir>
npm run data:landmarks:build -- <workdir>
# 4. municipality summaries
WIKI_CONTACT="you@example.com" npm run data:wiki
# 5. photo galleries + flags
WIKI_CONTACT="you@example.com" npm run data:media -- <workdir>
# 6. pronunciations from a local audio server (default http://127.0.0.1:5050/); the backup API is optional
npm run data:audio -- collect <workdir>
npm run data:audio -- check <workdir>      # open the printed URL: the browser screens the clips for cut-offs
AUDIO_BACKUP_URL=https://…/audio/list AUDIO_BACKUP_KEY=… npm run data:audio -- collect <workdir> --backup
npm run data:audio -- check <workdir>
#    forvo.com is behind Cloudflare: scan its word pages in a logged-in browser tab into <scandir>/forvo-list.json
#    + forvo-results.json (see the script header); this downloads the clips for places still without one
npm run data:audio -- collect <workdir> --forvo <scandir>
npm run data:audio -- check <workdir>
npm run data:audio -- apply <workdir>
# 7. TTS clips for the public site (accents from dictionaries; --dry only counts, --limit=N stops after N)
# For the default Animecards endpoint set AUDIO_BACKUP_KEY in the ignored .env.local.
# Omit --missing on both commands to include changes to existing accents.
npm run data:audio -- pitch <workdir> --missing
npm run data:audio -- tts <workdir> --missing --dry
npm run data:audio -- tts <workdir> --missing
npm run check:audio -- --write
npm run check:audio
# 8. official websites + Suit Travel videos
WIKI_CONTACT="you@example.com" npm run data:sites
npm run data:videos
```

`WIKI_CONTACT` (or `WIKIMEDIA_CONTACT`) goes into the User-Agent header for Wikimedia requests, which keeps you from getting rate-limited.

## Rendering

The map is drawn with WebGL2. Polygons are triangulated with earcut in background Web Workers (`src/meshworker.ts`), so opening a map or zooming into detail never freezes the page, and the overview meshes are built while the home screen is showing. Meshes are uploaded per prefecture, so a frame is a handful of draw calls. The whole-country view uses the 800 m overview geometry: about 49k triangles for all 1,741 municipalities, down from 338k. Only prefectures in or near the view get finer geometry. A Canvas 2D renderer takes over if WebGL2 isn't available. If the browser runs without hardware acceleration, the app shows a notice explaining how to turn it on (Chrome: Settings → System).

<a href="https://www.buymeacoffee.com/bakerjp"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="50"></a>

## Credits

The themes (187), click sounds and error sounds come from [monkeytype](https://github.com/monkeytypegame/monkeytype) (GPL-3.0). Icons are from Lucide (ISC), romaji conversion uses WanaKana (MIT), and fonts are served through Fontsource (OFL).
