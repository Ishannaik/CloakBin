# CloakBin

<div align="center">

<img src="static/logo.svg" alt="CloakBin Logo" width="80">

### Zero-Knowledge Encrypted Pastebin

**Your data is encrypted in your browser before it leaves your machine. The server only ever stores ciphertext.**

[![GitHub stars](https://img.shields.io/github/stars/Ishannaik/CloakBin?style=social)](https://github.com/Ishannaik/CloakBin/stargazers)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](https://www.gnu.org/licenses/agpl-3.0)
[![SvelteKit](https://img.shields.io/badge/SvelteKit-2.0-FF3E00?logo=svelte)](https://kit.svelte.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0-3178C6?logo=typescript)](https://www.typescriptlang.org/)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?logo=discord&logoColor=white)](https://discord.gg/KKvtRhQvRv)

<img src="static/demo.gif" alt="CloakBin demo: type a secret, encrypt it in the browser, share a #key link, then burn it" width="85%">

[Live Demo](https://oss.cloakbin.com) • [Report Bug](https://github.com/Ishannaik/CloakBin/issues) • [Request Feature](https://github.com/Ishannaik/CloakBin/issues)

**Share a secret straight from your terminal. It encrypts on your machine before anything uploads:**

```sh
echo "my-api-key" | npx cloakbin
```

⭐ **Find CloakBin useful? [Star the repo](https://github.com/Ishannaik/CloakBin) so more people can find it.**

</div>

---

## Why Zero-Knowledge?

Traditional pastebins store your data in plaintext. Server admins, hackers, or anyone with database access can read everything you share.

**CloakBin encrypts everything in your browser before it reaches the server.**

```
┌─────────────────────────────────────────────────────────────────┐
│                     ZERO-KNOWLEDGE FLOW                         │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│   YOUR BROWSER              SERVER                DATABASE      │
│   ────────────              ──────                ────────      │
│                                                                 │
│   "secret msg"                                                  │
│        │                                                        │
│        ▼                                                        │
│   ┌─────────┐                                                   │
│   │ ENCRYPT │  AES-256-GCM                                      │
│   │ locally │  (browser)                                        │
│   └────┬────┘                                                   │
│        │                                                        │
│        ▼                                                        │
│   "a3f8b2c1..."  ───────►  "a3f8b2c1..."  ───►  "a3f8b2c1..."  │
│   (ciphertext)             (ciphertext)         (ciphertext)    │
│                                                                 │
│   KEY stays in URL fragment (#)                                 │
│   example.com/p/abc#KEY    ◄── never sent to server             │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

The encryption key lives in the URL fragment (`#`), which **browsers never send to servers**. Steal our database and you get ciphertext you can't read.

## Security Model

| Component       | What it sees                     |
| --------------- | -------------------------------- |
| Your Browser    | ✅ Plaintext (you control it)    |
| Network/ISP     | 🔒 Encrypted ciphertext only     |
| CloakBin Server | 🔒 Encrypted ciphertext only     |
| Database        | 🔒 Encrypted ciphertext only     |
| URL Recipient   | ✅ Plaintext (they have the key) |

**Cryptographic Details:**

- **Encryption**: AES-256-GCM (authenticated encryption)
- **Key Derivation**: PBKDF2 with 600,000 iterations (for password-protected pastes; older pastes made with 100,000 still open)
- **Random Generation**: Web Crypto API (`crypto.getRandomValues`)

Full architecture write-up (ciphertext formats, fragment keys, threat model): **[docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md)**. Vulnerability reporting: **[SECURITY.md](SECURITY.md)**.

## Verify the Zero-Knowledge Claim Yourself

You can check the guarantee yourself, in your browser:

1. Open your browser's **DevTools** (F12) and switch to the **Network** tab.
2. Type some text and **create a paste**.
3. Inspect the outgoing `POST` request that saves the paste and look at its **request body**. You'll see only **ciphertext** and a **salt**, never your plaintext, and never the encryption key.
4. Look at the resulting paste URL: the decryption key is the part after the `#` (the **URL fragment**). By web standard, browsers **never send the fragment to the server**. It stays client-side.
5. Open the paste and watch the Network tab again: the server returns the stored **ciphertext**, and decryption happens **in your browser** using the key from the `#fragment`.

The key exists only in the fragment and in your recipient's browser. The server, its database, and anyone on the network see encrypted blobs. No server-side code path can read your content, so a subpoena turns up ciphertext and nothing more.

## Features

- 🔐 **Zero-Knowledge Encryption** - AES-256-GCM, keys never leave your browser
- 🔑 **Password Protection** - Optional second layer with PBKDF2
- 🔥 **Burn After Read** - Self-destructing pastes
- ⏰ **Flexible Expiration** - 1 hour to never
- 🎨 **Syntax Highlighting** - 50+ languages auto-detected
- 🚫 **No Tracking** - No analytics, no cookies, no accounts
- 📱 **Responsive** - Works on desktop and mobile

## Quick Start

```bash
# Clone
git clone https://github.com/Ishannaik/CloakBin.git
cd CloakBin

# Install
pnpm install

# Configure
cp .env.example .env
# Edit .env with your MongoDB URI

# Run
pnpm dev
```

Open [http://localhost:5173](http://localhost:5173)

### Type coverage

CI runs `pnpm run type-coverage` to catch regressions in typed source coverage.
The current source baseline is 93.22%, with generated `.svelte-kit` route types ignored,
so the gate fails below 93%.

## Environment Variables

```env
# DB_TYPE=memory needs no database and is the fastest way to run the project locally.
# DB_TYPE=mongodb requires MONGODB_URI below.
DB_TYPE=memory
MONGODB_URI=mongodb://localhost:27017/cloakbin
ADMIN_USER=admin
ADMIN_PASS=your-secure-password
```

## Tech Stack

| Layer      | Technology              |
| ---------- | ----------------------- |
| Framework  | SvelteKit 2.0, Svelte 5 |
| Language   | TypeScript              |
| Styling    | Tailwind CSS 4.0        |
| Database   | MongoDB                 |
| Encryption | Web Crypto API          |
| Editor     | CodeMirror 6            |
| Hosting    | Vercel                  |

## Project Structure

```
src/
├── lib/
│   ├── components/     # UI components
│   ├── db/             # Database adapters
│   └── crypto.ts       # Encryption (AES-256-GCM, PBKDF2)
├── routes/
│   ├── +page.svelte    # Create paste
│   ├── p/[id]/         # View paste
│   ├── api/            # REST endpoints
│   └── admin/          # Admin dashboard
└── app.html
```

## Self-Hosting

CloakBin is open source. Deploy your own instance:

1. Fork this repository
2. Deploy to Vercel/Netlify/your server, or use [Docker](#docker)
3. Set up MongoDB (Atlas free tier works)
4. Configure environment variables

Deploying to Fly.io? See **[docs/deploy-fly.md](docs/deploy-fly.md)**.
Deploying to a VPS with Caddy or Nginx? See **[docs/deploy-vps.md](docs/deploy-vps.md)**.

### Docker

The quickest way to run your own instance is Docker Compose, which starts CloakBin and MongoDB together:

```bash
git clone https://github.com/Ishannaik/CloakBin.git
cd CloakBin
cp .env.example .env
# Edit .env: set ADMIN_USER, ADMIN_PASS, and ORIGIN (the URL people use to reach it)
docker compose up -d
```

CloakBin is then on `http://localhost:3000`. Pastes are kept in the `mongo-data` volume, so they survive restarts and upgrades.

To try it without a database (pastes are lost when the container stops):

```bash
docker run -p 127.0.0.1:3000:3000 \
  -e DB_TYPE=memory \
  -e ADMIN_USER=admin -e ADMIN_PASS=change-me \
  -e ORIGIN=http://localhost:3000 \
  ghcr.io/ishannaik/cloakbin:latest
```

| Variable                   | Required       | Notes                                                                                                                               |
| -------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `DB_TYPE`                  | yes            | `mongodb` or `memory`                                                                                                               |
| `MONGODB_URI`              | with `mongodb` | Set for you by `docker-compose.yml`                                                                                                 |
| `ADMIN_USER`, `ADMIN_PASS` | yes            | Admin panel login at `/admin`                                                                                                       |
| `ORIGIN`                   | yes            | Public URL, e.g. `https://paste.example.com`. Admin login is rejected if it does not match the browser's address.                   |
| `MAX_PASTE_BYTES`          | no             | Default 10 MiB                                                                                                                      |
| `CREATE_REQUIRES_LOGIN`    | no             | `true` lets only signed-in members create pastes. Default `false`. See [Members-only paste creation](#members-only-paste-creation). |
| `RATE_LIMIT_*`             | no             | Per-IP request limits. See [Rate limits](#rate-limits).                                                                             |
| `PORT`                     | no             | Host port for Compose, default `3000`                                                                                               |
| `BIND_ADDRESS`             | no             | Host interface for Compose, default `127.0.0.1`. Set `0.0.0.0` only if nothing else should sit in front.                            |
| `BODY_SIZE_LIMIT`          | no             | Largest request accepted, default `12M`. Raise it if you raise `MAX_PASTE_BYTES`.                                                   |

Compose publishes CloakBin on `127.0.0.1` only, so put a reverse proxy with HTTPS (Caddy, Nginx, Traefik) in front of it to make it public. The decryption key lives in the URL fragment, which browsers never send to the server, so HTTPS protects the ciphertext and the admin login.

To upgrade: `docker compose pull && docker compose up -d` (or `docker compose up -d --build` from a newer checkout).

### Members-only paste creation

By default anyone who can reach your instance can create pastes. To stop strangers and spammers from using it, set:

```bash
CREATE_REQUIRES_LOGIN=true
```

and restart. Then:

- Creating a paste needs a member account (or the admin login). Visitors who are not signed in see the sign-in page, and `POST /api/paste` returns `401`.
- Reading a paste by its link still works for anyone. Encryption does not change: the key stays in the URL fragment and the server only stores ciphertext.
- There is no public sign-up. In **Admin > Users**, select **Create invite link** and send the link to one person. A link works once and expires after 7 days. The person picks a username and password, and is signed in.
- Deleting a member in **Admin > Users** signs them out at once. Their pastes stay until they expire.

Members sign in at `/login`. Passwords are hashed with scrypt, sessions last 30 days, and sign-in is rate-limited per IP and per username. The command-line uploader does not support member sign-in yet, so it cannot create pastes on a members-only instance.

### Rate limits

Each client IP gets these limits. Set a variable to change one; unset or empty keeps the default.

| Variable                     | Default | Window     | Applies to                                              |
| ---------------------------- | ------- | ---------- | ------------------------------------------------------- |
| `RATE_LIMIT_CREATE_PER_MIN`  | `10`    | 1 minute   | Creating pastes (`POST /api/paste`)                     |
| `RATE_LIMIT_READ_PER_MIN`    | `60`    | 1 minute   | Reading and burning pastes (`/api/paste/<id>`)          |
| `RATE_LIMIT_LOGIN_PER_15MIN` | `10`    | 15 minutes | Sign-in forms: `/login`, `/admin/login`, invite sign-up |
| `RATE_LIMIT_DEFAULT_PER_MIN` | `100`   | 1 minute   | Every other request except `/api/health`                |

Each value must be a whole number from 1 to 100000. Anything else (`0`, `-5`, `1.5`, `lots`) stops the server at startup with an error that names the variable. The windows cannot be changed.

The limits only hold behind a reverse proxy you trust, with the app port not reachable directly. CloakBin takes the client IP from the first address in `X-Forwarded-For`, then `CF-Connecting-IP`, then `X-Real-IP`, and only then from the connection itself. A client that can reach the app port directly can send these headers itself, with a new address on every request, and get a fresh counter each time. That includes the sign-in limit. Compose binds the port to `127.0.0.1` for this reason. Configure the proxy to replace `X-Forwarded-For` with the address the connection came from, not to append to it; with nginx, for example, use `proxy_set_header X-Forwarded-For $remote_addr;` rather than `$proxy_add_x_forwarded_for`.

Higher create, read and default limits are meant for trusted or private setups, such as an instance reachable only over a VPN or tailnet. They still let one client use more CPU, memory and storage, so size them to what your server can handle. Raising `RATE_LIMIT_LOGIN_PER_15MIN` is not recommended: it is what slows password guessing from one address, and the only limit on guessing the admin password. Member sign-in also has a lockout of 10 failures per username per 15 minutes, which this variable does not change.

The counters live in server memory: a restart clears them, and each server process keeps its own.

### Health Check

For container orchestrators (Docker, Kubernetes, Fly.io, Railway, etc.) to monitor readiness and trigger restarts:

**Healthy** — `200`:

```json
{ "ok": true, "db": "mongodb" }
```

**Unhealthy** — `503` (e.g. database unreachable):

```json
{ "ok": false, "error": "database unavailable" }
```

This endpoint is excluded from rate limiting so orchestrators can poll it frequently.

## Deploy CloakBin at your company

CloakBin is free to self-host. If you want it running on your own infrastructure without doing the setup yourself, I can handle it for you.

I cover deployment, custom domains, SSO, security hardening, and ongoing support, priced to what your team needs. This is a paid engagement.

Email me at [ishannaik7@gmail.com](mailto:ishannaik7@gmail.com) with your requirements and I'll send a quote.

## Contributing

PRs welcome! Please:

1. Fork the repo
2. Create a feature branch
3. Make your changes
4. Submit a PR

Ask questions or swap ideas with other contributors on [Discord](https://discord.gg/KKvtRhQvRv).

## Acknowledgments

- [PrivateBin](https://privatebin.info/) - Zero-knowledge inspiration
- [CodeMirror](https://codemirror.net/) - Editor component
- [Lucide](https://lucide.dev/) - Icons

## Contributors

[![Contributors](https://readme-contribs.as93.net/contributors/Ishannaik/CloakBin?shape=circle)](https://github.com/Ishannaik/CloakBin/graphs/contributors)

## Star Gazers

[![Star Gazers](https://readme-contribs.as93.net/stargazers/Ishannaik/CloakBin?shape=circle)](https://github.com/Ishannaik/CloakBin/stargazers)

## License

GNU Affero General Public License v3.0 (AGPL-3.0) - see [LICENSE](LICENSE)

If you run a modified version of CloakBin as a network service, AGPL §13 requires you to offer the modified source to your users.

---

<div align="center">

Made by [Ishan Naik](https://github.com/Ishannaik)

</div>
