# API documentation

This document describes the HTTP API endpoints for creating, retrieving,
burning, listing and deleting encrypted pastes.

Rate limits below are per client IP and are the defaults. A self-hosted instance
can change them with the `RATE_LIMIT_*` variables named in each section (see
[Rate limits](../README.md#rate-limits) in the README).

## Encryption

The server stores and returns ciphertext for pastes without receiving the
decryption key or password. Content is encrypted on the client before being
sent to the server.

## Salt and `hasPassword`

The client generates a random 16-byte salt (standard base64) for
password-protected pastes and includes it in the create request. The server
sets `hasPassword` to `true` whenever `salt` is non-empty. Passwordless pastes
omit `salt` from responses and return `hasPassword: false`.

## POST `/api/paste`

Creates a new encrypted paste.

### Request body

```json
{
	"content": "string",
	"expiry": "10m | 30m | 1h | 24h | 7d | 30d",
	"salt": "string (optional)",
	"burnAfterRead": "boolean (optional)",
	"language": "string (optional)",
	"authHash": "string (optional, burn-after-read only)"
}
```

`authHash` lets the burn endpoint check that the reader holds the key. It is the
SHA-256 (64 lowercase hex characters) of the access proof described under
[`POST /api/paste/[id]/burn`](#post-apipasteidburn). Send it with every
burn-after-read paste. Without it, anyone who knows the paste ID can burn the
paste.

### Response body

**201 Created**

```json
{
	"id": "string"
}
```

### Error codes

Errors are returned as JSON objects with an `error` field:

| Code | Error body                                                                               |
| ---- | ---------------------------------------------------------------------------------------- |
| 400  | `{"error": "Invalid JSON in request body"}`                                              |
| 400  | `{"error": "Content must be a string"}`                                                  |
| 400  | `{"error": "Content cannot be empty"}`                                                   |
| 400  | `{"error": "Expiry must be one of: \"10m\", \"30m\", \"1h\", \"24h\", \"7d\", \"30d\""}` |
| 400  | `{"error": "burnAfterRead must be a boolean"}`                                           |
| 400  | `{"error": "authHash must be 64 lowercase hex characters"}`                              |
| 400  | `{"error": "authHash is only allowed with burnAfterRead"}`                               |
| 413  | `{"error": "Content exceeds maximum size of <max bytes> bytes"}`                         |
| 429  | `{"error": "Too many requests", "retryAfter": <seconds>}`                                |
| 500  | `{"error": "<error message from result.error>"}`                                         |
| 500  | `{"error": "Internal server error"}`                                                     |

### Rate limits

- 10 requests per minute by default (`RATE_LIMIT_CREATE_PER_MIN`).

### curl example

```bash
curl -X POST https://oss.cloakbin.com/api/paste \
  -H "Content-Type: application/json" \
  -d '{
    "content": "<pre-encrypted-ciphertext>",
    "expiry": "24h"
  }'
```

In this example, `content` is a placeholder. The server accepts any non-empty
string and does not check the ciphertext format.

## GET `/api/paste/[id]`

Retrieves an encrypted paste by ID. This endpoint never deletes the paste.

For burn-after-read pastes, `content` is `null`: this endpoint returns only
their metadata. To read a burn-after-read paste, use
`POST /api/paste/[id]/burn`, which returns the content and deletes the paste in
the same operation.

### Request body

There is no request body.

### Response body

**200 OK**

```json
{
	"content": "string (null for burn-after-read pastes)",
	"createdAt": "YYYY-MM-DDTHH:mm:ss.sssZ",
	"expiresAt": "YYYY-MM-DDTHH:mm:ss.sssZ",
	"hasPassword": "boolean",
	"salt": "string (omitted for passwordless pastes)",
	"burnAfterRead": "boolean",
	"language": "string"
}
```

### Error codes

Errors are returned as JSON objects with an `error` field:

| Code | Error body                                                |
| ---- | --------------------------------------------------------- |
| 400  | `{"error": "Invalid paste ID"}`                           |
| 404  | `{"error": "Paste not found"}`                            |
| 404  | `{"error": "Paste has expired"}`                          |
| 429  | `{"error": "Too many requests", "retryAfter": <seconds>}` |
| 500  | `{"error": "<error message from result.error>"}`          |
| 500  | `{"error": "Internal server error"}`                      |

### Rate limits

- 60 requests per minute by default (`RATE_LIMIT_READ_PER_MIN`).

### curl example

```bash
curl https://oss.cloakbin.com/api/paste/<id>
```

## POST `/api/paste/[id]/burn`

Ensures burn-after-read pastes can only be viewed once. The paste is deleted
from the database in the same operation that returns its content, preventing
multiple views.

### Request body

```json
{
	"access": "string (base64url, 32 bytes)"
}
```

`access` proves that the reader holds the paste key, without revealing it:

```
access   = HKDF-SHA256(ikm = raw 32-byte AES key, salt = empty, info = "cloakbin access v1", length = 32)
authHash = hex(SHA-256(access))
```

For a password paste, the AES key is the PBKDF2-SHA256 key (600,000 rounds) that
encrypts the paste. The creator sends `authHash` to `POST /api/paste`. The reader
derives `access` from the same key and sends it here. A paste created without an
`authHash` (older clients) burns with an empty body, as before.

Rules for a paste with an `authHash`:

- No `access`: 400, nothing is deleted or counted.
- Wrong `access` on a link paste: 401 and the paste is kept. There is no limit,
  because the key is 256 random bits and cannot be guessed.
- Wrong `access` on a password paste: 401 with `attemptsLeft`. The paste is kept.
  The 5th wrong password deletes the paste unread (410). The server cannot tell a
  wrong password from a random value, so 5 random values also delete it.

`GET /api/paste/[id]` returns `"requiresAccessProof": true` for burn pastes that
have an `authHash`, so a client knows whether a wrong key keeps the paste.

### Response body

**200 OK**

```json
{
	"content": "string",
	"createdAt": "YYYY-MM-DDTHH:mm:ss.sssZ",
	"expiresAt": "YYYY-MM-DDTHH:mm:ss.sssZ",
	"hasPassword": "boolean",
	"salt": "string (omitted for passwordless pastes)",
	"burnAfterRead": "boolean",
	"language": "string"
}
```

### Error codes

Errors are returned as JSON objects with an `error` field:

| Code | Error body                                                                |
| ---- | ------------------------------------------------------------------------- |
| 400  | `{"error": "Invalid paste ID"}`                                           |
| 400  | `{"error": "access must be base64url of 32 bytes"}`                       |
| 400  | `{"error": "This paste needs an access proof. ..."}`                      |
| 401  | `{"error": "Wrong key for this paste", "attemptsLeft": null}`             |
| 401  | `{"error": "Wrong password", "attemptsLeft": <1-4>}`                      |
| 404  | `{"error": "Paste not found"}`                                            |
| 410  | `{"error": "Too many wrong passwords. ...", "reason": "tooManyAttempts"}` |
| 429  | `{"error": "Too many requests", "retryAfter": <seconds>}`                 |
| 500  | `{"error": "<error message from result.error>"}`                          |
| 500  | `{"error": "Internal server error"}`                                      |

### Rate limits

- 60 requests per minute by default (same bucket as paste reads, `RATE_LIMIT_READ_PER_MIN`).

### curl example

```bash
curl -X POST https://oss.cloakbin.com/api/paste/<id>/burn \
	-H 'Content-Type: application/json' \
	-d '{"access": "<base64url access proof>"}'
```

## Member tokens

The endpoints below that say "member session" accept either the `cb_session`
cookie (signed in on the website) or the same session token sent by a client
such as the CLI:

```
Authorization: Bearer <token>
```

The `Authorization` header is read only on `POST /api/paste`,
`GET /api/paste/[id]`, `POST /api/paste/[id]/burn`, `DELETE /api/paste/[id]` and
`GET /api/cli/pastes`. Every other route ignores it. A token that matches no
live session gets 401 on those routes; the request is not served anonymously.
A token never grants admin rights.

Pastes created by a signed-in member record that member as their owner, so
they can list and delete them later. Pastes created anonymously or by the admin
have no owner. The owner is never returned by `GET /api/paste/[id]`.

## DELETE `/api/paste/[id]`

Deletes one of your own pastes. Needs a member session. The admin panel is the
only way to delete someone else's paste.

### Request body

There is no request body.

### Response body

**200 OK**

```json
{ "success": true }
```

### Error codes

| Code | Error body                                                |
| ---- | --------------------------------------------------------- |
| 400  | `{"error": "Invalid paste ID"}`                           |
| 401  | `{"error": "Not signed in"}`                              |
| 403  | `{"error": "You can only delete your own pastes"}`        |
| 404  | `{"error": "Paste not found"}`                            |
| 429  | `{"error": "Too many requests", "retryAfter": <seconds>}` |
| 500  | `{"error": "Internal server error"}`                      |

A paste created without a login has no owner, so it gets 403.

### Rate limits

- 100 requests per minute by default (the default bucket, `RATE_LIMIT_DEFAULT_PER_MIN`).

### curl example

```bash
curl -X DELETE -H "Authorization: Bearer <token>" \
  https://oss.cloakbin.com/api/paste/<id>
```

## GET `/api/cli/pastes`

Lists your own unexpired pastes, newest first. Needs a member session. The
response holds metadata only: no content, ciphertext, salt or key.

### Query parameters

| Name     | Description                                              |
| -------- | -------------------------------------------------------- |
| `limit`  | Page size, 1 to 100. Default 50. Larger values give 100. |
| `cursor` | The `nextCursor` of the previous page. Opaque.           |

### Response body

**200 OK**

```json
{
	"pastes": [
		{
			"id": "string",
			"customUrl": null,
			"createdAt": "YYYY-MM-DDTHH:mm:ss.sssZ",
			"expiresAt": "YYYY-MM-DDTHH:mm:ss.sssZ",
			"size": "number (bytes of stored ciphertext)",
			"language": "string",
			"burnAfterRead": "boolean",
			"hasPassword": "boolean"
		}
	],
	"nextCursor": "string, or null on the last page"
}
```

`customUrl` is always `null` on a self-hosted instance. The response carries
`Cache-Control: private, no-store`.

### Error codes

| Code | Error body                                                |
| ---- | --------------------------------------------------------- |
| 400  | `{"error": "limit must be a number from 1 to 100"}`       |
| 400  | `{"error": "Invalid cursor"}`                             |
| 401  | `{"error": "Not signed in"}`                              |
| 429  | `{"error": "Too many requests", "retryAfter": <seconds>}` |
| 500  | `{"error": "Internal server error"}`                      |

### Rate limits

- 100 requests per minute by default (the default bucket, `RATE_LIMIT_DEFAULT_PER_MIN`).

### curl example

```bash
curl -H "Authorization: Bearer <token>" \
  "https://oss.cloakbin.com/api/cli/pastes?limit=20"
```

## GET `/api/config`

Public settings a client needs before it creates a paste. No authentication.
The CLI reads it to offer only the expiry values this server accepts.

### Request body

There is no request body.

### Response body

**200 OK**

```json
{
	"expiries": ["10m", "30m", "1h", "24h", "7d", "30d"]
}
```

`expiries` lists every value `POST /api/paste` accepts for `expiry`, shortest
first. The response carries `Cache-Control: public, max-age=300`.

A server older than this endpoint answers 404; clients then fall back to their
own list.

### Error codes

| Code | Error body                                                |
| ---- | --------------------------------------------------------- |
| 429  | `{"error": "Too many requests", "retryAfter": <seconds>}` |

### Rate limits

- 100 requests per minute by default (the default bucket, `RATE_LIMIT_DEFAULT_PER_MIN`).

### curl example

```bash
curl https://oss.cloakbin.com/api/config
```

## GET `/api/health`

Health check for load balancers and container orchestrators. Verifies that the
configured database is reachable.

### Request body

There is no request body.

### Response body

**200 OK**

```json
{
	"ok": true,
	"db": "memory | mongodb"
}
```

`db` is the value of the `DB_TYPE` environment variable.

### Error codes

| Code | Error body                                       |
| ---- | ------------------------------------------------ |
| 503  | `{"ok": false, "error": "database unavailable"}` |

### Rate limits

- Not rate-limited.

### curl example

```bash
curl https://oss.cloakbin.com/api/health
```
