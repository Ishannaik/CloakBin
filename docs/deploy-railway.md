# Deploy to Railway

Run CloakBin as one [Railway](https://railway.com) web service built from the repository's existing `Dockerfile`. Pair it with Railway's MongoDB service or an external MongoDB such as MongoDB Atlas.

You need a Railway account, a fork or clone of this repository, and a MongoDB connection string.

## Environment variables

Set these in your CloakBin service's **Variables** tab. See `.env.example` for the full list and defaults.

| Variable                   | Required       | Notes                                                                                                |
| -------------------------- | -------------- | ---------------------------------------------------------------------------------------------------- |
| `DB_TYPE`                  | yes            | `mongodb`, or `memory` to try it out (pastes are lost on restart)                                    |
| `MONGODB_URI`              | with `mongodb` | `${{MongoDB.MONGO_URL}}` if using Railway's MongoDB service, or an external `mongodb+srv://...` URI  |
| `ADMIN_USER`, `ADMIN_PASS` | yes            | Admin panel login at `/admin`                                                                        |
| `ORIGIN`                   | yes            | Public URL, e.g. `https://my-cloakbin.up.railway.app`. Admin login is rejected if it does not match. |
| `MAX_PASTE_BYTES`          | no             | Default 10 MiB. Read the note below before raising it.                                               |
| `CREATE_REQUIRES_LOGIN`    | no             | `true` lets only signed-in members create pastes                                                     |
| `RATE_LIMIT_*`             | no             | Per-IP request limits; see [Rate limits](../README.md#rate-limits)                                   |

The `Dockerfile` already sets `HOST=0.0.0.0`, `PORT=3000`, and `BODY_SIZE_LIMIT=12M`. Railway injects `PORT` at runtime, and `@sveltejs/adapter-node` listens on that port automatically.

Two limits apply if you raise `MAX_PASTE_BYTES`:

- Raise `BODY_SIZE_LIMIT` above it too, with room for the JSON around the paste, or larger pastes are rejected before they reach the app.
- Keep it well below 16 MiB, for example at most 15 MiB. MongoDB stores each paste as one document, and a document cannot exceed 16 MiB including the paste's other fields. A larger paste passes the size check and then fails when it is saved.

## 1. Create the Railway project and database

1. Create a new project in Railway and add a **MongoDB** database service (or prepare an external MongoDB Atlas connection string with a database name in the path, e.g. `/cloakbin`).
2. Add a new service from your GitHub repository (`CloakBin`). Railway detects the root `Dockerfile` automatically.

## 2. Configure variables and deploy

1. In the CloakBin service's **Variables** tab, add `DB_TYPE`, `MONGODB_URI`, `ADMIN_USER`, `ADMIN_PASS`, and `ORIGIN`.
   - If you do not have a public domain yet, generate one under **Settings > Networking > Generate Domain**, then copy that `https://...` URL into `ORIGIN`.
2. In **Settings > Deploy**, set **Healthcheck Path** to `/api/health`. `/api/health` returns `503` when the database is unreachable (see [API.md](API.md)).
3. Keep the service at **1 replica** (do not enable horizontal scaling or serverless sleep). Rate limits and sign-in lockouts live in server memory, so extra replicas or restarts would split or clear those counters.

Trigger a deploy (or push to your connected branch) and verify the health endpoint:

```bash
curl https://my-cloakbin.up.railway.app/api/health
# {"ok":true,"db":"mongodb"}
```

## Custom domain

Add your domain under **Settings > Networking > Custom Domain**, update the DNS record as instructed, and update `ORIGIN` (for example `https://paste.example.com`) so admin and member logins match the browser origin.

## Upgrading

Push or merge upstream changes to your connected branch and Railway will rebuild from the `Dockerfile` and redeploy.
