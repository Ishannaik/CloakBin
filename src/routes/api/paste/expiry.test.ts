// The expiry choices POST /api/paste accepts and the expiresAt each one stores.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, type Paste } from '$lib/db';
import { POST } from './+server';
import type { RequestEvent } from './$types';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-01T12:00:00.000Z');

/** A complete RequestEvent for the create route; the handler reads only request and locals. */
function createEvent(body: unknown): RequestEvent {
	const url = new URL('http://localhost/api/paste');
	return {
		cookies: {
			get: () => undefined,
			getAll: () => [],
			set: () => undefined,
			delete: () => undefined,
			serialize: () => ''
		},
		fetch,
		getClientAddress: () => '127.0.0.1',
		locals: { user: null, isAdmin: false },
		params: {},
		platform: undefined,
		request: new Request(url, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body)
		}),
		route: { id: '/api/paste' },
		setHeaders: () => undefined,
		url,
		isDataRequest: false,
		isSubRequest: false,
		tracing: { enabled: false, root: {}, current: {} },
		isRemoteRequest: false
	};
}

async function createPaste(expiry: unknown): Promise<Response> {
	return POST(createEvent({ content: 'ciphertext', expiry }));
}

async function storedPaste(id: string): Promise<Paste | null> {
	const stored = await db.getPaste(id);
	if (!stored.success) throw new Error(stored.error);
	return stored.data;
}

async function storedExpiresAt(res: Response): Promise<number | undefined> {
	const { id } = await res.json();
	return (await storedPaste(id))?.expiresAt.getTime();
}

beforeEach(() => {
	vi.stubEnv('CREATE_REQUIRES_LOGIN', 'false');
	vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

describe('POST /api/paste expiry', () => {
	it.each([
		['10m', 10 * MINUTE],
		['30m', 30 * MINUTE],
		['1h', HOUR],
		['24h', 24 * HOUR],
		['7d', 7 * DAY],
		['30d', 30 * DAY]
	])('accepts %s and stores expiresAt = now + that duration', async (expiry, durationMs) => {
		const res = await createPaste(expiry);

		expect(res.status).toBe(201);
		expect(await storedExpiresAt(res)).toBe(NOW.getTime() + durationMs);
	});

	it.each(['5m', '1y', '10M', '30D', '', 'never', 600000, null])(
		'rejects %j with 400',
		async (expiry) => {
			const res = await createPaste(expiry);

			expect(res.status).toBe(400);
		}
	);

	it('lists every accepted value, shortest first, in the error', async () => {
		const res = await createPaste('5m');

		expect(await res.json()).toEqual({
			error: 'Expiry must be one of: "10m", "30m", "1h", "24h", "7d", "30d"'
		});
	});

	it('serves a 10m paste until it expires, then not', async () => {
		const res = await createPaste('10m');
		expect(res.status).toBe(201);
		const { id } = await res.json();

		vi.setSystemTime(NOW.getTime() + 10 * MINUTE - 1);
		expect((await storedPaste(id))?.id).toBe(id);

		vi.setSystemTime(NOW.getTime() + 10 * MINUTE + 1);
		expect(await storedPaste(id)).toBeNull();
	});
});
