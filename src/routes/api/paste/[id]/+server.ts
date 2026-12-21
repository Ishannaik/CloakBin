/**
 * GET /api/paste/[id] - Retrieve an encrypted paste by ID
 *
 * Response:
 * Success: {
 *   content: string | null,   // null for burn-after-read pastes; read those via POST /burn
 *   createdAt: string,
 *   expiresAt: string,
 *   hasPassword: boolean,
 *   salt?: string,
 *   burnAfterRead: boolean
 * }
 * Error: { error: string }
 */

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '$lib/db';

export const GET: RequestHandler = async ({ params }) => {
	try {
		const { id } = params;

		// Validate ID
		if (!id || typeof id !== 'string' || id.trim().length === 0) {
			return json({ error: 'Invalid paste ID' }, { status: 400 });
		}

		// Fetch paste from database
		const result = await db.getPaste(id);

		if (!result.success) {
			return json({ error: result.error }, { status: 500 });
		}

		const paste = result.data;

		// Check if paste exists
		if (!paste) {
			return json({ error: 'Paste not found' }, { status: 404 });
		}

		// Check if paste has expired
		if (new Date() > paste.expiresAt) {
			return json({ error: 'Paste has expired' }, { status: 404 });
		}

		// Burn-after-read pastes are neither deleted nor readable here: GET returns
		// their metadata only, so the client can warn first. Their content comes only
		// from POST /api/paste/[id]/burn, which deletes and returns it in one step.
		const responseData = {
			content: paste.burnAfterRead ? null : paste.content,
			createdAt: paste.createdAt.toISOString(),
			expiresAt: paste.expiresAt.toISOString(),
			hasPassword: paste.hasPassword,
			salt: paste.salt ?? undefined,
			burnAfterRead: paste.burnAfterRead,
			language: paste.language || 'plaintext',
			// Burn pastes only: tells the client whether a wrong key or password keeps the paste
			...(paste.burnAfterRead ? { requiresAccessProof: !!paste.requiresAccessProof } : {})
		};

		// PERF/SECURITY: Decide if this response is safe to share via CDN cache.
		// Encrypted pastes are immutable once created, so non-burn pastes can be
		// cached publicly for a short window. Burn-after-read pastes must never
		// be cached because each fetch may trigger destruction.
		const isCacheable = !paste.burnAfterRead;

		const responseHeaders = new Headers({
			'Content-Type': 'application/json'
		});

		if (isCacheable) {
			responseHeaders.set('Cache-Control', 'public, s-maxage=60');
		} else {
			responseHeaders.set('Cache-Control', 'private, no-store, no-cache, must-revalidate');
		}

		return new Response(JSON.stringify(responseData), {
			status: 200,
			headers: responseHeaders
		});
	} catch (error) {
		console.error('Error retrieving paste:', error);
		return json({ error: 'Internal server error' }, { status: 500 });
	}
};

/**
 * DELETE /api/paste/[id] - Delete one of your own pastes
 *
 * Needs a member session: the `cb_session` cookie or a CLI token (`Authorization: Bearer`).
 * 200 { success: true } | 401 not signed in | 403 not your paste | 404 not found or expired
 *
 * Other ways a paste is removed: POST /burn (burn-after-read), expiry, and the admin panel.
 */
export const DELETE: RequestHandler = async ({ params, locals }) => {
	try {
		// SECURITY: owner only. This route never reads locals.isAdmin, so neither an admin
		// cookie nor a CLI token can delete someone else's paste here; admins use the panel.
		if (!locals.user) {
			return json({ error: 'Not signed in' }, { status: 401 });
		}

		const { id } = params;
		if (!id || id.trim().length === 0) {
			return json({ error: 'Invalid paste ID' }, { status: 400 });
		}

		const result = await db.getPaste(id);
		if (!result.success) {
			return json({ error: result.error }, { status: 500 });
		}
		const paste = result.data;
		if (!paste || new Date() > paste.expiresAt) {
			return json({ error: 'Paste not found' }, { status: 404 });
		}
		// Pastes created without a login have no owner, so nobody can delete them this way.
		if (!paste.ownerId || paste.ownerId !== locals.user.id) {
			return json({ error: 'You can only delete your own pastes' }, { status: 403 });
		}

		const deleted = await db.deletePaste(id);
		if (!deleted.success) {
			return json({ error: deleted.error }, { status: 500 });
		}
		return json({ success: true }, { headers: { 'Cache-Control': 'private, no-store' } });
	} catch (error) {
		console.error('Error deleting paste:', error);
		return json({ error: 'Internal server error' }, { status: 500 });
	}
};
