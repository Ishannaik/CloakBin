/**
 * GET /api/cli/pastes?limit=50&cursor=<opaque> - List your own pastes (`cloakbin list`)
 *
 * Needs a member session: a CLI token (`Authorization: Bearer`) or the `cb_session` cookie.
 * Newest first. `limit` defaults to 50, max 100. Pass `nextCursor` back as `cursor` for the
 * next page; it is null on the last page.
 *
 * Response: { pastes: [{ id, customUrl, createdAt, expiresAt, size, language,
 *                        burnAfterRead, hasPassword }], nextCursor }
 *
 * SECURITY: metadata only. No content, ciphertext, salt or key ever appears here.
 */
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '$lib/db';
import { decodeCursor, encodeCursor, parseListLimit } from '$lib/server/cli-pastes';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

export const GET: RequestHandler = async ({ url, locals }) => {
	try {
		if (!locals.user) {
			return json({ error: 'Not signed in' }, { status: 401, headers: NO_STORE });
		}

		const limit = parseListLimit(url.searchParams.get('limit'));
		if (limit === null) {
			return json({ error: 'limit must be a number from 1 to 100' }, { status: 400 });
		}
		const after = decodeCursor(url.searchParams.get('cursor'));
		if (after === 'invalid') {
			return json({ error: 'Invalid cursor' }, { status: 400 });
		}

		const result = await db.listPastesByOwner(locals.user.id, { limit, after });
		if (!result.success) {
			return json({ error: result.error }, { status: 500, headers: NO_STORE });
		}

		return json(
			{
				pastes: result.data.pastes.map((p) => ({
					id: p.id,
					// WHY null: self-hosted instances have no custom paste URLs.
					customUrl: null,
					createdAt: p.createdAt.toISOString(),
					expiresAt: p.expiresAt.toISOString(),
					size: p.sizeBytes,
					language: p.language,
					burnAfterRead: p.burnAfterRead,
					hasPassword: p.hasPassword
				})),
				nextCursor: result.data.next ? encodeCursor(result.data.next) : null
			},
			{ headers: NO_STORE }
		);
	} catch (error) {
		console.error('Error listing pastes:', error);
		return json({ error: 'Internal server error' }, { status: 500, headers: NO_STORE });
	}
};
