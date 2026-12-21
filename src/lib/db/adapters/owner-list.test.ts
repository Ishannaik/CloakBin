// listPastesByOwner, run against the memory adapter and, when TEST_MONGODB_URI is set, a
// real MongoDB. Pages run newest first, ties broken by id, with no gaps or repeats.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter, OwnedPasteCursor, OwnedPasteItem } from '../types';
import { MemoryAdapter } from './memory';

// Every owner id starts with this, so cleanup removes only what this file created.
const RUN = `owner-list-${Date.now()}-`;

function rules(
	name: string,
	setup: () => Promise<DatabaseAdapter>,
	teardown?: () => Promise<void>
) {
	describe(name, () => {
		let db: DatabaseAdapter;
		beforeAll(async () => {
			db = await setup();
		});
		if (teardown) afterAll(teardown);
		afterEach(() => {
			vi.useRealTimers();
		});

		/** Create pastes; all made under one `at` share the same createdAt. */
		async function make(ownerId: string | null, count: number, at: number, expiresIn = 3600_000) {
			vi.useFakeTimers({ toFake: ['Date'] });
			vi.setSystemTime(at);
			const ids: string[] = [];
			for (let i = 0; i < count; i++) {
				const r = await db.createPaste({
					content: 'x'.repeat(5 + i),
					expiresAt: new Date(Date.now() + expiresIn),
					ownerId
				});
				if (!r.success) throw new Error(r.error);
				ids.push(r.data.id);
			}
			vi.useRealTimers();
			return ids;
		}

		async function all(ownerId: string, limit: number) {
			const out: OwnedPasteItem[] = [];
			let after: OwnedPasteCursor | null = null;
			for (let page = 0; page < 50; page++) {
				const r = await db.listPastesByOwner(ownerId, { limit, after });
				if (!r.success) throw new Error(r.error);
				expect(r.data.pastes.length).toBeLessThanOrEqual(limit);
				out.push(...r.data.pastes);
				if (!r.data.next) return out;
				after = r.data.next;
			}
			throw new Error('too many pages');
		}

		it('lists only the owner, newest first, ties by id, across pages', async () => {
			const owner = `${RUN}order-${name}`;
			const base = Date.now() - 60_000;
			const older = await make(owner, 2, base);
			const tied = await make(owner, 4, base + 1000); // same createdAt
			await make(`${owner}-other`, 3, base + 2000);
			await make(null, 2, base + 2000);

			const one = await all(owner, 100);
			const expected = [...[...tied].sort().reverse(), ...[...older].sort().reverse()];
			expect(one.map((p) => p.id)).toEqual(expected);

			for (const limit of [1, 2, 3, 5]) {
				expect((await all(owner, limit)).map((p) => p.id)).toEqual(expected);
			}
		});

		it('returns metadata with the ciphertext size, never content', async () => {
			const owner = `${RUN}meta-${name}`;
			await make(owner, 1, Date.now() - 1000);
			const r = await db.listPastesByOwner(owner, { limit: 10, after: null });
			if (!r.success) throw new Error(r.error);
			expect(r.data.next).toBeNull();
			expect(r.data.pastes).toHaveLength(1);
			const [item] = r.data.pastes;
			expect(item.sizeBytes).toBe(5);
			expect(item).not.toHaveProperty('content');
			expect(item).toMatchObject({ burnAfterRead: false, hasPassword: false });
			expect(item.createdAt).toBeInstanceOf(Date);
		});

		it('leaves out expired pastes', async () => {
			const owner = `${RUN}exp-${name}`;
			await make(owner, 2, Date.now() - 10_000, 5_000); // expired 5 s ago
			const r = await db.listPastesByOwner(owner, { limit: 10, after: null });
			if (!r.success) throw new Error(r.error);
			expect(r.data.pastes).toEqual([]);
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
			// Ownerless pastes made here are left for the TTL index, like any anonymous paste.
			await mongoose.models.CloakPaste.deleteMany({
				ownerId: { $regex: `^${RUN}` }
			});
			await mongoose.disconnect();
		}
	);
}
