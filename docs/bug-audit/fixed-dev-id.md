# Fixed: dev extension ID in production (C8) and Smart mode wording (A15 / B2-5)

Branch `fix/dev-extension-id` (cut from `fix/bug-audit`).

| Item | Status | Commit |
|---|---|---|
| C8: dev ID allowed in shipped builds | FIXED | e7631a9 |
| A15 / B2-5: docs said "most constrained" | DOCS FIXED (behavior kept) | fd0c130 |

## C8

**Change:** `NMHManifestInstaller` now has `storeOrigins` (Chrome Web Store `nolficmmhjkgmoclepbclpmefilhlejl`, Edge Add-ons `akeboakoapnlcliaebljgefnihpmohhk`), `devOrigin` (`gcjaebikgcbccgbnbcimccflcgoeefio`) and a pure `allowedOrigins(includeDev:)`. The build picks the flag with `#if DEBUG` (the same split `BuildInfo` uses), so Release builds, including beta DMGs, write only the two store IDs. `install(appSupportURL:bridgePath:origins:)` takes the list so tests can run the Release case.

**Upgrade:** `installAll()` runs on every app launch and rewrites any manifest whose bytes differ from what it would write. A manifest listing three IDs differs from the new two-ID manifest, so the first launch of the new release replaces it in every browser folder it manages. Covered by `testManifestWithDevID_rewrittenByReleaseInstall`.

**Where the dev ID appeared:**
- `Tokenomics/Services/NMHManifestInstaller.swift`: now Debug-only.
- `TokenomicsTests/NMHManifestInstallerTests.swift`: existing test renamed to say it checks the Debug list; three tests added (release list excludes it, debug list includes it, stale manifest rewritten).
- `docs/bug-audit/round1-bridge.md`, `round2-bridge-extension.md`: the finding itself; left as is.
- `docs/publishing/marketing/in-app-copy-updates.md:156,161` and `chrome-web-store-listing.md:221`: old pre-launch checklists that say the app allows only the dev ID. Out of date, not changed.
- `extension/src/manifest.json` `key`: kept. Unpacked builds need it for the dev ID.

**Bridge host:** `TokenomicsBridge/` does not check the caller origin (Chrome passes it as an argument; the bridge ignores it). The browser enforces `allowed_origins`, so nothing changed there.

**Store zips:** `build.mjs --store` and `--safari` delete `key`. The current and archived Chrome and Edge zips in the release folder (1.0.0 through 1.1.5) have no `key` in `manifest.json`.

## A15 / B2-5

- `docs/case-study-narrative.md`: "always show the most constrained provider" is now "always show the provider with the highest short-window (5-hour) usage".
- `docs/portfolio-log.md`: "the most constrained of three providers" is now "whichever of three providers has the highest short-window (5-hour) usage".

No code comment said "most constrained". Code unchanged.

## Verification

- `xcodebuild test -scheme Tokenomics -destination 'platform=macOS'`: 958 passed, 3 skipped, 0 failed (baseline 956; +3 new, 1 renamed).
- `xcodebuild build -scheme Tokenomics -configuration Release CODE_SIGNING_ALLOWED=NO`: succeeded. The Release compile has no `-DDEBUG`; the test build does.
- The Release app was not run, so its written manifest was not observed directly.
