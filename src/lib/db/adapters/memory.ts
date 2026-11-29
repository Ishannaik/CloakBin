/**
 * In-Memory Adapter for CloakBin
 * For testing and development - no persistence
 */

import { nanoid } from 'nanoid';
import { MAX_BURN_ATTEMPTS } from '../types';
import type { BurnResult, DatabaseAdapter, CreatePasteInput, Paste, Result } from '../types';

export class MemoryAdapter implements DatabaseAdapter {
	private pastes: Map<string, Paste> = new Map();
	// Kept apart from Paste so getPaste can never hand them out.
	private guards: Map<string, { authHash: string | null; failedAttempts: number }> = new Map();

	async createPaste(input: CreatePasteInput): Promise<Result<{ id: string }>> {
		const id = nanoid(8);
		const paste: Paste = {
			id,
			content: input.content,
			createdAt: new Date(),
			expiresAt: input.expiresAt,
			// No viewCount - privacy first
			hasPassword: input.hasPassword ?? false,
			salt: input.salt ?? null,
			burnAfterRead: input.burnAfterRead ?? false,
			language: input.language ?? 'plaintext'
		};
		this.pastes.set(id, paste);
		this.guards.set(id, { authHash: input.authHash ?? null, failedAttempts: 0 });
		return { success: true, data: { id } };
	}

	async getPaste(id: string): Promise<Result<Paste | null>> {
		const paste = this.pastes.get(id);

		if (!paste) {
			return { success: true, data: null };
		}

		// Check if expired
		const now = new Date();
		if (paste.expiresAt < now) {
			this.pastes.delete(id);
			this.guards.delete(id);
			return { success: true, data: null };
		}

		// NOTE: Do NOT delete burn-after-read pastes here!
		// The client shows a warning first, then calls DELETE explicitly after user confirms.
		return {
			success: true,
			data: { ...paste, requiresAccessProof: !!this.guards.get(id)?.authHash }
		};
	}

	async deletePaste(id: string): Promise<Result<void>> {
		this.pastes.delete(id);
		this.guards.delete(id);
		return { success: true, data: undefined };
	}

	async burnPaste(id: string, accessHash: string | null): Promise<Result<BurnResult>> {
		const paste = this.pastes.get(id);
		if (!paste || !paste.burnAfterRead) return { success: true, data: { status: 'notFound' } };
		if (paste.expiresAt < new Date()) {
			this.pastes.delete(id);
			this.guards.delete(id);
			return { success: true, data: { status: 'notFound' } };
		}

		const guard = this.guards.get(id) ?? { authHash: null, failedAttempts: 0 };
		const burn = (): Result<BurnResult> => {
			this.pastes.delete(id);
			this.guards.delete(id);
			return { success: true, data: { status: 'burned', paste } };
		};

		// Legacy paste: no proof was set at create, so none is checked.
		if (guard.authHash === null) return burn();
		if (accessHash === null) return { success: true, data: { status: 'proofRequired' } };
		if (accessHash === guard.authHash && guard.failedAttempts < MAX_BURN_ATTEMPTS) return burn();

		// A link key is 256 random bits, so a wrong proof cannot be a guess worth limiting.
		if (!paste.hasPassword)
			return { success: true, data: { status: 'wrongProof', attemptsLeft: null } };

		guard.failedAttempts++;
		if (guard.failedAttempts >= MAX_BURN_ATTEMPTS) {
			this.pastes.delete(id);
			this.guards.delete(id);
			return { success: true, data: { status: 'deletedAfterTooManyAttempts' } };
		}
		return {
			success: true,
			data: { status: 'wrongProof', attemptsLeft: MAX_BURN_ATTEMPTS - guard.failedAttempts }
		};
	}

	async cleanupExpired(): Promise<Result<{ deleted: number }>> {
		const now = new Date();
		let deleted = 0;

		for (const [id, paste] of this.pastes.entries()) {
			if (paste.expiresAt < now) {
				this.pastes.delete(id);
				this.guards.delete(id);
				deleted++;
			}
		}

		return { success: true, data: { deleted } };
	}

	async healthCheck(): Promise<Result<void>> {
		// In-memory is always healthy
		return { success: true, data: undefined };
	}
}
