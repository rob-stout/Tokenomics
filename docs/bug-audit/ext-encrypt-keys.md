# Extension: tokens in memory, API keys encrypted

Branch `feat/ext-encrypt-keys` (cut from `fix/bug-audit`). Not pushed or merged.

## What changed

| Secret | Before | Now |
|---|---|---|
| ElevenLabs Firebase token (`elevenLabsFirebaseToken`) | `storage.local`, plaintext | `storage.session` (memory only). In-memory variable in the worker if `storage.session` is missing. |
| Leonardo id token + user sub (`leonardoIdToken`, `leonardoUserSub`) | `storage.local`, plaintext | `storage.session`, same fallback |
| ElevenLabs / Leonardo pasted API key (`elevenLabsApiKey`, `leonardoApiKey`) | `storage.local`, plaintext | `storage.local` as `{v:1, iv, data}` (AES-GCM 256). The key is a non-extractable `CryptoKey` in IndexedDB `tokenomics-secrets` / `keys` / `apiKeyEncryption`. |

Other stored values were checked and are not secrets: usage snapshots, auth state, backoff timers, plan caches, `chatgptCaps`, `udioPool`, ChatGPT message log (time + model), Claude org id + plan, settings, bridge state, `nativeSnapshots`. The ChatGPT access token and the Leonardo session-endpoint token are fetched per poll and never stored. Suno's token never leaves the page.

- `src/secrets.ts`: polyfill-free encrypt/decrypt, IndexedDB key store, in-memory area, migration.
- `src/storage.ts`: token getters/setters use session storage; `setApiKey` encrypts (and checks consent before creating the key); `getApiKey` decrypts and returns null on any failure; `clearSecrets()`; `migrateSecrets()`.
- `src/background.ts`: runs the migration at every worker start; clears secrets when consent goes; new `API_KEY_STATUS` message (`saved` + `removed` notice); a failed encryption returns an error and stores nothing.
- `src/options/options.tsx`: asks the worker whether a usable key is saved instead of reading storage itself. The key is never shown, only "Connected with your API key". If the worker doesn't answer it says "Sorry, we couldn’t check the saved key. Reopen settings." and keeps Remove visible. If the migration removed a key it shows the removed-key notice (below).
- Consent copy v3 (`consent-copy.ts`, `CONSENT_VERSION = 3`).

## Migration

At each worker start: captured tokens in `storage.local` are deleted (not copied to session storage; they expire within the hour and the next site visit recaptures them). Plaintext API keys are encrypted in place, one write per key. Idempotent; an interruption leaves either ciphertext or the original plaintext, and the next start finishes.

If a key can't be encrypted (the key store can't be written), the plaintext key is **deleted**, never kept, and a non-secret flag `<storageKey>Removed` records why: `safari-update` (Safari build + `DataCloneError`, the Safari 17 bug) or `storage-error` (anything else). The options page shows the matching notice with the Remove button, which dismisses it; saving a key, Remove, or "Stop reading and delete my data" clears the flag.

Races: before each write (or deletion) the migration re-reads the key and the consent record and goes ahead only if the same plaintext and a consent record (any version) are still there. So a revoke, a Remove or a new save during the migration wins. If consent is gone it also deletes the key store, because `encryptSecret` may have created it after the revoke deleted it; `setApiKey` does the same. After each write it re-reads consent once more and, if a revoke landed in between, removes what it wrote (ciphertext or flag) and deletes the key store. Storage has no compare-and-set, so this narrows rather than closes the window.

No consent record at all (1.1.x saved keys without checking consent): the plaintext keys are deleted up front, before any encryption, so no key store is created before consent and no flag is written.

It runs with any consent record. During the v3 re-ask it encrypts a key the user already stored under v2; with nothing to migrate it creates nothing.

## Consent and revoke

- Token writes are gated by `hasConsent()` like `setProviderData`; `setApiKey` checks before creating the IndexedDB key.
- "Stop reading and delete my data" clears `storage.local`, `storage.session` and deletes the IndexedDB database (`indexedDB.deleteDatabase`, so a profile that never had a key doesn't get an empty one; a blocked delete resolves at once and completes when the other connection closes; an error after that is logged). The worker also clears its in-memory fallback when it sees consent go.
- `CONSENT_VERSION` 2 → 3: `isConsentGranted` is false for v2 records, so nothing is read or written until the user agrees again; `onInstalled` opens the consent page on update. Stored v2 data stays in `storage.local` (reused on agree, deleted by "Stop reading"). The bridge sends no readings meanwhile. Session storage is emptied by the update itself.
- Bridge: still sends only snapshots + settings (`SNAPSHOT_KEYS` in `bridge.ts`). No token or key reaches the Mac.

## Platform support (sources)

- `storage.session`: Chrome 102, Edge (mirror), Safari 16.4 (MDN browser-compat-data `webextensions/api/storage.json`). Chrome docs: held in memory, not persisted; cleared on browser restart and on extension disable/reload/update; not exposed to content scripts by default. Content scripts only send tokens by message; the worker writes them.
- No new permission: `storage` covers session storage. Built manifests are unchanged.
- CryptoKey in IndexedDB from a service worker on Safari: WebKit bug 183167 ("Cannot store CryptoKey to IndexedDB in ServiceWorker", DataCloneError) was fixed in March 2024 (276088@main, 276197@main). I could not confirm which Safari release shipped it; most likely Safari 18. On Safari 17.x the worker can't store the key at all. Then saving a key fails and an old plaintext key is deleted by the migration (see Migration). The fix also aligned page and worker master keys, so pages don't decrypt; they ask the worker.

Wording when a key can't be stored (owner's text). The worker decides the case: Safari build (the existing `__SAFARI_MAIN_WORLD_SCRIPTS__` define is non-null only in the Safari bundle; no user-agent sniffing) **and** the error's `name` is `DataCloneError` → Safari update; anything else → storage error.

| Message | Text | Tone |
|---|---|---|
| Removed-key notice, Safari, probe fails (not updated) | Heads up: to keep your API key safe, we removed it. This version of Safari can’t store it securely, but the newest one can. Update Safari in System Settings › General › Software Update, then paste your key again. | error (red) |
| Removed-key notice, Safari, probe succeeds (updated) | Heads up: Safari is up to date now, so please add your key again. This time we’ll save and encrypt it for you. | warning (amber) |
| Removed-key notice, storage error | Sorry, your browser couldn’t store your API key securely, so we removed it to keep it safe. Please paste it again. If this keeps happening, try restarting your browser. | error (red) |
| Save failure, Safari | Heads up: to keep your API key safe, we didn’t save it. This version of Safari can’t store it securely, but the newest one can. Update Safari in System Settings › General › Software Update, then paste your key again. | error (red) |
| Save failure, storage error | Sorry, your browser couldn’t store your API key securely, so we didn’t save it. Please try again. If this keeps happening, try restarting your browser. | error (red) |
| Worker didn’t answer | Sorry, we couldn’t check the saved key. Reopen settings. | error (red) |

Tone rule (owner): telling the user a key was removed, couldn't be saved or couldn't be read is red; asking them to put it back is amber.

Probe: while a `safari-update` notice is up, `API_KEY_STATUS` calls `KeyStore.probe()` (consent-gated, never throws). It generates a throwaway non-extractable AES key and, in one IndexedDB transaction, `put`s it under the scratch id `probe` and deletes it, so nothing is committed and `apiKeyEncryption` is never touched. On Safari 17 the `put` throws `DataCloneError` → false. The database already exists on any profile with this notice (the failed save opened it), so the probe creates nothing new.

Warning tone: `--warning-text` in `popup/tokens.css` (`#9e5518` light, 4.9:1 on `--bg`; `var(--warning)` = `#e2a765` dark, 9.1:1), used by `.key-row__status--warning`. The existing `--warning` (`#c26a1f`) is only 3.4:1 on the light background.

## Limits (not overclaimed in the copy)

- Chrome/Edge keep the non-extractable key's bytes in the profile's IndexedDB files (raw bytes, next to the ciphertext; checked in Chromium source by the reviewer). Someone with the unlocked profile can still get the key, so this protects against casual reading of `storage.local`, not against a determined local attacker. The consent point and docs now say so: "An API key you choose to paste is saved encrypted, though someone with full access to your browser profile could still recover it." Safari wraps stored CryptoKeys with a keychain master key (WebKit `SerializedCryptoKeyWrap`); unverified for extensions.
- Values deleted or overwritten in `storage.local` may persist in LevelDB log files until compaction.

## Verified by running

`npm run typecheck` clean; `npm test` 406/406 (baseline 384 + 22 new in `secrets.test.ts`, `storage-secrets.test.ts`); `node build.mjs`, `--store`, `--safari` all build.

After the owner's copy pass: `npm test` 426/426 (adds the probe: both outcomes, and no probe without a Safari notice or consent). The probe itself (`indexedDbKeyStore.probe`) is live-check only.

After the second review: `npm test` 424/424 (adds no-consent plaintext deletion, Remove clearing the flag, and the revoke-after-write undo for ciphertext and flag).

After the first review: `npm test` 420/420. New: migration deletes + flags an unencryptable key, case selection (`keyStoreFailure`), the three migration races plus the unencryptable-key race, orphan key on revoke during save and during migration, migration under stale v2 consent, and `background-secrets.test.ts` (worker `API_KEY_STATUS`, save-error path, `clearSecrets` on consent change, driven through the real listeners). All three builds pass; manifests unchanged.

Not unit-tested (no IndexedDB in Node, no UI test harness): `indexedDbKeyStore` (incl. `deleteDatabase` and `onblocked`) and the options page's key-section states (unknown state, notice + Remove, Remove reporting success only on ACK). Covered by the live checks below.

## Not verified (needs a person)

Chrome:
1. Install over a 1.1.4 build that has an ElevenLabs/Leonardo key and token stored. After update, accept consent v3. In the service-worker DevTools, `chrome.storage.local.get(null)`: the API keys are `{v,iv,data}` objects, no `elevenLabsFirebaseToken` / `leonardoIdToken`.
2. Application → IndexedDB → `tokenomics-secrets` has one `CryptoKey`.
3. Visit elevenlabs.io: `chrome.storage.session.get(null)` holds the token; readings update. Stop the worker (chrome://serviceworker-internals or wait): token still there, poll still works.
4. Quit and reopen Chrome: session is empty; the API-key provider still reads.
5. Options: key shows "Connected with your API key"; Remove, then save a new key. Delete the IndexedDB database by hand: options now asks for a key and polling doesn't crash.
6. "Stop reading and delete my data": local, session and IndexedDB are all empty.

Safari (test on Safari 17 if possible, then 18+):
7. Steps 1–6 in Safari's Web Inspector for the extension.
8. On Safari 17, saving a key shows the Safari-update save-failure text; with a 1.1.4 plaintext key, after update the key is gone from `storage.local` and options shows the Safari-update removed-key notice.
9. Paste a key, quit and relaunch Safari, confirm it still decrypts and a poll succeeds.
10. "Stop reading and delete my data" on a profile that never saved a key: no `tokenomics-secrets` database appears. With the options page open in a second tab, revoke still finishes.
11. Options page with the worker stopped/unresponsive: "Sorry, we couldn’t check the saved key. Reopen settings." and Remove is visible; pressing Remove then shows an error, not "Key removed".
12. Safari 17 must throw a DOMException named `DataCloneError` from the key store put; if the name differs, users get the storage-error message instead of the Safari-update one. Check the warning in the worker console when saving a key.
13. With a removed-key notice showing, Remove dismisses it and it doesn't come back on reopening settings.
14. Safari 17 with a removed-key notice: the "Update Safari…" variant shows; after updating to Safari 18+, reopening settings shows the "Heads up: Safari is up to date now…" variant, and the `tokenomics-secrets` database holds no `probe` record. The "Update Safari…" notice is red and the "Safari is up to date now" notice amber, in light and dark themes; save failures and "couldn’t check" stay red.

## Open decisions

1. Resolved: a key that can't be encrypted is deleted with a notice (see Migration).
2. The migration encrypts during the re-ask, before the user agrees to v3. That only touches data already stored under v2 consent.
3. The legal doc `docs/publishing/legal/chrome-web-store-privacy-practices.md` is gitignored and lives only in the main checkout, so it was not edited here. The site privacy page is also outside this repo.
