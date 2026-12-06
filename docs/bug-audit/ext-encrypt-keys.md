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
- `src/background.ts`: runs the migration at every worker start; clears secrets when consent goes; new `API_KEY_STATUS` message; a failed encryption returns an error and stores nothing.
- `src/options/options.tsx`: asks the worker whether a usable key is saved instead of reading storage itself (see the Safari note below). Display unchanged: the key is never shown, only "Connected with your API key".
- Consent copy v3 (`consent-copy.ts`, `CONSENT_VERSION = 3`).

## Migration

At each worker start: captured tokens in `storage.local` are deleted (not copied to session storage; they expire within the hour and the next site visit recaptures them). Plaintext API keys are encrypted in place, one write per key. Idempotent; an interruption leaves either ciphertext or the original plaintext, and the next start finishes. If the key store can't be written, the plaintext key is left as is and retried at the next start.

It runs regardless of consent. During the v3 re-ask it encrypts a key the user already stored under v2; with nothing to migrate it creates nothing.

## Consent and revoke

- Token writes are gated by `hasConsent()` like `setProviderData`; `setApiKey` checks before creating the IndexedDB key.
- "Stop reading and delete my data" clears `storage.local`, `storage.session` and the IndexedDB key; the worker also clears its in-memory fallback when it sees consent go.
- `CONSENT_VERSION` 2 → 3: `isConsentGranted` is false for v2 records, so nothing is read or written until the user agrees again; `onInstalled` opens the consent page on update. Stored v2 data stays in `storage.local` (reused on agree, deleted by "Stop reading"). The bridge sends no readings meanwhile. Session storage is emptied by the update itself.
- Bridge: still sends only snapshots + settings (`SNAPSHOT_KEYS` in `bridge.ts`). No token or key reaches the Mac.

## Platform support (sources)

- `storage.session`: Chrome 102, Edge (mirror), Safari 16.4 (MDN browser-compat-data `webextensions/api/storage.json`). Chrome docs: held in memory, not persisted; cleared on browser restart and on extension disable/reload/update; not exposed to content scripts by default. Content scripts only send tokens by message; the worker writes them.
- No new permission: `storage` covers session storage. Built manifests are unchanged.
- CryptoKey in IndexedDB from a service worker on Safari: WebKit bug 183167 ("Cannot store CryptoKey to IndexedDB in ServiceWorker", DataCloneError) was fixed in March 2024 (276088@main, 276197@main). I could not confirm which Safari release shipped it; most likely Safari 18. On Safari 17.x the worker may not be able to store or read the key. Then saving a key fails with "This browser could not save the key securely, so it was not saved." and a v2 plaintext key stays plaintext (see open decisions). The fix also aligned page and worker master keys, so pages don't decrypt; they ask the worker.

## Limits (not overclaimed in the copy)

- Chrome/Edge keep the non-extractable key's bytes in the profile's IndexedDB files. Someone with the unlocked profile can still get the key, so this protects against casual reading of `storage.local`, not against a determined local attacker. Safari wraps stored CryptoKeys with a keychain master key (WebKit `SerializedCryptoKeyWrap`); unverified for extensions.
- Values deleted or overwritten in `storage.local` may persist in LevelDB log files until compaction.

## Verified by running

`npm run typecheck` clean; `npm test` 406/406 (baseline 384 + 22 new in `secrets.test.ts`, `storage-secrets.test.ts`); `node build.mjs`, `--store`, `--safari` all build.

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
8. On Safari 17, saving a key: note whether it works or shows the "could not save the key securely" error.

## Open decisions

1. Safari 17: if the key store fails, a v2 plaintext key stays on disk (data kept, retried each start), which contradicts the new copy for those users. The alternatives are deleting it (the user re-pastes, and saving may then fail too) or dropping Safari 17 support for pasted keys.
2. The migration encrypts during the re-ask, before the user agrees to v3. That only touches data already stored under v2 consent.
3. The legal doc `docs/publishing/legal/chrome-web-store-privacy-practices.md` is gitignored and lives only in the main checkout, so it was not edited here. The site privacy page is also outside this repo.
