// POST /api/paste accepts only the listed expiry strings, not keys inherited from Object.prototype.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '$lib/db';
import { POST } from './+server';
import type { RequestEvent } from './$types';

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

beforeEach(() => {
	vi.stubEnv('CREATE_REQUIRES_LOGIN', 'false');
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

describe('POST /api/paste expiry validation', () => {
	// Each value is wrapped in an array: it.each spreads a bare array into separate arguments.
	it.each([
		['constructor'],
		['__proto__'],
		['toString'],
		['hasOwnProperty'],
		[['1h']],
		[{ toString: '1h' }]
	])('rejects %j with 400 and stores nothing', async (expiry) => {
		const createPaste = vi.spyOn(db, 'createPaste');

		const res = await POST(createEvent({ content: 'ciphertext', expiry }));

		expect(res.status).toBe(400);
		expect(await res.json()).toEqual({
			error: 'Expiry must be one of: "10m", "30m", "1h", "24h", "7d", "30d"'
		});
		expect(createPaste).not.toHaveBeenCalled();
	});
});
