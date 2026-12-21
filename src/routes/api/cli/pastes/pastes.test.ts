import { describe, it, expect, vi, afterEach } from 'vitest';
import { GET } from './+server';
import { db } from '$lib/db';

type User = { id: string; username: string } | null;
const carol = { id: 'user-carol', username: 'carol' };
const dave = { id: 'user-dave', username: 'dave' };

afterEach(() => {
	vi.useRealTimers();
});

function list(user: User, query = '') {
	const url = new URL(`http://localhost/api/cli/pastes${query}`);
	return GET({ url, locals: { user, isAdmin: false } } as unknown as Parameters<typeof GET>[0]);
}

// Every seeded paste gets a later time than the one before, across calls.
let clock = Date.now() - 60 * 60 * 1000;

/** Create pastes one second apart so their order is known. Returns ids, oldest first. */
async function seed(ownerId: string | null, count: number, extra: object = {}) {
	vi.useFakeTimers();
	const ids: string[] = [];
	for (let i = 0; i < count; i++) {
		clock += 1000;
		vi.setSystemTime(clock);
		const r = await db.createPaste({
			content: 'c'.repeat(10 + i),
			expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
			ownerId,
			...extra
		});
		if (!r.success) throw new Error(r.error);
		ids.push(r.data.id);
	}
	vi.useRealTimers();
	return ids;
}

describe('GET /api/cli/pastes', () => {
	it('needs a member: 401 without one', async () => {
		const res = await list(null);
		expect(res.status).toBe(401);
	});

	it('lists only your own pastes, newest first, metadata only', async () => {
		const mine = await seed(carol.id, 3);
		await seed(dave.id, 2);
		await seed(null, 2);
		await seed(carol.id, 1, { burnAfterRead: true, hasPassword: true, salt: 's', language: 'go' });

		const res = await list(carol);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toContain('no-store');
		const body = await res.json();
		expect(body.nextCursor).toBeNull();
		expect(body.pastes).toHaveLength(4);
		expect(body.pastes.slice(1).map((p: { id: string }) => p.id)).toEqual([...mine].reverse());

		const flagged = body.pastes[0];
		expect(Object.keys(flagged).sort()).toEqual(
			[
				'burnAfterRead',
				'createdAt',
				'customUrl',
				'expiresAt',
				'hasPassword',
				'id',
				'language',
				'size'
			].sort()
		);
		expect(flagged).toMatchObject({
			customUrl: null,
			burnAfterRead: true,
			hasPassword: true,
			language: 'go'
		});
		expect(body.pastes[1].size).toBe(12);
		expect(JSON.stringify(body)).not.toContain('ccc');
	});

	it('pages with limit and cursor without gaps or repeats', async () => {
		const owner = { id: 'user-pager', username: 'pager' };
		const ids = await seed(owner.id, 7);
		const seen: string[] = [];
		let cursor: string | null = null;
		let pages = 0;
		do {
			const query: string = `?limit=3${cursor ? `&cursor=${cursor}` : ''}`;
			const body = await (await list(owner, query)).json();
			expect(body.pastes.length).toBeLessThanOrEqual(3);
			seen.push(...body.pastes.map((p: { id: string }) => p.id));
			cursor = body.nextCursor;
			pages++;
		} while (cursor && pages < 10);
		expect(pages).toBe(3);
		expect(seen).toEqual([...ids].reverse());
	});

	it('caps the page at 100', async () => {
		const owner = { id: 'user-many', username: 'many' };
		await seed(owner.id, 101);
		const body = await (await list(owner, '?limit=500')).json();
		expect(body.pastes).toHaveLength(100);
		expect(body.nextCursor).not.toBeNull();
	});

	it('leaves out expired pastes', async () => {
		const owner = { id: 'user-exp', username: 'exp' };
		await db.createPaste({
			content: 'x',
			expiresAt: new Date(Date.now() - 1000),
			ownerId: owner.id
		});
		const body = await (await list(owner)).json();
		expect(body.pastes).toEqual([]);
	});

	it('rejects a bad limit or cursor with 400', async () => {
		expect((await list(carol, '?limit=abc')).status).toBe(400);
		expect((await list(carol, '?cursor=%7Bjunk')).status).toBe(400);
	});
});
