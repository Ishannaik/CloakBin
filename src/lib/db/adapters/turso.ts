/**
 * Turso/LibSQL Adapter for CloakBin
 * Edge-friendly SQLite (great for Vercel/Cloudflare)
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

// TODO: Add libsql client: pnpm add @libsql/client
// TODO: Use TURSO_DATABASE_URL and TURSO_AUTH_TOKEN from environment

/*
CREATE TABLE pastes (
  id TEXT PRIMARY KEY,
  content TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  view_count INTEGER DEFAULT 0,
  has_password INTEGER DEFAULT 0,
  salt TEXT,
  burn_after_read INTEGER DEFAULT 0
);

CREATE INDEX idx_pastes_expires_at ON pastes(expires_at);
*/

export class TursoAdapter implements DatabaseAdapter {
	// TODO: Initialize libsql client
	// - url: process.env.TURSO_DATABASE_URL
	// - authToken: process.env.TURSO_AUTH_TOKEN

	async createPaste(_input: CreatePasteInput): Promise<Result<{ id: string }>> {
		// TODO: Implement
		// - Generate unique ID with nanoid
		// - INSERT INTO pastes (content, expires_at, has_password, salt, burn_after_read)
		// - Default values: has_password=0, salt=null, burn_after_read=0
		// - Note: SQLite uses INTEGER for booleans (0=false, 1=true)
		throw new Error('TODO: Implement createPaste');
	}

	async getPaste(_id: string): Promise<Result<Paste | null>> {
		// TODO: Implement
		// - SELECT WHERE id = ? AND expires_at > datetime('now')
		// - UPDATE view_count = view_count + 1
		// - If burn_after_read is 1, DELETE the paste after reading
		// - Convert INTEGER to boolean for has_password and burn_after_read
		throw new Error('TODO: Implement getPaste');
	}

	async deletePaste(_id: string): Promise<Result<void>> {
		// TODO: Implement
		throw new Error('TODO: Implement deletePaste');
	}

	async burnPaste(_id: string, _accessHash: string | null): Promise<Result<BurnResult>> {
		// TODO: Implement. Same rules as the MongoDB adapter (see BurnResult in ../types):
		// - a paste with authHash burns only when accessHash matches and failedAttempts < MAX_BURN_ATTEMPTS
		// - a wrong proof on a password paste increments failedAttempts; the last allowed one deletes it
		// - a paste without authHash burns with or without a proof (legacy)
		// - SELECT * FROM pastes WHERE id = ? AND burn_after_read = 1 AND expires_at > datetime('now')
		// - If found, DELETE FROM pastes WHERE id = ?
		// - Convert INTEGER booleans to JS booleans
		// - Return the paste data if found and burned, null otherwise
		throw new Error('TODO: Implement burnPaste');
	}

	async cleanupExpired(): Promise<Result<{ deleted: number }>> {
		// TODO: Implement
		throw new Error('TODO: Implement cleanupExpired');
	}

	async healthCheck(): Promise<Result<void>> {
		// TODO: Implement
		throw new Error('TODO: Implement healthCheck');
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
