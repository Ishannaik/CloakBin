// HTTP contract of create + burn for #263, on the memory adapter.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { MemoryAdapter } from '$lib/db/adapters/memory';

vi.mock('$lib/db', () => ({ db: new MemoryAdapter() }));
vi.mock('$env/dynamic/private', () => ({ env: {} }));

type Handler = (event: never) => Promise<Response>;
let CREATE: Handler;
let BURN: Handler;
let GET: Handler;

beforeAll(async () => {
	({ POST: CREATE } = (await import('./+server')) as unknown as { POST: Handler });
	({ POST: BURN } = (await import('./[id]/burn/+server')) as unknown as { POST: Handler });
	({ GET } = (await import('./[id]/+server')) as unknown as { GET: Handler });
});

const access = () => randomBytes(32);
const hashOf = (b: Buffer) => createHash('sha256').update(b).digest('hex');

async function create(body: Record<string, unknown>) {
	return CREATE({
		request: new Request('http://x/api/paste', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ content: 'ct', expiry: '1h', ...body })
		}),
		locals: {}
	} as never);
}

async function burn(id: string, body?: string) {
	return BURN({
		params: { id },
		request: new Request(`http://x/api/paste/${id}/burn`, { method: 'POST', body })
	} as never);
}

describe('create', () => {
	it('rejects a malformed authHash', async () => {
		expect((await create({ burnAfterRead: true, authHash: 'nope' })).status).toBe(400);
		expect((await create({ burnAfterRead: true, authHash: 'A'.repeat(64) })).status).toBe(400);
	});

	it('rejects an authHash on a paste that is not burn-after-read', async () => {
		expect((await create({ authHash: hashOf(access()) })).status).toBe(400);
	});
});

describe('GET metadata', () => {
	it('says whether a burn paste checks the proof, and never sends the hash', async () => {
		const hash = hashOf(access());
		const withProof = (await (await create({ burnAfterRead: true, authHash: hash })).json()).id;
		const legacy = (await (await create({ burnAfterRead: true })).json()).id;
		const plain = (await (await create({})).json()).id;
		const meta = async (id: string) => (await GET({ params: { id } } as never)).json();

		const a = await meta(withProof);
		expect(a.requiresAccessProof).toBe(true);
		expect(JSON.stringify(a)).not.toContain(hash);
		expect((await meta(legacy)).requiresAccessProof).toBe(false);
		expect((await meta(plain)).requiresAccessProof).toBeUndefined();
	});
});

describe('burn', () => {
	it('burns with the right proof, refuses a wrong one and keeps the paste', async () => {
		const a = access();
		const res = await create({ burnAfterRead: true, authHash: hashOf(a) });
		expect(res.status).toBe(201);
		const { id } = await res.json();

		const wrong = await burn(id, JSON.stringify({ access: access().toString('base64url') }));
		expect(wrong.status).toBe(401);
		expect(await wrong.json()).toMatchObject({ attemptsLeft: null });

		expect((await burn(id)).status).toBe(400);

		const ok = await burn(id, JSON.stringify({ access: a.toString('base64url') }));
		expect(ok.status).toBe(200);
		expect(await ok.json()).toMatchObject({ content: 'ct', burnAfterRead: true });
		expect((await burn(id, JSON.stringify({ access: a.toString('base64url') }))).status).toBe(404);
	});

	it('returns attemptsLeft for password pastes, then 410 at the limit', async () => {
		const a = access();
		const { id } = await (
			await create({ burnAfterRead: true, salt: 'c2FsdA==', authHash: hashOf(a) })
		).json();
		const results = [];
		for (let i = 0; i < 5; i++) {
			const r = await burn(id, JSON.stringify({ access: access().toString('base64url') }));
			const body = await r.json();
			results.push([r.status, body.attemptsLeft ?? body.reason]);
		}
		expect(results).toEqual([
			[401, 4],
			[401, 3],
			[401, 2],
			[401, 1],
			[410, 'tooManyAttempts']
		]);
		// Deleted: even the right password finds nothing now
		expect((await burn(id, JSON.stringify({ access: a.toString('base64url') }))).status).toBe(404);
	});

	it('an old paste without authHash still burns with an empty body', async () => {
		const { id } = await (await create({ burnAfterRead: true })).json();
		expect((await burn(id)).status).toBe(200);
	});

	it('rejects a malformed access value', async () => {
		const { id } = await (await create({ burnAfterRead: true })).json();
		for (const body of [
			'{',
			'[]',
			JSON.stringify({ access: 'short' }),
			JSON.stringify({ access: 5 })
		]) {
			expect((await burn(id, body)).status).toBe(400);
		}
		expect((await burn(id)).status).toBe(200);
	});
});
