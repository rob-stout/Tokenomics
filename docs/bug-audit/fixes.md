# Fix list (after three audit rounds)

Details, evidence, suggested fixes and tests-to-add for every ID are in the round files in
this folder. Where rounds disagree, the LATEST round wins (round 3 > round 2 > round 1).
Fix everything critical, high and medium in your package. Fix a low item when the change
is small and safe; otherwise skip it and say why. Do not "fix" NEEDS-LIVE-CHECK items by
guessing at the provider's behaviour; a defensive change that is right either way is fine.

## Package EXT — extension/ (branch fix/audit-ext)
Bridge/consent: C1 (send whole-second UTC dates; this also repairs shipped Mac builds),
C2 (honour ok:false), CD2-1 (normalise dates, drop non-finite numbers), CD2-2 (extension
side), CD2-4 (extension side), C5, C6, M3-3, D3, D8 (+ heartbeat refilling storage without
consent), D9, D12.
Readers/UI: D1, D2, D5, D10, D11, X3-1, X3-3 (only what is safe), X3-4, X3-5, X3-9.
Sources: round1-extension.md, round1-bridge.md, round2-bridge-extension.md, round3-extension.md, round3-mac.md (M3-3).

## Package MACBRIDGE — Mac side of the bridge (branch fix/audit-macbridge)
C1 (Swift side: accept fractional and whole-second dates on every macOS; applies to the
Chrome/Edge host and the Safari handler), CD2-1 (decode snapshots one by one), C3, C4,
C7, CD2-2 (Mac side), CD2-4/CD2-5, CD2-6 (only if a clear rule exists), M3-1, X3-6.
Files: TokenomicsBridge/, bridge wire types, WebCompanionService/Provider,
MacSideStateExporter, NMHManifestInstaller, TokenomicsSafariExtension/, the exporter
wiring in TokenomicsApp.swift.
Sources: round1-bridge.md, round2-bridge-extension.md, round3-extension.md, round3-mac.md.

## Package MACDATA — providers, polling, usage view model (branch fix/audit-macdata)
A1, A2, A3, M3-4, A2-1, A4, A2-3, A5, A7, A8, A9, A10, A12, A13, A14, A16 (tolerant
decode), A2-2, A2-5, M3-2, M3-5, the unnumbered connector/poll gap in round3-mac.md.
A6/B5 (widget file rewritten and reloaded when nothing changed) belongs here: the write
path is in the data layer.
Sources: round1-app-data.md, round2-app-data.md, round3-mac.md.

## Package MACUI — views, notifications, widgets, app shell (branch fix/audit-macui)
B1, B2, B3, B4 (= A2-4), B6, B7, B8, B9 (narrow form), B10, B11, B13, B2-2, B2-3, B2-4,
M3-6, A2-8 (tests that assert nothing), missing accessibility labels on icon-only
controls. NotificationService belongs to this package.
Sources: round1-app-ui.md, round2-app-ui.md, round2-app-data.md (A2-4, A2-8), round3-mac.md.

## Not for the fix agents: owner decisions and live checks (Rob)
- C1 needs one run on a macOS 14 or 15 machine to confirm (fix goes in regardless).
- D4 / X3-7: Safari 17 can't run world:MAIN scripts. Raise the Safari app's minimum to
  macOS 15 / Safari 18, or build a fallback?
- CD2-3: Edge Add-ons listing is still 1.1.2; needs a store upload.
- C8: the dev extension ID is allowed in production host manifests.
- X3-2: Safari users who haven't granted site access are told to "Sign in".
- A15 / B2-5: Smart mode ranks by the short window only; design doc says "most constrained".
- A2-6: Claude per-model weekly caps are display-only by design (2aa71e0).
- Live checks: A11, A16, B12, B14, B2-6, B2-7, D6, D7 and the lists at the end of
  round3-mac.md and round3-extension.md.
