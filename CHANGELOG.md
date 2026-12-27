# Changelog

All notable changes to CloakBin are documented here. Format based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- CLI 0.4.0: `cloakbin mcp`, a local MCP server over stdio, so coding agents can share text or a file as
  a private link and read a link. Encryption stays on your machine. It refuses credential files,
  files outside the project and temp folders, and links to other servers, and reads a
  burn-after-read paste only when told to. Needs Node 20; the other commands still run on
  Node 18.
- CLI: `cloakbin run --env NAME=<link> -- <command>` decrypts pastes into a command's environment
  and hides their values in its output.
- CLI fix: creating pastes and reading them works on Node 18. Versions up to 0.3.0 installed there
  but failed, because Node 18 has no global `crypto`.
- CLI: creating a paste on cloakbin.com sends `X-CloakBin-Client: <agent>/<cli|mcp>`, such as
  `claude-code/mcp` or `person/cli`, to count how many pastes coding agents create. Both words
  come from fixed lists. It is not sent for reads or to other servers. Turn it off with
  `DO_NOT_TRACK=1` or `"track": false` in `config.json`.
- CLI 0.3.0: `cloakbin report <link|id> [--reason <reason>]` opens the server's report form with the
  paste and the reason filled in. It removes the `#key` first and never sends a report itself;
  a person submits the form. `--json` prints the address for scripts. On a server without a
  report form it says so.
- CLI 0.2.0: `cloakbin list` and `cloakbin delete <link|id>`. `list` prints your pastes
  (id, created, expires, size, flags) or JSON with `--json`, one page or `--all`. `delete`
  takes a full link or an id, removes the `#key` locally so it is never sent, and asks
  first in a terminal; scripts must pass `--yes`. Both need `cloakbin login`.
- Members can list and delete their own pastes. Pastes created while signed in record
  their owner. `DELETE /api/paste/[id]` deletes your own paste (403 for anyone else's,
  and for pastes made without a login). `GET /api/cli/pastes` lists your unexpired
  pastes, newest first, as metadata only, with cursor paging. Both accept the session
  cookie or the same token as `Authorization: Bearer`, which is honoured only on the
  paste routes and never grants admin rights. Database adapters gain
  `listPastesByOwner`.
- Burn-after-read pastes now need the key to burn (#263). The creator stores a hash of
  a proof derived from the key, and `POST /api/paste/[id]/burn` checks it, so knowing the
  paste ID is no longer enough to destroy a link paste. A wrong key or password keeps
  the paste. Password pastes are deleted after 5 wrong passwords, so for those the ID
  alone still allows a delete after 5 requests (before: 1). Pastes made by older
  clients burn as before. The CLI and web app both send the proof.
- CLI: `cloakbin login`, `whoami` and `logout`. Login uses a device code you approve in the
  browser, so pastes from the CLI use your cloakbin.com account's limits. The login is
  stored per server with mode 600 and sent only to that server over https. `--anon`
  leaves it off for one command.
- `CREATE_REQUIRES_LOGIN=true` limits paste creation to signed-in members. Anonymous
  `POST /api/paste` returns 401 and the home page sends visitors to `/login`. Reading a
  paste by link stays open, and encryption is unchanged. Off by default.
- Invite-only member accounts: the admin creates single-use invite links (7 days) in
  Admin > Users. Passwords are hashed with scrypt; sessions are 30-day httpOnly cookies
  stored as token hashes; sign-in is rate-limited per IP and locked per username after
  10 failures.
- Docker image, Compose file with MongoDB, and a GHCR publish workflow (#242).

### Changed

- Admin Settings is now read-only and shows the real values from the environment. The
  old form saved nothing. The admin Users page shows real members instead of sample data.

## [1.1.0] - 2026-07-11

### Security

- Constant-time admin credential comparison, replacing a plaintext `!==` check that
  leaked a login timing side-channel (#11).
- Extracted the admin session sign/verify logic into a dedicated, unit-tested module
  and added 13 vitest tests proving forged, tampered, expired, wrong-secret and
  wrong-user session tokens are all rejected (#18).

### Performance

- Lazy-load the CodeMirror editor (skeleton-first render) on the paste view and home
  routes, and dynamic-import highlight.js so it no longer ships in the home (LCP)
  bundle (#15).
- Parallelized admin dashboard queries and cached dashboard stats; added viewport
  preload on admin navigation and cached daily paste counts.
- `.lean()` on paste reads plus a connection guard and sort index; gzip-compress
  content before AES-256-GCM encryption; sample only the first 5 KB for language
  detection instead of the full paste.

### Maintenance

- Greened the repository: fixed all `svelte-check` type errors and added the missing
  dev dependencies (`@types/node`, ESLint flat-config packages) so `pnpm check` and
  `pnpm lint` run clean (#13).
- Removed 7 unused dependencies and a dead admin chart feature (which was also running
  an unnecessary database query on every admin page load) (#16).

### Docs

- Added `SECURITY.md` (responsible-disclosure policy), `/.well-known/security.txt`
  (RFC 9116), and a "Verify the Zero-Knowledge Claim Yourself" guide to the README (#17).
- Corrected the license notice — the project is AGPL-3.0 (the README previously claimed MIT).
- Aligned the README and `.env.example` environment-variable names with the code
  (`MONGODB_URI`, `ADMIN_USER`, `ADMIN_PASS`).

### Fixes

- Burn-after-read handling with password-protected pastes, expiry display, and URL
  hash-key changes.
- Added `Cache-Control` headers to paste API responses.
- Expiry field, directory drag-and-drop filtering, and an autosave interval race.

## [1.0.0]

- Initial public release: zero-knowledge encrypted pastebin — client-side AES-256-GCM
  encryption with the key held only in the URL fragment, so the server stores only
  ciphertext.
