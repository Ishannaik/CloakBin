# Deploy to a VPS

Run CloakBin directly on any Linux VPS with Node.js, a process manager (`systemd`), and an HTTPS reverse proxy (Caddy or Nginx). No cloud-vendor lock-in.

You need a Linux server with Node.js 22+, `pnpm` (`corepack enable`), a domain pointing at the server, and MongoDB (running locally or on a separate host).

## Environment variables

Create `/opt/cloakbin/.env` from `.env.example`. The key variables are:

| Variable                   | Required       | Example / Notes                                                                               |
| -------------------------- | -------------- | --------------------------------------------------------------------------------------------- |
| `DB_TYPE`                  | yes            | `mongodb`, or `memory` to try it out (pastes are lost on restart)                             |
| `MONGODB_URI`              | with `mongodb` | `mongodb://127.0.0.1:27017/cloakbin` or an external `mongodb+srv://...` URI                   |
| `ADMIN_USER`, `ADMIN_PASS` | yes            | Admin panel login at `/admin`                                                                 |
| `ORIGIN`                   | yes            | Public URL, e.g. `https://paste.example.com`. Admin login is rejected if it does not match.   |
| `HOST`, `PORT`             | recommended    | `127.0.0.1` and `3000` so the Node server is only reachable through the reverse proxy         |
| `BODY_SIZE_LIMIT`          | recommended    | `12M` (`adapter-node` defaults to `512K`, which is smaller than the default 10 MiB paste cap) |
| `MAX_PASTE_BYTES`          | no             | Default 10 MiB. Read the note below before raising it.                                        |
| `CREATE_REQUIRES_LOGIN`    | no             | `true` lets only signed-in members create pastes                                              |
| `RATE_LIMIT_*`             | no             | Per-IP request limits; see [Rate limits](../README.md#rate-limits)                            |

Two limits apply if you raise `MAX_PASTE_BYTES`:

- Raise `BODY_SIZE_LIMIT` (and Nginx's `client_max_body_size` if using Nginx) above it too, with room for the JSON around the paste, or larger pastes are rejected before they reach the app.
- Keep it well below 16 MiB, for example at most 15 MiB. MongoDB stores each paste as one document, and a document cannot exceed 16 MiB including the paste's other fields.

## 1. Build the Node server

```bash
git clone https://github.com/Ishannaik/CloakBin.git /opt/cloakbin
cd /opt/cloakbin
pnpm install --frozen-lockfile
cp .env.example .env
# Edit .env with your MONGODB_URI, ADMIN_USER, ADMIN_PASS, ORIGIN, HOST=127.0.0.1, PORT=3000, BODY_SIZE_LIMIT=12M

# Build a standalone Node server instead of adapter-auto output.
# DB_TYPE=memory is only needed during build if .env is not loaded yet.
DB_TYPE=memory SVELTEKIT_ADAPTER=node pnpm build
```

## 2. Run with systemd

Keep CloakBin as a single process: rate limits and sign-in lockouts live in server memory, so running multiple worker instances splits those counters.

Create `/etc/systemd/system/cloakbin.service`:

```ini
[Unit]
Description=CloakBin
After=network.target

[Service]
Type=simple
User=cloakbin
WorkingDirectory=/opt/cloakbin
EnvironmentFile=/opt/cloakbin/.env
ExecStart=/usr/bin/node /opt/cloakbin/build
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Enable and start it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now cloakbin
sudo systemctl status cloakbin
```

## 3. Configure a reverse proxy with HTTPS

Bind CloakBin to `127.0.0.1:3000` (and do not expose port `3000` in your firewall) so clients can only reach it through the reverse proxy. That ensures `X-Forwarded-For` is set by the proxy for per-IP rate limiting.

### Option A: Caddy

Caddy handles TLS certificates automatically. In `/etc/caddy/Caddyfile`:

```caddyfile
paste.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Reload Caddy:

```bash
sudo systemctl reload caddy
```

### Option B: Nginx

In `/etc/nginx/sites-available/cloakbin`:

```nginx
server {
	listen 80;
	server_name paste.example.com;

	# Match BODY_SIZE_LIMIT so 10 MiB pastes + JSON overhead are not rejected by Nginx
	client_max_body_size 12M;

	location / {
		proxy_pass http://127.0.0.1:3000;
		proxy_http_version 1.1;
		proxy_set_header Host $host;
		proxy_set_header X-Real-IP $remote_addr;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
	}
}
```

Enable the site and provision HTTPS with Certbot:

```bash
sudo ln -s /etc/nginx/sites-available/cloakbin /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d paste.example.com
```

Verify the deployment:

```bash
curl https://paste.example.com/api/health
# {"ok":true,"db":"mongodb"}
```

## Upgrading

```bash
cd /opt/cloakbin
git pull
pnpm install --frozen-lockfile
DB_TYPE=memory SVELTEKIT_ADAPTER=node pnpm build
sudo systemctl restart cloakbin
```
