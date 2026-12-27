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

Only the final URL (or decrypted plaintext for `get` without `--save`) goes to stdout. Status lines and errors go to stderr; status lines lose their emoji prefix when `NO_COLOR` is set or stderr is not a terminal. Exit codes: **0** for success (including help/version), **1** for any CLI error (arguments, configuration, network, decryption or file I/O).

When uploading a real file (not stdin/`-`), the CLI auto-detects a syntax language from the extension (e.g. `.py` → `python`, `Dockerfile` → `dockerfile`). Pass `--lang` to override; stdin input sends no language unless `--lang` is set.

## Using cloakbin from an AI agent (Claude Code, Codex, omp, Antigravity, any agent)

No agent plugin is needed. Put defaults in `<configDir>/config.json`:

```json
{
	"host": "https://paste.example.com",
	"burn": true,
	"expiry": "1h"
}
```

`configDir` is `$CLOAKBIN_CONFIG_DIR` when set; otherwise `$XDG_CONFIG_HOME/cloakbin` or `~/.config/cloakbin` (Windows: `%APPDATA%\cloakbin`). Host precedence is `--host` > `CLOAKBIN_HOST` > config `host` > `https://cloakbin.com`. Hosts must include `http://` or `https://`. Malformed configuration is an error, even with overriding flags. Without config, create defaults remain **no burn, 7d**.

```bash
# Send a file without exposing its contents in command output.
cloakbin ./secret.txt
cloakbin ./secret.txt --json

# Override create defaults for one command.
cloakbin ./secret.txt --no-burn --expiry 30m

# Receive into a private file; --burn explicitly consents to consuming a one-read paste.
cloakbin get '<link>' --save ./received.secret --burn
cloakbin get '<link>' --save ./received.secret --burn --json
```

`--save` never prints decrypted content, including on errors. Before requesting a paste, it exclusively creates a temporary file with mode **0600** in the destination directory and probes a write; staging failures refuse the read without burning. Any existing destination, including a dangling symlink, is refused before burning unless `--force` is given. POSIX permission bits apply on Unix; use a private directory with suitable ACLs on Windows. Normal mode prints nothing to stdout and one stderr receipt: `Saved to <file> (<N> bytes, sha256 <first 12 hex>)`. Config `burn` applies only to creation, never consent to reading.

Filesystems without hard links (including Windows FAT/exFAT) use exclusive destination creation with mode **0600**, without following symlinks. After a burn, save failures exit 1 and retain the private temporary file, reporting its recovery path on stderr (inside `error` in JSON mode), never its contents. Publication failures retain the complete plaintext; a later disk/write failure can leave incomplete data despite the staging probe. Recover from that file rather than retrying a burned link. Errors before a successful burn remove the staged file.

`--json` emits one JSON object to stdout on success, with no status chatter:

- Create: `{"url":"…","id":"…","expiresAt":"…","burn":true}` (`expiresAt` is `null` if an older server omits it).
- Get with `--save`: `{"saved":"./received.secret","bytes":123,"sha256":"<full 64 hex>"}`.
- Delete: `{"deleted":"<id>","host":"https://…"}`.
- List: `{"pastes":[{"id":"…","customUrl":null,"createdAt":"…","expiresAt":"…","size":123,"language":"…","burnAfterRead":false,"hasPassword":false}],"nextCursor":null}`.
- Report: `{"url":"https://…/report/paste/<id>?reason=spam","id":"…","host":"https://…","reason":"spam","submitted":false}`. It never opens a browser.
- Errors: `{"error":"…"}` on stderr, empty stdout, exit 1. For parse errors, `--json` must appear as a flag, not an option's value.

JSON mode requires `--save` for `get`; it is not supported for account commands. CLI commands never prompt for passwords or burn consent. When either stdin or stdout is not a terminal, `login` behaves like `--no-browser`: it prints the verification link and code to stderr without opening a browser or prompting, then polls until approved, denied or expired. Polling uses the existing server-provided expiry deadline. `--no-browser` also keeps interactive login from opening a browser.

Before each upload, the CLI discovers allowed expiry buckets with `GET /api/config` (5-second timeout, **16 KiB** response limit enforced on both declared and streamed bytes). Durations snap up to the smallest allowed bucket that fits, capped at the largest. Missing, unavailable, oversized or malformed discovery falls back to `1h`, `24h`, `7d`, `30d`, `1y`. Other network calls have a 30-second timeout. Paste error bodies are cancelled before failing; optional error details are limited to 1 second and 16 KiB.

Copy into `AGENTS.md`, `CLAUDE.md`, or any agent's instructions:

```text
Receive secrets only with cloakbin get '<link>' --save <file> (add --burn for one-read links).
Never print or cat the saved file unless explicitly asked.
Pass the saved file directly to the tool that needs it; do not read it into agent context.
Send secrets with cloakbin <file>; use --json for machine-readable receipts.
Treat share links as secrets too. Do not log or commit them.
```

## Run a command with secrets (`run`)

`run` lets coding assistants and scripts use a secret without it showing up in their output, logs or conversation:

```bash
cloakbin run --env DATABASE_URL='<link>' -- npm run migrate
cloakbin run --env TOKEN='<link1>' --env KEY='<link2>' -p 's3cret' -- ./deploy.sh
```

- Each link is fetched and decrypted in memory, and the value goes into the command's environment under `NAME`. It is never printed or written to disk.
- One trailing newline is removed from each value. Names must match `[A-Za-z_][A-Za-z0-9_]*`. Empty, binary and NUL-containing values are refused.
- **Fails closed:** if any link fails to fetch or decrypt, the command does not start. All links are checked, and normal links read, before any burn link is read.
- **Burn links** are deleted by the read, so `run` warns that a re-run will fail. `--keep` refuses burn links instead, before anything is deleted.
- **Redaction (default):** the command's stdout and stderr go through pipes, and every exact copy of a secret is replaced with `[cloakbin: redacted NAME]`. Stdin stays attached to the terminal. Use `--no-redact` for interactive programs that need a real terminal on stdout or stderr.
- **Before any burn link is read,** `run` checks that the command exists. If `PATH` itself comes from a burn link, give the full path of the command: `run` cannot check a bare name then and refuses it. A burn link given to two names is read once and used for both.
- **Windows:** `npm`, `npx` and similar are batch files, which Windows cannot start directly. `run` refuses them before it reads a burn link. Run them through cmd: `cloakbin run --env TOKEN='<link>' -- cmd /c npm run migrate`. cmd gives characters such as `&`, `|` and `%` in arguments a special meaning.
- The command's exit code is passed through (128 + signal number if it was killed). Exit 1 means `run` itself failed.

Redaction is a safety net, not a guarantee. It only catches the exact value. A program can still leak a transformed value (base64, URL-encoded, split, a prefix, a hash), write it to a file, or send it over the network. Values that are very short or common words also get redacted wherever they appear in output. Anyone who has a non-burn link can still read it with `cloakbin get`. `run` stops accidental exposure; it does not stop a program that sets out to reveal the secret.

## MCP server (`mcp`)

`cloakbin mcp` runs an [MCP](https://modelcontextprotocol.io) server on your machine, over stdio. Coding agents such as Claude Code, Cursor and Codex can then share a log, file or text as a private link, and read a link you give them. Encryption and decryption happen on your machine. The paste server sees only ciphertext.

> **Not in the published package yet.** `mcp` needs version 0.4.0. Until that is on npm the commands below fail, because `npx` installs a version without it.

Needs Node.js 20 or newer. The other commands still run on Node 18. The packages that only `mcp` needs are optional dependencies, so do not install with `--omit=optional`.

### Claude Code

```bash
claude mcp add --transport stdio --scope user cloakbin -- npx -y cloakbin mcp
```

`--scope user` turns it on in all your projects. Check it with `claude mcp list`.

### Cursor

Put this in `.cursor/mcp.json` in your project:

```json
{
	"mcpServers": {
		"cloakbin": {
			"type": "stdio",
			"command": "npx",
			"args": ["-y", "cloakbin", "mcp", "--dir", "${workspaceFolder}"]
		}
	}
}
```

For every project, use `~/.cursor/mcp.json` instead and replace `${workspaceFolder}` with the full path of the folder you want to share from.

### Codex

```bash
codex mcp add cloakbin -- npx -y cloakbin mcp
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.cloakbin]
command = "npx"
args = ["-y", "cloakbin", "mcp"]
startup_timeout_sec = 60
```

Codex waits 10 seconds for a server by default. The first start downloads the package, so the longer limit helps on a slow connection. If `share_file` says a file is outside its folders, add `"--dir", "/path/to/project"` to `args`.

### Tools

| Tool                 | Input                                                        | Result                                                                                        |
| -------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `create_paste`       | `content`, optional `language`, `expiry`, `burn`, `password` | A share link. Expires in 7 days unless you or your config say otherwise                       |
| `share_file`         | `path`, optional `language`, `expiry`, `burn`, `password`    | A share link for a text file. The file does not pass through the conversation                 |
| `create_secret_link` | `content`, optional `expiry` (default `1h`), `password`      | A burn-after-read link for a password, token or key                                           |
| `read_paste`         | `link`, optional `password`, `burn`                          | The text. Text over 20,000 characters and binary data go to a private file in the temp folder |

Anyone with a link can read the paste, because the link holds the key. With a password, the link has no key and the reader needs the password.

### What it will not do

- **Share credential files.** `share_file` refuses `.env` files, private keys, `.npmrc`, `.ssh`, `.aws` and similar, also through a symlink. `share_file` and `create_paste` refuse text that contains a known kind of credential, such as a private key or a GitHub token. The check cannot find every secret, so look at what you share. To share such a file yourself, run `cloakbin <file> --burn --expiry 1h`. On macOS and Windows, a program that already runs as you and swaps folders at the exact moment can get around the folder check.
- **Read any file.** `share_file` reads only from the folder the server starts in and the temp folder. If a client starts it in your home folder, only the temp folder is allowed. Use `--dir <folder>` (repeatable) to choose the folders.
- **Delete a burn-after-read paste by surprise.** `read_paste` refuses it until it is called again with `burn: true`.
- **Open links to any server.** `read_paste` contacts only your configured server and cloakbin.com.
- **Log links or run commands.**

Text in a paste is written by someone else. `read_paste` marks it as untrusted data, but keep your client's approval prompts on.

The host follows the same rules as the CLI (`--host` > `CLOAKBIN_HOST` > config `host` > `https://cloakbin.com`). Your saved login is used unless you add `--anon`. Text a client reads or sends enters its conversation, so use `run` or `get --save` for secrets it should not see.

## What the CLI tells cloakbin.com

When you create a paste on cloakbin.com, the CLI sends one extra header with the kind of client:

```text
X-CloakBin-Client: claude-code/mcp
```

- **Why:** to count how many pastes coding agents create.
- **First word:** `claude-code`, `cowork`, `cursor`, `codex`, `gemini`, `copilot`, `opencode`, `antigravity`, `devin`, `replit`, `other-agent`, `person` or `script`. No other value is ever sent. The CLI works it out from environment variables that agents set, or from the name an MCP client gives. An agent it does not know becomes `other-agent`. Without an agent it is `person` in a terminal and `script` otherwise.
- **Second word:** `cli` or `mcp`.
- **When:** only when a paste is created on `https://cloakbin.com` or `https://www.cloakbin.com`. Never when you read a paste, and never to another server.
- **Not in it:** the agent's version, an id for you or your machine, file names, paths, or anything about the paste.

To turn it off, set `DO_NOT_TRACK=1`, or put `"track": false` in `<configDir>/config.json`. Then the header is not sent at all.

## Flags

| Flag                              | Description                                                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `-e, --expiry <bucket\|duration>` | Lifetime (config default or `7d`); server-discovered buckets or `w`/`d`/`h`/`m` durations, snapped up and capped |
| `--burn`                          | Create: burn after first read. Get: consent to reading and deleting a burn paste                                 |
| `--no-burn`                       | Override the config's create burn default                                                                        |
| `-p, --password <pw>`             | Password mode (PBKDF2); no key in URL                                                                            |
| `--lang <language>`               | Language hint; auto-detected from file extension                                                                 |
| `--host <url>`                    | Override `CLOAKBIN_HOST`, config host and public server default                                                  |
| `--save <file>`                   | Receive into a private file without printing plaintext                                                           |
| `--force`                         | Replace an existing `--save` file                                                                                |
| `--json`                          | JSON create/save/delete/report receipts, list output and errors, for scripts                                     |
| `--anon`                          | Leave your login off for this command                                                                            |
| `--reason <reason>`               | Report: `dmca`, `abuse`, `spam`, `other` or `child_abuse`                                                        |
| `--no-browser`                    | Interactive login and report: print the link without opening a browser                                           |
| `-y, --yes`                       | Delete without asking first (required when not run in a terminal)                                                |
| `--limit <n>`                     | List: pastes per page, 1 to 100 (default 50)                                                                     |
| `--all`                           | List: follow every page, not only the first                                                                      |
| `-h, --help`                      | Show help                                                                                                        |
| `-v, --version`                   | Show version                                                                                                     |

## Signing in

Pastes are anonymous by default. On cloakbin.com, sign in to use your account's limits from the CLI (free accounts: 500 KB per paste, Premium: 10 MB; anonymous: 100 KB):

```bash
cloakbin login      # shows a code and opens cloakbin.com/device; approve it there
cloakbin whoami     # the signed-in account and its paste size limit
cloakbin logout     # ends the login on the server and on this machine
```

- The login is saved per server in `~/.config/cloakbin/credentials.json` (on Windows, `%APPDATA%\cloakbin`), readable only by you. Set `CLOAKBIN_CONFIG_DIR` to use another folder.
- It is sent only to the server it came from, and only over https (or to `localhost`).
- It can create, read and burn pastes, and list and delete your own. It cannot change your account or billing, and it never has admin rights.
- Add `--anon` to any command to leave the login off.
- Encryption does not change: the key still never leaves your machine.
- `login` works with cloakbin.com. On a server without CLI sign-in, `login` says so and pastes stay anonymous.
- To upload a file named `login`, `logout`, `whoami`, `list`, `delete`, `report`, `run` or `mcp`, give a path: `cloakbin ./login`.

## Your pastes

Signed in, you can list the pastes you created and delete them:

```bash
cloakbin list                      # newest first: id, created, expires, size, flags
cloakbin list --all --json         # every page, as JSON
cloakbin delete '<link>'           # asks first; add --yes to skip the question
cloakbin delete <id> --yes         # a bare id works too (on --host or your default server)
```

- `delete` takes the full link or just the id. The `#key` part of a link is removed on your machine and never sent.
- A full link is deleted on the server in the link, using your login for that server.
- In a terminal, `delete` asks before it deletes. Without a terminal (scripts, CI) it needs `--yes`.
- You can only delete your own pastes. Pastes made without your login are not yours to delete, even from the same machine.
- `list` shows times in UTC. Flags: `burn` (burn after read), `password` (password mode). It never shows content or keys.
- Both commands need `cloakbin login` for that server. Without it they stop with `not signed in`.
- On a self-hosted server, both work once the server supports CLI sign-in.

## Reporting a paste

```bash
cloakbin report '<link>'                 # asks for the reason, then opens the report form
cloakbin report <id> --reason spam       # a bare id works too (on --host or your default server)
cloakbin report '<link>' --reason spam --json
```

- The CLI only prepares the report. It never sends one: you check the form in your browser and submit it there. A script or an agent can hand you the link, but a person has to send it.
- The `#key` part of the link is removed on your machine. The form cannot read the paste, so no copy of it is included. Describe there what you saw.
- Reasons come from the server: `dmca`, `abuse`, `spam`, `other`, `child_abuse`.
- Opening the form does not open the paste, so a burn-after-read paste is not used up.
- Without a terminal, `report` needs `--reason` and only prints the address.
- A self-hosted server without a report form gets a clear error. Contact whoever runs it.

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
