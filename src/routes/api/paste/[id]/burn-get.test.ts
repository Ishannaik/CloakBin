import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { POST as createPaste } from '../+server';
import { GET } from './+server';
import { POST as burn } from './burn/+server';

beforeEach(() => {
	vi.stubEnv('CREATE_REQUIRES_LOGIN', 'false');
});

afterEach(() => {
	vi.unstubAllEnvs();
});

function createEvent(body: unknown) {
	const request = new Request('http://localhost/api/paste', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body)
	});
	return { request, locals: { user: null, isAdmin: false } } as unknown as Parameters<
		typeof createPaste
	>[0];
}

function getEvent(id: string) {
	return { params: { id } } as unknown as Parameters<typeof GET>[0];
}

// No body: the request an older client sends, which is fine for a paste without an authHash
function burnEvent(id: string) {
	const request = new Request(`http://localhost/api/paste/${id}/burn`, { method: 'POST' });
	return { params: { id }, request } as unknown as Parameters<typeof burn>[0];
}

async function create(body: Record<string, unknown>): Promise<string> {
	const res = await createPaste(createEvent({ content: 'ciphertext', expiry: '1h', ...body }));
	expect(res.status).toBe(201);
	const { id } = await res.json();
	return id;
}

describe('GET /api/paste/:id for burn-after-read pastes', () => {
	it('returns metadata without the content', async () => {
		const id = await create({ burnAfterRead: true, language: 'python' });

		const res = await GET(getEvent(id));

		expect(res.status).toBe(200);
		expect(res.headers.get('Cache-Control')).toContain('no-store');
		const data = await res.json();
		expect(data.content).toBeNull();
		expect(data.burnAfterRead).toBe(true);
		expect(data.hasPassword).toBe(false);
		expect(data.language).toBe('python');
		expect(typeof data.createdAt).toBe('string');
		expect(typeof data.expiresAt).toBe('string');
	});

	it('keeps the salt for a password-protected burn paste but not the content', async () => {
		const id = await create({ burnAfterRead: true, salt: 'c2FsdA==' });

		const data = await (await GET(getEvent(id))).json();

		expect(data.content).toBeNull();
		expect(data.hasPassword).toBe(true);
		expect(data.salt).toBe('c2FsdA==');
	});

	it('leaves the content readable only once, through /burn', async () => {
		const id = await create({ burnAfterRead: true });

		await GET(getEvent(id));
		await GET(getEvent(id));

		const burnRes = await burn(burnEvent(id));
		expect(burnRes.status).toBe(200);
		expect((await burnRes.json()).content).toBe('ciphertext');

		expect((await burn(burnEvent(id))).status).toBe(404);
		expect((await GET(getEvent(id))).status).toBe(404);
	});
});

describe('GET /api/paste/:id for regular pastes', () => {
	it('still returns the content and can be read repeatedly', async () => {
		const id = await create({});

		for (let i = 0; i < 2; i++) {
			const data = await (await GET(getEvent(id))).json();
			expect(data.content).toBe('ciphertext');
			expect(data.burnAfterRead).toBe(false);
		}
	});
});
