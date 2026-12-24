/**
 * Cloudflare KV Adapter for CloakBin
 * Edge key-value store with TTL support
 */

import type {
	BurnResult,
	DatabaseAdapter,
	CreatePasteInput,
	Paste,
	Result,
	OwnedPasteCursor,
	OwnedPastePage
} from '../types';

// TODO: This adapter is for Cloudflare Workers deployment
// KV namespace is injected via platform.env in SvelteKit

export class CloudflareKVAdapter implements DatabaseAdapter {
	// TODO: Accept KVNamespace in constructor
	// constructor(private kv: KVNamespace) {}

	async createPaste(_input: CreatePasteInput): Promise<Result<{ id: string }>> {
		// TODO: Implement
		// - Generate unique ID with nanoid
		// - Create paste object with hasPassword, salt, burnAfterRead fields
		// - Default values: hasPassword=false, salt=null, burnAfterRead=false
		// - kv.put(id, JSON.stringify(paste), { expirationTtl: seconds })
		throw new Error('TODO: Implement createPaste');
	}

	async getPaste(_id: string): Promise<Result<Paste | null>> {
		// TODO: Implement
		// - kv.get(id, 'json')
		// - Parse paste including hasPassword, salt, burnAfterRead fields
		// - If burnAfterRead is true, kv.delete(id) after reading (no view tracking for privacy)
		throw new Error('TODO: Implement getPaste');
	}

	async deletePaste(_id: string): Promise<Result<void>> {
		// TODO: Implement
		// - kv.delete(id)
		throw new Error('TODO: Implement deletePaste');
	}

	async burnPaste(_id: string, _accessHash: string | null): Promise<Result<BurnResult>> {
		// TODO: Implement. Same rules as the MongoDB adapter (see BurnResult in ../types):
		// - a paste with authHash burns only when accessHash matches and failedAttempts < MAX_BURN_ATTEMPTS
		// - a wrong proof on a password paste increments failedAttempts; the last allowed one deletes it
		// - a paste without authHash burns with or without a proof (legacy)
		// - kv.get(id, 'json'), check burnAfterRead === true, kv.delete(id)
		// - Note: KV doesn't support atomic read+delete, so there's a small race window
		// - Return the paste data if found and burned, null otherwise
		throw new Error('TODO: Implement burnPaste');
	}

	async cleanupExpired(): Promise<Result<{ deleted: number }>> {
		// KV TTL handles this automatically
		return { success: true, data: { deleted: 0 } };
	}

	async healthCheck(): Promise<Result<void>> {
		// KV is always available in Workers runtime
		return { success: true, data: undefined };
	}

	async listPastesByOwner(
		_ownerId: string,
		_options: { limit: number; after: OwnedPasteCursor | null }
	): Promise<Result<OwnedPastePage>> {
		// TODO: Implement. Same rules as the MongoDB adapter:
		// - only pastes whose owner_id = ownerId and expires_at > now, never the content
		// - ORDER BY created_at DESC, id DESC; start after the cursor (created_at, id)
		// - fetch limit + 1 rows: an extra row means `next` is the cursor of the last returned row
		throw new Error('TODO: Implement listPastesByOwner');
	}
}
