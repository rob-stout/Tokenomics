# Windows parity log

Baseline: tag `windows-base-1` = `feat/cursor-sand-usage` (653cc72) + `release/extension-1.1.6` (7065472) + `origin/main` (a972e1a).

## Baseline test results (2026-12-30, on the Mac)
| Suite | Result |
|---|---|
| Swift unit (`Tokenomics` scheme) | Passed; opt-in render tests skipped |
| Extension (`npm test`, typecheck, bundle checks) | 880 of 880 passed |
| Swift integration (`TokenomicsIntegration` scheme) | **Known failure, already on the Mac branch:** doesn't compile. `FakeNotificationCenter` still implements `notificationSettings()`; the protocol now needs `authorizationStatus()` |

## Phase 0 experiments (2026-12-30)
Run on GitHub's `windows-2025` (x64, Windows Server) and `windows-11-arm` (Windows 11) by `spikes/machine-probe`. Runs: [Windows workflow](https://github.com/rob-stout/Tokenomics/actions/workflows/windows.yml).

| Can GitHub's machines show it? | x64 | ARM64 |
|---|---|---|
| Window, WebView2, Segoe UI Variable Text/Display | Yes | Yes |
| Tray icon added, position readable | Yes | Yes |
| Package signed, installed, launched, removed | Yes | Yes |
| Toast accepted by Windows (not seen on screen) | Yes | Yes |
| Screenshots | Yes | Yes, after closing the first-run screen |
| Remote control of WebView2 for tests | Yes | Yes |
| Acrylic and rounded corners | **No** (drawn flat and square; likely no real graphics card) | **No** |
| Widgets panel | **No** (Windows Server) | **No** (opens, never finished loading) |

| Experiment | Result |
|---|---|
| Packaged bridge | Pass. Chrome for Testing and Edge, typical 73-185 ms. One slow first message in Chrome on ARM64 (2,488 ms; 423 and 368 ms in the other runs), cause unproven. Clients must tolerate a slow first reply |
| 1,500 launches | Pass. No failures, no leftover processes. One ARM64 run ended with higher section and paged-pool counts; it didn't recur in later 1,000-launch runs with checkpoints |
| Flyout | Pass on function: warm open about 30 ms, 110-118 MB. First cold open 2.4-7.8 s on these machines. Look and flash go to a tester (T04) |
| CLI installs | Pass. Claude Code and Codex installed from the packaged app and ran. A plain child process already runs outside the package; `DESKTOP_APP_BREAKAWAY_OVERRIDE` forces it *inside*, so don't use it |
| Widget | Provider starts on both. It reaches the widget service on x64 once Microsoft's Widgets Platform Runtime is installed. That install failed on ARM64. Card display and pinning go to a tester at Phase 4 |

Things to carry forward:
- Claude Code's installer doesn't add `%USERPROFILE%\.local\bin` to PATH. Look there directly.
- The package root needs `Microsoft.Windows.Widgets.winmd`.
- The widget runtime may be missing: treat that as "no widgets", never as a crash.
- Removing the package leaves the excluded registry keys behind (T22, T23).

## Mac changes since the baseline
None yet.

## Features
Behaviour IDs are in `BEHAVIOURS.md`, screen IDs in `SCREENS.md`, test IDs in `TESTS.md`. A row passes only with a linked result, screenshot and package hash.

| Feature | Mac behaviour | Screens | On Windows | Phase | Tests | Result |
|---|---|---|---|---|---|---|
| Provider list, names, brands, errors | F01-F05, F09, F10, F43, F44 | - | Same | 1 | T01 | Not started |
| Pace, reset text, cleared resets | F06-F08 | S20-S25 | Same; time zone and language follow Windows | 1 | T01, T28 | Not started |
| Claude | F11, F13-F19 | S54 | Reads the credentials file only; Keychain handling (F12) dropped | 1-2 | T01, T08-T10 | Not started |
| Codex | F20-F23 | S55 | Same; keyring users show as signed in | 1-2 | T01, T08, T15 | Not started |
| Gemini CLI | F24-F26 | S39, S56, S69-S72 | Same | 1-2 | T01, T08 | Not started |
| Copilot | F27-F31 | S57-S59 | `gh` found on PATH or in its install folder | 1-2 | T01, T08 | Not started |
| Cursor, Grok Bot | F32-F36 | S40, S60, S61 | Windows database path; bundled SQLite | 1-2 | T01, T08, T13 | Not started |
| ElevenLabs, Stability, Runway | F37-F40 | S62-S64 | Same | 1-2 | T01, T08, T40 | Not started |
| Eight web pools | F41, F42 | S26, S27, S65, S66 | Same | 1-3 | T01, T16 | Not started |
| Detection and finding tools | F46, F47, F107 | - | PATH and known folders; time limit added for `gh` | 2 | T14, T45 | Not started |
| Consent | F48 | S125-S134 | "Before we look" replaces the Keychain steps | 3, 6 | T45 | Not started |
| Polling, idle, wake, network, throttle | F49-F55 | S12, S73-S76 | Same | 1-2 | T10-T12, T27 | Not started |
| Error states and cached numbers | F56-F59 | S28-S38 | Same; S34-S36 (Keychain) dropped | 2 | T09, T11 | Not started |
| Tray rings | F60-F62 | S01-S09, S80, S81 | Drawn icon; % on hover. A tie goes to the first service in the user's order | 1-2 | T02-T05 | Not started |
| Popover | F45, F58 | S10-S19, S41-S53, S77, S103 | Flyout; same order and content | 1-2 | T04, T06, T29 | Not started |
| Order and visibility | F69-F72 | S50, S111 | Drag plus Alt+arrows | 2-3 | T07 | Not started |
| AI Connections | F45, F90, F91, F113 | S106-S124 | Keys in Credential Manager; S120, S121 dropped | 1-2 | T06, T40 | Not started |
| Browser bridge | F73-F82 | - | Alias, registry keys, files in LocalState | 3 | T16-T19, T21, T22 | Not started |
| Extension asks the app to refresh | F83 | - | Dropped: never triggered on the Mac either | - | - | Dropped |
| Browser registration | F84 | - | Registry keys per browser | 3 | T16, T22, T50 | Not started |
| Alerts | F63-F66, F68 | S86-S88, S94, S98-S101 | Windows toasts | 1 (rules), 5 | T24, T25 | Not started |
| Ready-again celebration | F67 | S82-S85, S201 | Same | 5 | T47 | Not started |
| New-tool nudge | F88 | S67, S68 | Same, only after consent | 5 | T45 | Not started |
| Links | F89 | - | Same | 5 | T37 | Not started |
| Launch at login | F110 | S92, S93 | "Start with Windows", off by default | 5 | T26 | Not started |
| Text size, Color, How It Works, About, grouping | F114, F116 | S90, S91, S102-S105, S225 | Same, plus the problem report | 5 | T06 | Not started |
| Updates | F115 | S78, S89, S95, S96 | Store updates; the Mac update rows dropped | 5 | T21 | Not started |
| Onboarding and setup plan | F92-F94, F102 | S125-S192 | Same flow; Homebrew steps (S146, S170, S185-S187) dropped | 6 | T39, T48, T49 | Not started |
| Guided installs and sign-in | F95-F101, F104-F106 | S142-S190 | Official Windows commands in a visible terminal | 6 | T39 | Not started |
| Homebrew | F103 | S146, S170 | Dropped: not used on Windows | - | - | Dropped |
| Widgets | F85-F87 | S202-S217, S219-S223 | Widgets panel; extra-large (S218) dropped | 7 | T41 | Not started |
| Beta features section | - | S97 | Dropped: a second copy of the Group by Company switch | - | - | Dropped |
| Siri, Shortcuts | F119 | S224 | Dropped | - | - | Dropped |
| Share | - | S45 | Windows share sheet | 2 | T04 | Not started |
| Demo mode and debug menu | F108, F109 | S79, S197-S201 | Debug menu in prerelease builds; demo mode in every build | 3 | T44 | Not started |
| Uninstall | F111, F112 | S193-S196 | Reset Tokenomics, then Windows uninstall | 3 | T22, T23 | Not started |
| Test isolation | F117, F118 | - | Tests use a separate settings store | 1 | all | Not started |
| Mac window plumbing | F120 | - | Dropped: a normal tray click | - | - | Dropped |
