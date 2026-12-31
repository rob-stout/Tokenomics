# Windows parity log

Baseline: tag `windows-base-1` = `feat/cursor-sand-usage` (653cc72) + `release/extension-1.1.6` (7065472) + `origin/main` (a972e1a).

## Baseline test results (2026-12-30, on the Mac)
| Suite | Result |
|---|---|
| Swift unit (`Tokenomics` scheme) | Passed; opt-in render tests skipped |
| Extension (`npm test`, typecheck, bundle checks) | 880 of 880 passed |
| Swift integration (`TokenomicsIntegration` scheme) | **Known failure, already on the Mac branch:** doesn't compile. `FakeNotificationCenter` still implements `notificationSettings()`; the protocol now needs `authorizationStatus()` |

## Mac changes since the baseline
None yet.

## Features
One row per feature, added before Phase 1.
