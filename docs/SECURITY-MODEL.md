# CloakBin Security Model

This document describes **how** CloakBin’s zero-knowledge guarantee works in the current codebase. It is for self-hosters and security-minded contributors who want to verify the claim against the implementation.

For **how to report vulnerabilities**, see [SECURITY.md](../SECURITY.md).

Primary sources:

- Client crypto: [`src/lib/crypto.ts`](../src/lib/crypto.ts)
- Create paste API: [`src/routes/api/paste/+server.ts`](../src/routes/api/paste/+server.ts)
- Burn-after-read API: [`src/routes/api/paste/[id]/burn/+server.ts`](../src/routes/api/paste/[id]/burn/+server.ts)
- Storage adapters (example): [`src/lib/db/adapters/mongodb.ts`](../src/lib/db/adapters/mongodb.ts)

---

## 1. Key generation (browser only)

Random pastes use the Web Crypto API:

```ts
crypto.subtle.generateKey(
	{ name: 'AES-GCM', length: 256 },
	true, // extractable so the raw key can be put in the URL fragment
	['encrypt', 'decrypt']
);
```

- Algorithm: **AES-256-GCM** (authenticated encryption).
- The key is created in the browser; it is **not** generated on the server.
- Raw key material is exported with `keyToBase64()` as **base64url** (URL-safe) for the fragment.

Password-protected pastes do **not** use a random key. They derive one with PBKDF2 (see §4).

---

## 2. Why the key lives in the URL fragment

**Random (non-password) pastes** share links like:

```text
https://example.com/p/<paste-id>#<base64url-key>
```

Browsers **do not send the `#fragment` to the server** on normal navigations and API requests. The fragment is available only to client-side JavaScript on the view page (`base64ToKey`).

**Password-protected pastes do not put a key in `#`.** The share URL is only `…/p/<paste-id>` (no fragment). Recipients type the password in the browser; the client re-derives the AES key with PBKDF2 from that password plus the server-stored salt (see §4). The create UI already states this; do not assume every paste URL carries `#key`.

Implications:

- The CloakBin server can store and return ciphertext for `paste-id` without ever receiving the decryption key (or the password).
- Anyone who receives a full random-paste URL (including the fragment) can decrypt — treat that link like a secret.
- Referrer leakage, screenshots, browser history, and shoulder-surfing are out of the crypto boundary (see threat model).

---

## 3. Ciphertext formats (v0 vs v1)

All ciphertext is stored as a **base64** string of binary frames.

### v1 (current encrypt path)

Produced by `encrypt()`:

| Bytes | Field                                                                       |
| ----: | --------------------------------------------------------------------------- |
|     2 | Magic `CB` (`0x43 0x42`)                                                    |
|     1 | Version `0x01` (gzip-compressed payload)                                    |
|    12 | AES-GCM IV (`crypto.getRandomValues`)                                       |
|  rest | AES-GCM ciphertext over **gzip** of UTF-8 plaintext (`fflate` gzip level 6) |

On decrypt, if the magic header is present and version is `0x01`, the code slices IV + ciphertext, decrypts, then `gunzipSync`.

### v0 (legacy)

No magic header:

| Bytes | Field                                                    |
| ----: | -------------------------------------------------------- |
|    12 | IV                                                       |
|  rest | AES-GCM ciphertext over **uncompressed** UTF-8 plaintext |

`decrypt()` still accepts v0 so old pastes remain readable. New pastes use v1.

Unknown magic versions throw (`Unknown encryption format version`).

---

## 4. Password-protected pastes

Optional password mode:

1. Client generates a random **16-byte salt** (`generateSalt()` → standard base64).
2. Client derives an AES-256-GCM key with **PBKDF2**:
   - hash: SHA-256
   - iterations: **600_000** (same as the CLI)
   - opening a paste: if decryption fails with 600_000, the web app and CLI retry once with **100_000**, the count the web app used before #261, so older password pastes still open
   - salt: the bytes above
3. Client encrypts as usual (v1 frame).
4. Client POSTs to the server:
   - `content`: ciphertext only
   - `salt`: the salt (needed to re-derive the key)
   - `hasPassword` is implied by presence of salt on create

The server stores salt **next to** ciphertext so recipients can re-derive the key after entering the password. The password itself never leaves the browser.

---

## 5. What the server stores — and what it never sees

On `POST /api/paste`, the API accepts encrypted `content` plus metadata (`expiry`, optional `salt`, `burnAfterRead`, `language`, and for burn pastes `authHash`). It does **not** receive:

- plaintext paste body
- AES key material
- password

Typical stored fields (adapters may name columns differently):

| Field                  | Meaning                                               |
| ---------------------- | ----------------------------------------------------- |
| `content`              | Ciphertext blob (base64 of v0/v1 frame)               |
| `createdAt`            | Creation timestamp                                    |
| `expiresAt`            | TTL                                                   |
| `hasPassword` / `salt` | Password mode metadata (salt is not secret by itself) |
| `burnAfterRead`        | One-shot burn flag                                    |
| `authHash`             | Burn pastes: SHA-256 of the key-derived access proof  |
| `failedAttempts`       | Burn password pastes: wrong passwords so far          |
| `language`             | Highlighting id (metadata only; not secret)           |

The server can observe metadata (size, timing, IP at the HTTP layer, language tag). Zero-knowledge here means **content confidentiality**, not anonymity or traffic analysis resistance.

---

## 6. Burn-after-read atomicity

Burn is **not** performed on a plain `GET` of the paste. Adapters document that `getPaste` must **not** delete burn-after-read pastes, so the UI can warn the user first. For these pastes `GET` returns metadata only (`content` is `null`), so the ciphertext can't be read without burning the paste.

After the user confirms, the client calls the burn endpoint, which uses `db.burnPaste(id)`. The burn endpoint is the only way to read a burn-after-read paste. The raw view (`/r/[id]`) doesn't burn: it links to the full view instead.

### Access proof

A burn paste made by a current client stores `authHash`, so the burn endpoint can check that the reader holds the key before it deletes anything. Without this, anyone who learned the paste ID (from logs, a shared screen, or a link with the `#key` cut off) could destroy the paste.

```
access   = HKDF-SHA256(raw AES key, salt = empty, info = "cloakbin access v1", 32 bytes)
authHash = SHA-256(access)
```

- The creator sends `authHash` at create time. The reader sends `access` to `/burn`. The server compares `SHA-256(access)` with the stored hash inside the same atomic delete.
- HKDF is one-way, so `access` reveals nothing about the key. The server sees `access` only at burn time, when it deletes the paste anyway.
- For password pastes the AES key comes from PBKDF2 (600,000 rounds). `authHash` gives an attacker with database access no shortcut: testing a password against it costs the same PBKDF2 work as testing it against the ciphertext and salt, which that attacker already has.
- A wrong proof keeps the paste. On a link paste there is no limit: the key is 256 random bits. On a password paste each wrong proof counts, and the 5th deletes the paste unread, so the server cannot be used to guess passwords online.
- A missing proof is refused and not counted.
- **Limit:** for a password paste, the server cannot tell a guess from garbage, so someone with only the ID can send 5 random proofs and get the paste deleted unread. The trade is deliberate: without the limit, the burn endpoint would let anyone guess the password online. Link pastes have no limit and cannot be destroyed with the ID alone.
- `GET /api/paste/[id]` returns `requiresAccessProof` for burn pastes (a boolean, never the hash), so the page can tell the reader whether a wrong key or password keeps the paste.
- Pastes made without `authHash` (older clients) burn as before. For those, the password can only be checked after the burn: the page keeps the returned ciphertext in memory, so a wrong password can be retried in the same tab, and closing the tab loses the paste.

MongoDB implementation (production path):

```ts
Model.findOneAndDelete({
	_id: id,
	burnAfterRead: true,
	expiresAt: { $gt: new Date() },
	$or: [
		{ authHash: accessHash, failedAttempts: { $not: { $gte: MAX_BURN_ATTEMPTS } } },
		{ authHash: null }
	]
});
```

That is a single atomic find-and-delete conditioned on the burn flag, non-expiry and the proof. Concurrent burners race on one document; at most one succeeds with the ciphertext payload. A wrong proof is counted with an atomic `$inc` conditioned on the same limit, so parallel wrong guesses cannot get more than 5 tries.

Note: not every storage adapter has a finished `burnPaste` implementation (some still throw `TODO`). Self-hosters should confirm the adapter they deploy implements atomic burn as above.

---

## 7. Threat model

### What CloakBin is designed to protect against

- Server operators or DB dumps reading **plaintext** of pastes.
- Passive network observers seeing only ciphertext on the wire (plus TLS if deployed).
- Casual forgery of ciphertext without the key (AES-GCM authentication tag fails decrypt).

### What CloakBin does **not** protect against

- Anyone who has the **full share URL** (id + fragment key), or the password + salt + ciphertext.
- Malicious or compromised **client** (XSS, malicious extension, malware).
- Endpoint compromise of the **recipient’s** browser or device.
- **Metadata** leakage (paste size, timestamps, language, access patterns).
- URL leakage via Referer (if a page navigates to a third party with fragment mishandled — prefer careful client routing), chat logs, support tickets, or screenshots.
- Weak user passwords in password mode (PBKDF2 helps but does not fix `password123`).
- Compromised Web Crypto / browser implementation.

### Content-Security-Policy

The key is in the URL fragment, so any script that runs on a page can read it. Script is what the CSP locks down:

- Pages get their policy from SvelteKit (`kit.csp` in `svelte.config.js`, hash mode). `script-src` is `'self'` plus the sha256 of SvelteKit's own inline bootstrap script. There is no `'unsafe-inline'` and no `'unsafe-eval'`, so injected inline script, `on*=` attributes and `eval` are blocked.
- Hashes, not nonces: the home page is publicly cacheable, and a cached nonce would be the same for every visitor. Hash mode cannot cover data streamed from load functions, so a load function must not return an unawaited promise.
- Responses SvelteKit sets no policy on (API JSON, redirects) get `default-src 'none'` from `src/hooks.server.ts`.
- Tests: `src/security-headers.test.ts`.

**Residual: `style-src 'unsafe-inline'`.** Svelte transitions (`fade`, `slide`) insert `<style>` elements with keyframes generated at runtime, and components render `style=""` attributes. Neither can be covered by a fixed list of hashes: the keyframes are generated per element, and style attributes would need `'unsafe-hashes'` plus a hash for every value. Removing `'unsafe-inline'` from `style-src` produced violations on every page. Injected CSS cannot read the fragment or run script. It could restyle a page, for example to hide or fake UI, so treat any HTML injection as a security bug even though the CSP stops its scripts.

### Operational recommendations

- Prefer short expiry and burn-after-read for high-sensitivity secrets.
- Share the link over a channel you trust; treat `#key` as the secret.
- Self-host: keep TLS on, keep dependencies updated, and use an adapter with a real atomic `burnPaste`.
- Report crypto or ZK-boundary bugs **privately** via [SECURITY.md](../SECURITY.md).

---

## 8. Quick verification checklist for reviewers

1. `generateKey` / `encrypt` / `decrypt` / PBKDF2 live only in `src/lib/crypto.ts` (browser).
2. Create API stores `content` as supplied ciphertext; no server-side encrypt of user plaintext.
3. View page reads key from `location.hash` / fragment helpers, not from server JSON.
4. Burn uses conditional delete, not “read then later delete” on the hot path.
5. Password path sends salt, never the password.

If any of the above regresses, treat it as a high-priority security issue under the project’s disclosure policy.
