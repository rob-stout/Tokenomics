# Safari 17 fallback for Gemini and Leonardo (D4 / X3-7)

Branch `fix/safari17-fallback`, cut from `fix/bug-audit`. Code commit `bb0294f`.

## The problem

`gemini-main` and `leonardo-main` have to run in the page's own JavaScript world.
The manifest asks for that with `"world": "MAIN"`, but Safari only honours that key
from Safari 18. The Safari app runs on macOS 14, which ships Safari 17, so on Safari 17
Gemini never reads and Leonardo's token capture does nothing.

## What the compatibility sources say

From MDN browser-compat-data, read from the raw JSON on 2026-12-04:

| Feature | Safari |
|---|---|
| manifest `content_scripts.world` | 18 |
| `scripting.registerContentScripts` | 16.4 |
| `RegisteredContentScript.world` | 16.4 |
| `RegisteredContentScript.persistAcrossSessions` | 16.4 |
| `scripting.executeScript` `world: MAIN` | 15.4 |
| `scripting.ExecutionWorld` enum object | 27.2. Before that, the values work but the enum object is missing. |

- BCD manifest data: https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/manifest/content_scripts.json
- BCD scripting data: https://raw.githubusercontent.com/mdn/browser-compat-data/main/webextensions/api/scripting.json
- An Apple engineer confirmed MAIN-world support in `registerContentScripts` from Safari 16.4: https://developer.apple.com/forums/thread/728849 (the person who asked was unsure it worked)
- WebKit added manifest `world` support in March 2024 (275909@main): https://bugs.webkit.org/show_bug.cgi?id=270748

The planned claim holds. `registerContentScripts` with `world: "MAIN"` should work on
Safari 17. Gotcha: the code passes the plain string `'MAIN'`, because
`scripting.ExecutionWorld.MAIN` is `undefined` before Safari 27.2.

## Design: one route on every Safari version

The Safari build does not try to detect which route works. It always uses runtime
registration:

- `build.mjs --safari` takes the two `world: "MAIN"` entries out of the Safari manifest,
  adds `scripting` to its permissions, and passes the removed entries to the Safari
  `background.js` as a build-time constant.
- On every service-worker start, `background.ts` calls `registerMainWorldScripts`
  (`src/main-world-scripts.ts`):
  - Scripts not yet registered get registered with `persistAcrossSessions: true`.
  - Already-registered ones are left alone, or updated if their definition changed in an
    extension update.
  - A "duplicate id" error from a racing worker wake is ignored when the scripts turn out
    to be registered.

Why not detect Safari 17 and fall back only there:

- **No double injection by construction.** No Safari manifest declares these scripts,
  so a page can't get a manifest copy and a registered copy.
- **No detection needed.** Nothing on the extension side reliably tells Safari 17 from
  18. The `ExecutionWorld` enum only appears in 27.2, and checking an unrelated API is
  version sniffing in disguise.
- **Testable here.** Testing on current Safari exercises the same code Safari 17 runs.
  With a version-gated fallback, the fallback would only run on Safari 17, which nobody
  here can test.

Cost: Safari 18+ also moves from the manifest route to the registered route, so it needs
a fresh live check too.

**Second line of defence.** Both MAIN scripts already had a `window` guard flag. They
are idempotent if the same script runs twice in one page. New tests lock that in.

**Consent is unchanged.** The registered scripts are the same files, gated by
`consent-gate.ts`. The ISOLATED relays (`gemini-watch`, `leonardo-watch`) stay in the
manifest and post GO only after the user agrees.

**Chrome / Edge are untouched.**
- The constant is `null` for them, so esbuild drops the block.
- `dist/manifest.json` is byte-identical to the parent commit.
- The whole `--store` output, which is what the Chrome Web Store and Edge Add-ons get,
  is byte-identical.
- Dev `dist/background.js` differs only in minified local names. Built without name
  minification, it is byte-identical.

## Safari permission list changed

The Safari manifest now asks for `storage`, `alarms`, `nativeMessaging` and
**`scripting`**. This is new for App Store review. Host permissions are unchanged.

## Verification (run)

- `npm run typecheck`: clean.
- `npm test`: 383 passing (372 before + 11 new in `src/main-world-scripts.test.ts`).
  - The new tests cover: route selection, already-registered handling, the
    registration race, real failures still reported, no double run (both real bundled
    scripts run twice in one fake page), and consent gating (no Gemini request and no
    Leonardo token posted before GO, nothing after STOP).
  - Mutation check: removing the Gemini gate check or the Leonardo guard makes the
    matching test fail.
- `node build.mjs`, `--store`, `--safari` all build. Diffs as described above.
- `build-tests.mjs` now keeps `esbuild` external so a test can bundle the real MAIN scripts.

## Not verified

Safari 17 isn't available on this Mac (macOS 27), and no Safari was run at all. Nothing
here proves it works in a real Safari.

### On Safari 17 (macOS 14)

1. Build with `node extension/build.mjs --safari`, then build and run TokenomicsSafari.
   Enable the extension and allow gemini.google.com and app.leonardo.ai.
2. In the extension's background inspector (Develop menu), run
   `await browser.scripting.getRegisteredContentScripts()`. It should list `gemini-main`
   and `leonardo-main` with `world: "main"` (Safari reports it in lower case). Check the console for
   "could not register MAIN-world scripts".
3. Before agreeing to consent, open gemini.google.com. The Network tab should show no
   `batchexecute?rpcids=jSf9Qc` request.
4. Agree, reload Gemini. Within about 20 s, one `jSf9Qc` request should appear and
   Gemini usage should show in the popup and the Mac app.
5. On app.leonardo.ai, use the site. Leonardo usage should appear. In the page console,
   `window.__tokenomics_leonardo_active__` should be `true`, which only holds if the
   script ran in the page world.
6. Quit and reopen Safari, then repeat step 2. The scripts should still be registered,
   with no errors.

### On current Safari (18+)

- Repeat steps 2 to 6. This route replaced the manifest route here too.
- Also confirm the guard flags are set once and there is a single `jSf9Qc` request per
  load.
- Confirm "Stop reading" stops further `jSf9Qc` requests.

### Open questions

- **Run timing.** Does Safari run registered `document_start` scripts before the page's
  own scripts, the way it does for manifest scripts? Leonardo's fetch hook needs that to
  see early requests. Later GraphQL calls would still be caught.
- **Script ids.** Safari's handling of script ids in `getRegisteredContentScripts` output
  is assumed to match Chrome's.
