/**
 * POST /api/paste/[id]/burn - Atomically read and delete a burn-after-read paste
 *
 * The paste is deleted in the same operation that returns its content, so it can be viewed once.
 *
 * Request body (optional): { access: string }
 *   access = base64url of the 32-byte access proof derived from the decryption key.
 *   Pastes created with an authHash only burn when SHA-256(access) matches it, so knowing
 *   the paste ID alone cannot destroy the paste. Older pastes without an authHash burn
 *   without a proof.
 *
 * Response:
 * 200: { content, createdAt, expiresAt, hasPassword, salt?, burnAfterRead, language }
 * 400: { error } - bad ID, bad body, or the paste needs a proof and none was sent
 * 401: { error, attemptsLeft } - wrong proof; the paste is kept. attemptsLeft is null
 *      for link-only pastes (no limit) and a number for password pastes
 * 404: { error: "Paste not found" }
 * 410: { error, reason: "tooManyAttempts" } - too many wrong passwords; the paste was
 *      deleted unread
 * 500: { error }
 */

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '$lib/db';

/** base64url of exactly 32 bytes: 43 characters, no padding. */
const ACCESS_PATTERN = /^[A-Za-z0-9_-]{43}$/;

type AccessResult = { ok: true; hash: string | null } | { ok: false };

async function readAccessHash(request: Request): Promise<AccessResult> {
	const text = await request.text();
	if (text.trim() === '') return { ok: true, hash: null };
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return { ok: false };
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false };
	const access = (body as { access?: unknown }).access;
	if (access === undefined || access === null) return { ok: true, hash: null };
	if (typeof access !== 'string' || !ACCESS_PATTERN.test(access)) return { ok: false };
	// WHY no Buffer: this route also runs on edge runtimes without Node globals.
	const binary = atob(access.replace(/-/g, '+').replace(/_/g, '/') + '=');
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	if (bytes.length !== 32) return { ok: false };
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	return { ok: true, hash: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') };
}

export const POST: RequestHandler = async ({ params, request }) => {
	try {
		const { id } = params;

		if (!id || typeof id !== 'string' || id.trim().length === 0) {
			return json({ error: 'Invalid paste ID' }, { status: 400 });
		}

		const access = await readAccessHash(request);
		if (!access.ok) {
			return json({ error: 'access must be base64url of 32 bytes' }, { status: 400 });
		}

		const result = await db.burnPaste(id, access.hash);
		if (!result.success) {
			return json({ error: result.error }, { status: 500 });
		}

		const outcome = result.data;
		switch (outcome.status) {
			case 'notFound':
				return json({ error: 'Paste not found' }, { status: 404 });
			case 'proofRequired':
				return json(
					{ error: 'This paste needs an access proof. Update your client.' },
					{ status: 400 }
				);
			case 'wrongProof':
				return json(
					{
						error: outcome.attemptsLeft === null ? 'Wrong key for this paste' : 'Wrong password',
						attemptsLeft: outcome.attemptsLeft
					},
					{ status: 401 }
				);
			case 'deletedAfterTooManyAttempts':
				return json(
					{
						error: 'Too many wrong passwords. The paste was deleted unread.',
						reason: 'tooManyAttempts'
					},
					{ status: 410 }
				);
			case 'burned': {
				const paste = outcome.paste;
				return json({
					content: paste.content,
					createdAt: paste.createdAt.toISOString(),
					expiresAt: paste.expiresAt.toISOString(),
					hasPassword: paste.hasPassword,
					salt: paste.salt ?? undefined,
					burnAfterRead: paste.burnAfterRead,
					language: paste.language || 'plaintext'
				});
			}
		}
	} catch (error) {
		console.error('Error burning paste:', error);
		return json({ error: 'Internal server error' }, { status: 500 });
	}
};
