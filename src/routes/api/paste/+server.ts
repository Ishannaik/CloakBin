/**
 * POST /api/paste - Create a new encrypted paste
 *
 * Request body:
 * {
 *   content: string,    // encrypted ciphertext
 *   expiry: "10m" | "30m" | "1h" | "24h" | "7d" | "30d",
 *   salt?: string,      // optional salt for password-protected pastes
 *   burnAfterRead?: boolean, // optional burn after read flag
 *   authHash?: string   // optional, burn pastes only: SHA-256 hex of the access proof
 * }
 *
 * Response:
 * Success: { id: string }
 * Error: { error: string }
 *
 * With CREATE_REQUIRES_LOGIN=true, callers without a member or admin session get 401.
 */

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { db } from '$lib/db';
import { normalizePasteLanguage } from '$lib/languages';
import { resolveMaxPasteBytes, utf8ByteLength } from '$lib/server/maxPasteBytes';
import { validateBurnAfterRead } from '$lib/server/burnAfterRead';
import { canCreatePaste } from '$lib/server/accounts/config';
import { createRequiresLogin } from '$lib/server/accounts/env';

/** Max UTF-8 bytes for paste content; override with MAX_PASTE_BYTES (default 10 MiB). */
const MAX_PASTE_BYTES = resolveMaxPasteBytes(env.MAX_PASTE_BYTES);

const EXPIRY_DURATIONS = {
	'10m': 10 * 60 * 1000, // 10 minutes in ms
	'30m': 30 * 60 * 1000, // 30 minutes in ms
	'1h': 60 * 60 * 1000, // 1 hour in ms
	'24h': 24 * 60 * 60 * 1000, // 24 hours in ms
	'7d': 7 * 24 * 60 * 60 * 1000, // 7 days in ms
	'30d': 30 * 24 * 60 * 60 * 1000 // 30 days in ms
} as const;

type ExpiryOption = keyof typeof EXPIRY_DURATIONS;

/** Own keys only: `in` would also accept inherited names such as "constructor" or "__proto__". */
const isExpiryOption = (value: unknown): value is ExpiryOption =>
	typeof value === 'string' && Object.hasOwn(EXPIRY_DURATIONS, value);

interface CreatePasteRequest {
	content: string;
	expiry: ExpiryOption;
	salt?: string;
	burnAfterRead?: boolean;
	language?: string;
	authHash?: string;
}

/** SHA-256 hex digest of the access proof the reader sends to /burn. */
const AUTH_HASH_PATTERN = /^[0-9a-f]{64}$/;

export const POST: RequestHandler = async ({ request, locals }) => {
	try {
		// Checked before the body is read, so anonymous callers cannot make the server parse uploads.
		if (!canCreatePaste(createRequiresLogin(), locals)) {
			return json({ error: 'Sign in to create pastes on this instance' }, { status: 401 });
		}

		// Parse request body
		let body: CreatePasteRequest;
		try {
			body = await request.json();
		} catch {
			return json({ error: 'Invalid JSON in request body' }, { status: 400 });
		}

		const { content, expiry, salt, burnAfterRead, language, authHash } = body;

		// Validate content
		if (typeof content !== 'string') {
			return json({ error: 'Content must be a string' }, { status: 400 });
		}

		if (content.length === 0) {
			return json({ error: 'Content cannot be empty' }, { status: 400 });
		}

		if (utf8ByteLength(content) > MAX_PASTE_BYTES) {
			return json(
				{ error: `Content exceeds maximum size of ${MAX_PASTE_BYTES} bytes` },
				{ status: 413 }
			);
		}

		// Validate expiry
		if (!isExpiryOption(expiry)) {
			return json(
				{ error: 'Expiry must be one of: "10m", "30m", "1h", "24h", "7d", "30d"' },
				{ status: 400 }
			);
		}

		// Calculate expiration date
		const expiresAt = new Date(Date.now() + EXPIRY_DURATIONS[expiry]);

		// Validate burnAfterRead; only a real boolean may enable it, otherwise a
		// stringified "false" (or any other truthy-but-wrong value) from a
		// misbehaving client would silently burn a paste meant to be kept.
		const burnAfterReadValidation = validateBurnAfterRead(burnAfterRead);
		if (!burnAfterReadValidation.valid) {
			return json({ error: 'burnAfterRead must be a boolean' }, { status: 400 });
		}

		// SECURITY: the hash lets /burn check that the reader holds the key. Only burn pastes
		// use it, so a hash on a normal paste is a client bug, not something to store.
		if (authHash !== undefined && authHash !== null) {
			if (typeof authHash !== 'string' || !AUTH_HASH_PATTERN.test(authHash)) {
				return json({ error: 'authHash must be 64 lowercase hex characters' }, { status: 400 });
			}
			if (burnAfterReadValidation.value !== true) {
				return json({ error: 'authHash is only allowed with burnAfterRead' }, { status: 400 });
			}
		}

		// Allowlist language ids; unknown / malicious values fall back to plaintext
		const safeLanguage = normalizePasteLanguage(language);

		// Create paste in database
		const result = await db.createPaste({
			content,
			expiresAt,
			hasPassword: !!salt,
			salt: salt,
			burnAfterRead: burnAfterReadValidation.value,
			language: safeLanguage,
			authHash: authHash ?? null
		});

		if (!result.success) {
			return json({ error: result.error }, { status: 500 });
		}

		// Return paste ID
		return json({ id: result.data.id }, { status: 201 });
	} catch (error) {
		console.error('Error creating paste:', error);
		return json({ error: 'Internal server error' }, { status: 500 });
	}
};
