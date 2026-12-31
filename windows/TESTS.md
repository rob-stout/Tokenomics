# Windows test matrix

L = logic tests, U = rendered screens, C = GitHub Windows machine, P = tester on a real PC.

| ID | Scenario | Where | Pass |
|---|---|---|---|
| T01 | Golden data | L | 100% match |
| T02 | Tray icon, all sizes and states | U, P | Matches approved images; readable at 16 px |
| T03 | Explorer restarts | C, P | One icon returns within 5 s |
| T04 | Click, Esc, click outside | C, P | Opens and closes correctly, no reopen |
| T05 | Hidden-icon area, auto-hide taskbar | P | Flyout stays on screen |
| T06 | All screens and states | U | No clipping; text ≥4.5:1, bars ≥3:1. Accepted by Rob on 2026-12-31: in Transparent light mode the used bar (2.4:1) and outer ring (2.8:1) are lighter; the percentage is always written beside the bar and on hover |
| T07 | Reorder by mouse and keyboard | U, C | Survives restart |
| T08 | Each provider, normal reading | L, C | Equals fixture |
| T09 | 401 | L, C | Fix shown; credential file byte-identical |
| T10 | 429 with and without Retry-After | L | Same waits as Swift, max 1 h |
| T11 | 5xx, timeout, bad data, offline | L, C | Last reading kept with its age |
| T12 | Late reply after a newer one | L | Newer stays |
| T13 | Cursor database locked or 2 GB | C, P | Reads; file unchanged |
| T14 | No AI tools installed | C, P | Helpful empty state |
| T15 | Codex keyring sign-in | C | Signed in; secret not read |
| T16 | Chrome and Edge round trip | C, P | Data within 5 s |
| T17 | Older extensions 1.1.5 and 1.1.6 (installed, or messages replayed) | C | Sync works; wording limits recorded |
| T18 | Malformed, oversized, wrong-ID messages | L, C | Rejected; state unchanged |
| T19 | 20 writers at once | C | Valid file, no lost update |
| T20 | Install as a standard user | P | No admin prompt |
| T21 | Store update while running; bridge used before the app opens | P | Settings, icon and browser link survive |
| T22 | Uninstall without Reset | C, P | Only listed keys remain; extension calm; reinstall repairs |
| T23 | Reset, then uninstall | C, P | Nothing of ours left; other tools untouched |
| T24 | Alert crossing, limit, re-arm | L, P | One toast per crossing |
| T25 | Toast click, Do Not Disturb | P | Right service opens |
| T26 | Start with Windows | C (state), P (restart) | Matches the setting |
| T27 | Sleep across a reset | P | One refresh within 60 s |
| T28 | Time-zone and clock change | L | Correct countdowns |
| T29 | 100-300% scaling | U, P | Sharp, no clipping |
| T30 | Two monitors, mixed scaling | P | Opens on the right screen |
| T31 | Light, dark, live switch | U, P | Updates within 1 s |
| T32 | High contrast, reduced motion | U, C | All information visible |
| T33 | Keyboard only; axe and Axe.Windows | U, C | Everything reachable; zero errors |
| T34 | Narrator | P | Names and values spoken |
| T35 | Fake-secret search | L, C | Zero hits |
| T36 | Page tries unknown command or outside link | C | Blocked |
| T37 | Hostile `tokenomics://` links | L, C | Ignored |
| T38 | Release build with debug overrides set | C | No open port |
| T39 | Setup for each CLI service: succeed, cancel, retry, no winget | C (stubs), P (real) | Correct state each time |
| T40 | API keys: valid, invalid | C, P | Saved or explained |
| T41 | Widgets S/M/L, app closed, themes | C (card data), P | Correct data and age |
| T42 | 24-hour run | P | ≤10% memory growth |
| T43 | Certification Kit; package ≤150 MB | C | No required failure |
| T44 | Reviewer path from listing notes only | P | Demo data in under 2 minutes |
| T45 | Skip, close, setup link, update, nudge without consent | L, C | Zero provider files, processes or requests |
| T46 | Extension "Stop reading and delete my data" | L, C | Gone from file, app and widget |
| T47 | Reset after a reached limit | L, P | One "ready again" toast and celebration; none if muted |
| T48 | Fresh PC, listing to first number, no help | P | Claude under 2 min; ChatGPT with extension under 5 min |
| T49 | Setup abandoned, or icon lost | C, P | Opening from Start shows the window and resumes |
| T50 | Unsupported browser, or tools only in WSL | C, P | Explains it; no endless waiting |
