import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { MAX_BURN_ATTEMPTS } from '../types';
import { TursoAdapter } from './turso';

const proof = () => randomBytes(32);
const hashOf = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('TursoAdapter', () => {
	let db: TursoAdapter;

	beforeAll(async () => {
		db = new TursoAdapter({ url: 'file::memory:' });
		await db.ensureSchema();
	});

	afterAll(async () => {
		await db.close();
	});

	it('passes healthCheck', async () => {
		const res = await db.healthCheck();
		expect(res).toEqual({ success: true, data: undefined });
	});

	it('creates, fetches, and deletes a paste', async () => {
		const created = await db.createPaste({
			content: 'encrypted-payload',
			expiresAt: new Date(Date.now() + 60_000),
			hasPassword: true,
			salt: 'c2FsdA==',
			language: 'typescript'
		});
		expect(created.success).toBe(true);
		if (!created.success) return;

		const fetched = await db.getPaste(created.data.id);
		expect(fetched.success).toBe(true);
		if (!fetched.success || !fetched.data) throw new Error('expected paste');
		expect(fetched.data.content).toBe('encrypted-payload');
		expect(fetched.data.hasPassword).toBe(true);
		expect(fetched.data.salt).toBe('c2FsdA==');
		expect(fetched.data.burnAfterRead).toBe(false);
		expect(fetched.data.language).toBe('typescript');

		const deleted = await db.deletePaste(created.data.id);
		expect(deleted).toEqual({ success: true, data: undefined });

		const afterDelete = await db.getPaste(created.data.id);
		expect(afterDelete).toEqual({ success: true, data: null });
	});

	it('returns null for expired pastes and cleans them up', async () => {
		const expired = await db.createPaste({
			content: 'old',
			expiresAt: new Date(Date.now() - 1_000)
		});
		expect(expired.success).toBe(true);
		if (!expired.success) return;

		const cleanup = await db.cleanupExpired();
		expect(cleanup.success).toBe(true);
		if (cleanup.success) expect(cleanup.data.deleted).toBeGreaterThanOrEqual(1);

		const fetched = await db.getPaste(expired.data.id);
		expect(fetched).toEqual({ success: true, data: null });
	});

	it('burns atomically with authHash verification and attempt limits', async () => {
		const p = proof();
		const created = await db.createPaste({
			content: 'secret',
			expiresAt: new Date(Date.now() + 60_000),
			hasPassword: true,
			salt: 'c2FsdA==',
			burnAfterRead: true,
			authHash: hashOf(p)
		});
		expect(created.success).toBe(true);
		if (!created.success) return;
		const id = created.data.id;

		// getPaste does not expose authHash and does not delete burn-after-read pastes
		const preview = await db.getPaste(id);
		expect(preview.success).toBe(true);
		if (preview.success && preview.data) {
			expect(preview.data.requiresAccessProof).toBe(true);
			expect('authHash' in preview.data).toBe(false);
		}

		// missing proof does not count against attempts
		expect(await db.burnPaste(id, null)).toEqual({
			success: true,
			data: { status: 'proofRequired' }
		});

		// wrong proof decrements attemptsLeft
		expect(await db.burnPaste(id, hashOf(proof()))).toEqual({
			success: true,
			data: { status: 'wrongProof', attemptsLeft: MAX_BURN_ATTEMPTS - 1 }
		});

		// right proof burns once, then returns notFound
		const burned = await db.burnPaste(id, hashOf(p));
		expect(burned.success).toBe(true);
		if (burned.success) expect(burned.data.status).toBe('burned');

		const second = await db.burnPaste(id, hashOf(p));
		expect(second).toEqual({ success: true, data: { status: 'notFound' } });
	});

	it('deletes password burn paste after MAX_BURN_ATTEMPTS wrong proofs', async () => {
		const p = proof();
		const created = await db.createPaste({
			content: 'secret',
			expiresAt: new Date(Date.now() + 60_000),
			hasPassword: true,
			burnAfterRead: true,
			authHash: hashOf(p)
		});
		if (!created.success) throw new Error(created.error);

		for (let left = MAX_BURN_ATTEMPTS - 1; left > 0; left--) {
			expect(await db.burnPaste(created.data.id, hashOf(proof()))).toEqual({
				success: true,
				data: { status: 'wrongProof', attemptsLeft: left }
			});
		}
		expect(await db.burnPaste(created.data.id, hashOf(proof()))).toEqual({
			success: true,
			data: { status: 'deletedAfterTooManyAttempts' }
		});
		expect(await db.burnPaste(created.data.id, hashOf(p))).toEqual({
			success: true,
			data: { status: 'notFound' }
		});
	});
});
