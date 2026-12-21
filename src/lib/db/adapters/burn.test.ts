// Burn rules from #263, run against the memory adapter and, when TEST_MONGODB_URI is set, a
// real MongoDB. A burn paste with an authHash burns only for the matching proof hash.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { MAX_BURN_ATTEMPTS, type DatabaseAdapter } from '../types';
import { MemoryAdapter } from './memory';

const proof = () => randomBytes(32);
const hashOf = (b: Buffer) => createHash('sha256').update(b).digest('hex');
// Every paste this file creates, so the Mongo teardown removes only these.
const created: string[] = [];

function rules(
	name: string,
	setup: () => Promise<DatabaseAdapter>,
	teardown?: () => Promise<void>,
	/** Leave a paste at the attempt limit, as a delete that failed after the count was saved would. */
	exhaust?: (id: string) => Promise<void>
) {
	describe(name, () => {
		let db: DatabaseAdapter;
		beforeAll(async () => {
			db = await setup();
		});
		if (teardown) afterAll(teardown);

		async function burnPaste(opts: { hasPassword: boolean; authHash: string | null }) {
			const r = await db.createPaste({
				content: 'ciphertext',
				expiresAt: new Date(Date.now() + 3600_000),
				hasPassword: opts.hasPassword,
				salt: opts.hasPassword ? 'c2FsdA==' : undefined,
				burnAfterRead: true,
				language: 'plaintext',
				authHash: opts.authHash
			});
			if (!r.success) throw new Error(r.error);
			created.push(r.data.id);
			return r.data.id;
		}

		async function burn(id: string, hash: string | null) {
			const r = await db.burnPaste(id, hash);
			if (!r.success) throw new Error(r.error);
			return r.data;
		}

		it('the right proof burns the paste once', async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: false, authHash: hashOf(p) });
			expect((await burn(id, hashOf(p))).status).toBe('burned');
			expect((await burn(id, hashOf(p))).status).toBe('notFound');
		});

		it('an ID-only burn is refused and the paste is kept', async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: false, authHash: hashOf(p) });
			expect((await burn(id, null)).status).toBe('proofRequired');
			expect((await burn(id, hashOf(p))).status).toBe('burned');
		});

		it('a wrong key on a link paste is refused without a limit', async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: false, authHash: hashOf(p) });
			for (let i = 0; i < MAX_BURN_ATTEMPTS + 2; i++) {
				expect(await burn(id, hashOf(proof()))).toEqual({
					status: 'wrongProof',
					attemptsLeft: null
				});
			}
			expect((await burn(id, hashOf(p))).status).toBe('burned');
		});

		it('a wrong password, then the right one, opens the paste', async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: true, authHash: hashOf(p) });
			expect(await burn(id, hashOf(proof()))).toEqual({
				status: 'wrongProof',
				attemptsLeft: MAX_BURN_ATTEMPTS - 1
			});
			expect((await burn(id, hashOf(p))).status).toBe('burned');
		});

		it(`${MAX_BURN_ATTEMPTS} wrong passwords delete the paste unread`, async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: true, authHash: hashOf(p) });
			for (let left = MAX_BURN_ATTEMPTS - 1; left > 0; left--) {
				expect(await burn(id, hashOf(proof()))).toEqual({
					status: 'wrongProof',
					attemptsLeft: left
				});
			}
			expect((await burn(id, hashOf(proof()))).status).toBe('deletedAfterTooManyAttempts');
			expect((await burn(id, hashOf(p))).status).toBe('notFound');
		});

		if (exhaust) {
			it('a paste left at the limit by a failed delete is removed on the next try', async () => {
				const p = proof();
				const id = await burnPaste({ hasPassword: true, authHash: hashOf(p) });
				await exhaust(id);
				expect((await burn(id, hashOf(p))).status).toBe('deletedAfterTooManyAttempts');
				expect((await burn(id, hashOf(p))).status).toBe('notFound');
			});
		}

		it('a missing proof does not count as a wrong password', async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: true, authHash: hashOf(p) });
			for (let i = 0; i < MAX_BURN_ATTEMPTS + 1; i++) {
				expect((await burn(id, null)).status).toBe('proofRequired');
			}
			expect((await burn(id, hashOf(p))).status).toBe('burned');
		});

		it('an old paste without an authHash burns with or without a proof', async () => {
			const a = await burnPaste({ hasPassword: false, authHash: null });
			expect((await burn(a, null)).status).toBe('burned');
			const b = await burnPaste({ hasPassword: true, authHash: null });
			expect((await burn(b, hashOf(proof()))).status).toBe('burned');
		});

		it('the paste read never exposes the authHash', async () => {
			const id = await burnPaste({ hasPassword: false, authHash: hashOf(proof()) });
			const r = await db.getPaste(id);
			expect(r.success && JSON.stringify(r.data)).not.toMatch(/authHash|failedAttempts/);
		});

		it('parallel wrong passwords never give more than the limit', async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: true, authHash: hashOf(p) });
			const results = await Promise.all(
				Array.from({ length: MAX_BURN_ATTEMPTS * 3 }, () => burn(id, hashOf(proof())))
			);
			const wrong = results.filter((r) => r.status === 'wrongProof').length;
			const deleted = results.filter((r) => r.status === 'deletedAfterTooManyAttempts').length;
			expect(wrong).toBe(MAX_BURN_ATTEMPTS - 1);
			expect(deleted).toBeLessThanOrEqual(1);
			expect((await burn(id, hashOf(p))).status).toBe('notFound');
		});

		it('parallel right proofs burn exactly once', async () => {
			const p = proof();
			const id = await burnPaste({ hasPassword: true, authHash: hashOf(p) });
			const results = await Promise.all(Array.from({ length: 8 }, () => burn(id, hashOf(p))));
			expect(results.filter((r) => r.status === 'burned')).toHaveLength(1);
		});
	});
}

rules('memory adapter', async () => new MemoryAdapter());

const MONGO = process.env.TEST_MONGODB_URI;
if (MONGO) {
	rules(
		'mongodb adapter',
		async () => {
			process.env.MONGODB_URI = MONGO;
			const { MongoDBAdapter, connectDB } = await import('./mongodb');
			await connectDB();
			return new MongoDBAdapter();
		},
		async () => {
			const mongoose = (await import('mongoose')).default;
			// WHY not dropDatabase: other test files may share this database while they run.
			await mongoose.models.CloakPaste.deleteMany({ _id: { $in: created as never[] } });
			await mongoose.disconnect();
		},
		async (id) => {
			const mongoose = (await import('mongoose')).default;
			await mongoose.models.CloakPaste.updateOne(
				{ _id: id as never },
				{ $set: { failedAttempts: MAX_BURN_ATTEMPTS } }
			);
		}
	);
}
