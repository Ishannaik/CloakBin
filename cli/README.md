# cloakbin

Zero-knowledge pastebin CLI. Content is encrypted on your machine with AES-256-GCM; the server only ever stores ciphertext. The decryption key lives in the URL fragment (`#…`) and is never sent to the server.

## Install

```bash
npm i -g cloakbin
# or, without installing:
npx cloakbin
```

Requires Node.js 18+.

## Usage

```bash
# encrypt a file and print a shareable URL
cloakbin secret.txt

# language is auto-detected from the file extension (override with --lang)
cloakbin script.py --expiry 3d
# → stderr: language python (from .py); expiry 3d snapped up to 7d
# → stdout: https://cloakbin.com/<id>#<key>
# with --host: https://your-server/p/<id>#<key>

# from stdin
echo "hello" | cloakbin
cloakbin - < secret.txt

# password-protected (no key in the URL; recipient needs the password)
cloakbin notes.md --password 's3cret'

# burn after the first read
cloakbin leak.txt --burn --expiry 1h

# read a burn-after-read paste (this deletes it)
# The server deletes it only for the right key or password. A wrong one keeps the
# paste; a password paste is deleted after 5 wrong passwords. Pastes made by older
# clients burn without a check, so a wrong key or password deletes them too.
cloakbin get 'https://cloakbin.com/AbCd1234#key' --burn

# human-friendly durations (snapped up to free-tier buckets)
cloakbin notes.txt --expiry 2h30m   # → applied 24h
cloakbin notes.txt --expiry 1w2d    # → applied 30d

# syntax language hint (overrides auto-detect)
cloakbin main.rs --lang rust

# fetch & decrypt
cloakbin get 'https://cloakbin.com/abc123#<key>'
cloakbin get abc123 --host https://cloakbin.com   # needs #key in full URL form
cloakbin get 'https://cloakbin.com/abc123' --password 's3cret'

# binary files: the bytes come back exactly with --save (or on stdout)
cloakbin photo.png
cloakbin get '<link>' --save recovered-photo.png
```

Files are sent as raw bytes, so binary files round-trip unchanged through the CLI. The web page shows a paste as text, so open binary pastes with `cloakbin get`.

Only the final URL (or decrypted plaintext for `get`) goes to stdout, so `url=$(cloakbin file.txt)` captures just the URL. Status lines and errors go to stderr; status lines lose their emoji prefix when `NO_COLOR` is set or stderr is not a terminal. The exit code is 0 on success and 1 on any error.

When uploading a real file (not stdin/`-`), the CLI auto-detects a syntax language from the extension (e.g. `.py` → `python`, `Dockerfile` → `dockerfile`). Pass `--lang` to override; stdin input sends no language unless `--lang` is set.

## Flags

| Flag                              | Description                                                                                                                                                                                                                                                                                                                             |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-e, --expiry <bucket\|duration>` | Paste lifetime (default: `7d`). Exact free-tier buckets: `1h`, `24h`, `7d`, `30d`, `1y`. Or a human duration like `2h30m`, `3d`, `1w2d`, `45m` (units `w`/`d`/`h`/`m`, each at most once, any order). Durations snap **up** to the smallest bucket that fits; values over 1 year cap at `1y`. Exact custom expiry is a premium feature. |
| `--burn`                          | Create: burn after the first read. Get: confirm reading a burn-after-read paste, which deletes it                                                                                                                                                                                                                                       |
| `-p, --password <pw>`             | Password mode (PBKDF2); no `#key` in URL                                                                                                                                                                                                                                                                                                |
| `--lang <language>`               | Language hint (`[a-zA-Z0-9_-]{1,30}`); auto-detected from file extension when omitted                                                                                                                                                                                                                                                   |
| `--host <url>`                    | API base URL (default: `https://cloakbin.com`)                                                                                                                                                                                                                                                                                          |
| `--anon`                          | Leave your login off for this command                                                                                                                                                                                                                                                                                                   |
| `--no-browser`                    | `login`: print the link instead of opening a browser                                                                                                                                                                                                                                                                                    |
| `-h, --help`                      | Show help                                                                                                                                                                                                                                                                                                                               |
| `-v, --version`                   | Show version                                                                                                                                                                                                                                                                                                                            |

## Signing in

Pastes are anonymous by default. On cloakbin.com, sign in to use your account's limits from the CLI (free accounts: 500 KB per paste, Premium: 10 MB; anonymous: 100 KB):

```bash
cloakbin login      # shows a code and opens cloakbin.com/device; approve it there
cloakbin whoami     # the signed-in account and its paste size limit
cloakbin logout     # ends the login on the server and on this machine
```

- The login is saved per server in `~/.config/cloakbin/credentials.json` (on Windows, `%APPDATA%\cloakbin`), readable only by you. Set `CLOAKBIN_CONFIG_DIR` to use another folder.
- It is sent only to the server it came from, and only over https (or to `localhost`).
- It can create, read and burn pastes. It cannot change your account or billing.
- Add `--anon` to any command to leave the login off.
- Encryption does not change: the key still never leaves your machine.
- `login` works with cloakbin.com. On a server without CLI sign-in, `login` says so and pastes stay anonymous.
- To upload a file named `login`, `logout` or `whoami`, give a path: `cloakbin ./login`.

## How the crypto works

1. Plaintext is UTF-8 encoded, gzip-compressed (level 6), then encrypted with **AES-256-GCM** (random 12-byte IV).
2. **Random-key mode** (default): a 32-byte key is generated with `crypto.getRandomValues`. The shareable URL is `https://cloakbin.com/<id>#<key>`, or `https://host/p/<id>#<key>` for a self-hosted server, where `<key>` is the raw key as base64url (no padding). The fragment is never transmitted to the server.
3. **Password mode**: the key is derived with PBKDF2-SHA-256 (600 000 iterations) over a random 16-byte salt. The salt is stored with the paste; the URL has no fragment. Recipients must supply the password. `get` also tries 100 000 iterations, for pastes made by the web app before #261.
4. Wire format (v1): magic bytes `CB` (`0x43 0x42`) + version `0x01` + IV (12) + ciphertext including the 16-byte GCM tag, then standard base64 for the API `content` field.

Decryption reverses the pipeline and also accepts a legacy format (IV ‖ ciphertext, no gzip) for older pastes.

## Self-hosting

Point the client at your own instance:

```bash
cloakbin file.txt --host https://paste.example.com
```

`--host` must be an absolute URL that includes the `http://` or `https://` scheme. A bare hostname like `paste.example.com` is rejected rather than guessed (see `validateHost` in `src/host.js`). Trailing slashes on `--host` are stripped. The API contract is `POST /api/paste` and `GET /api/paste/:id`.

## License

MIT
