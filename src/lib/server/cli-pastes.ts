/**
 * Helpers for GET /api/cli/pastes: page size and the opaque page cursor.
 * Free of $env/$lib imports so they are unit-testable.
 */
import type { OwnedPasteCursor } from '$lib/db/types';

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 100;

/** The page size from `?limit=`: default 50, clamped to 1..100. Null when it is not a number. */
export function parseListLimit(raw: string | null): number | null {
	if (raw === null || raw === '') return DEFAULT_LIST_LIMIT;
	if (!/^\d+$/.test(raw)) return null;
	return Math.min(MAX_LIST_LIMIT, Math.max(1, Number(raw)));
}

// Paste ids are nanoid characters; a cursor carrying anything else was not made here.
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** WHY opaque: clients pass it back unchanged, so the paging key can change later. */
export function encodeCursor(cursor: OwnedPasteCursor): string {
	return Buffer.from(
		JSON.stringify({ t: cursor.createdAt.getTime(), i: cursor.id }),
		'utf8'
	).toString('base64url');
}

/** The cursor from `?cursor=`, null for the first page, or 'invalid'. */
export function decodeCursor(raw: string | null): OwnedPasteCursor | null | 'invalid' {
	if (raw === null || raw === '') return null;
	if (raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return 'invalid';
	try {
		const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
		if (!value || typeof value !== 'object') return 'invalid';
		const { t, i } = value as { t?: unknown; i?: unknown };
		if (typeof t !== 'number' || !Number.isSafeInteger(t) || t < 0) return 'invalid';
		if (typeof i !== 'string' || !ID.test(i)) return 'invalid';
		// WHY: a safe integer can still be past the Date range (8.64e15 ms), giving an Invalid Date.
		const createdAt = new Date(t);
		if (Number.isNaN(createdAt.getTime())) return 'invalid';
		return { createdAt, id: i };
	} catch {
		return 'invalid';
	}
}
