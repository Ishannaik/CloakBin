// GET /api/config tells clients (the CLI) which expiry values POST /api/paste accepts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './+server';
import type { RequestEvent } from './$types';
import { POST } from '../paste/+server';
import type { RequestEvent as PasteRequestEvent } from '../paste/$types';
import { EXPIRY_DURATIONS } from '$lib/server/expiry';

/** A complete RequestEvent for the config route; the handler reads none of it. */
function configEvent(): RequestEvent {
	const url = new URL('http://localhost/api/config');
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
		request: new Request(url),
		route: { id: '/api/config' },
		setHeaders: () => undefined,
		url,
		isDataRequest: false,
		isSubRequest: false,
		tracing: { enabled: false, root: {}, current: {} },
		isRemoteRequest: false
	};
}

/** A complete RequestEvent for the create route; the handler reads only request and locals. */
function createPasteEvent(expiry: string): PasteRequestEvent {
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
			body: JSON.stringify({ content: 'ciphertext', expiry })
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

async function listedExpiries(): Promise<unknown[]> {
	const res = await GET(configEvent());
	const body: unknown = await res.json();
	if (typeof body !== 'object' || body === null || !('expiries' in body)) {
		throw new Error('response has no expiries field');
	}
	if (!Array.isArray(body.expiries)) throw new Error('expiries is not an array');
	return body.expiries;
}

beforeEach(() => {
	vi.stubEnv('CREATE_REQUIRES_LOGIN', 'false');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe('GET /api/config', () => {
	it('returns 200 JSON with only the expiry list, shortest first', async () => {
		const res = await GET(configEvent());

		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toMatch(/^application\/json/);
		expect(await res.json()).toEqual({ expiries: ['10m', '30m', '1h', '24h', '7d', '30d'] });
	});

	it('lets shared caches keep it for five minutes', async () => {
		const res = await GET(configEvent());

		expect(res.headers.get('cache-control')).toBe('public, max-age=300');
	});

	it('lists every expiry the server knows, each exactly once', async () => {
		const expiries = await listedExpiries();

		expect([...expiries].sort()).toEqual(Object.keys(EXPIRY_DURATIONS).sort());
	});

	it('lists only values POST /api/paste accepts', async () => {
		const expiries = await listedExpiries();

		const statuses = await Promise.all(
			expiries.map(async (expiry) => (await POST(createPasteEvent(String(expiry)))).status)
		);

		expect(statuses).toEqual(expiries.map(() => 201));
	});
});
