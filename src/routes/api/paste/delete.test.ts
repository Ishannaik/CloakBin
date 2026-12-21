import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { POST } from './+server';
import { DELETE, GET } from './[id]/+server';
import { db } from '$lib/db';

type User = { id: string; username: string } | null;
const alice = { id: 'user-alice', username: 'alice' };
const bob = { id: 'user-bob', username: 'bob' };

beforeEach(() => {
	vi.stubEnv('CREATE_REQUIRES_LOGIN', 'false');
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

async function create(user: User, isAdmin = false): Promise<string> {
	const request = new Request('http://localhost/api/paste', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ content: 'ciphertext', expiry: '1h' })
	});
	const res = await POST({ request, locals: { user, isAdmin } } as unknown as Parameters<
		typeof POST
	>[0]);
	expect(res.status).toBe(201);
	return (await res.json()).id;
}

function del(id: string, user: User, isAdmin = false) {
	return DELETE({ params: { id }, locals: { user, isAdmin } } as unknown as Parameters<
		typeof DELETE
	>[0]);
}

function get(id: string) {
	return GET({ params: { id } } as unknown as Parameters<typeof GET>[0]);
}

describe('DELETE /api/paste/:id', () => {
	it('lets the owner delete their paste', async () => {
		const id = await create(alice);
		const res = await del(id, alice);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ success: true });
		expect((await get(id)).status).toBe(404);
	});

	it('refuses another member with 403 and keeps the paste', async () => {
		const id = await create(alice);
		expect((await del(id, bob)).status).toBe(403);
		expect((await get(id)).status).toBe(200);
	});

	it('refuses an anonymous paste with 403: it has no owner', async () => {
		const id = await create(null);
		expect((await del(id, alice)).status).toBe(403);
		expect((await get(id)).status).toBe(200);
	});

	it('needs a member: 401 without one', async () => {
		const id = await create(alice);
		expect((await del(id, null)).status).toBe(401);
		expect((await get(id)).status).toBe(200);
	});

	it('gives admins no delete rights here (they use the admin panel)', async () => {
		const id = await create(alice);
		expect((await del(id, null, true)).status).toBe(401);
		expect((await del(id, bob, true)).status).toBe(403);
		expect((await get(id)).status).toBe(200);
	});

	it('answers 404 for an unknown or expired paste', async () => {
		expect((await del('nope1234', alice)).status).toBe(404);
		vi.useFakeTimers();
		const id = await create(alice);
		vi.advanceTimersByTime(60 * 60 * 1000 + 1000);
		expect((await del(id, alice)).status).toBe(404);
	});

	it('stores the owner but never returns it from the public GET', async () => {
		const id = await create(alice);
		const stored = await db.getPaste(id);
		expect(stored.success && stored.data?.ownerId).toBe(alice.id);
		const body = await (await get(id)).json();
		expect(body).not.toHaveProperty('ownerId');
	});

	it('does not give admin-created pastes an owner', async () => {
		vi.stubEnv('CREATE_REQUIRES_LOGIN', 'true');
		const id = await create(null, true);
		const stored = await db.getPaste(id);
		expect(stored.success && stored.data?.ownerId).toBeNull();
	});
});
