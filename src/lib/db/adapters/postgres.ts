/**
 * PostgreSQL Adapter for CloakBin
 * Relational database with strong consistency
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

// TODO: Add drizzle-orm and postgres driver: pnpm add drizzle-orm postgres
// TODO: Use DATABASE_URL from environment variables
// TODO: Create migration for pastes table

/*
CREATE TABLE pastes (
  id VARCHAR(8) PRIMARY KEY,
  content TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT NOW(),
  expires_at TIMESTAMP NOT NULL,
  view_count INTEGER DEFAULT 0,
  has_password BOOLEAN DEFAULT FALSE,
  salt TEXT,
  burn_after_read BOOLEAN DEFAULT FALSE
);

CREATE INDEX idx_pastes_expires_at ON pastes(expires_at);
*/

export class PostgresAdapter implements DatabaseAdapter {
	// TODO: Initialize drizzle client in constructor
	// - Use env var: process.env.DATABASE_URL

	async createPaste(_input: CreatePasteInput): Promise<Result<{ id: string }>> {
		// TODO: Implement
		// - Generate unique ID with nanoid
		// - INSERT INTO pastes (content, expires_at, has_password, salt, burn_after_read)
		// - Default values: has_password=false, salt=null, burn_after_read=false
		throw new Error('TODO: Implement createPaste');
	}

	async getPaste(_id: string): Promise<Result<Paste | null>> {
		// TODO: Implement
		// - SELECT WHERE id = ? AND expires_at > NOW()
		// - UPDATE view_count = view_count + 1
		// - If burn_after_read is true, DELETE the paste after reading
		// - Return all fields including has_password, salt, burn_after_read
		throw new Error('TODO: Implement getPaste');
	}

	async deletePaste(_id: string): Promise<Result<void>> {
		// TODO: Implement
		// - DELETE WHERE id = ?
		throw new Error('TODO: Implement deletePaste');
	}

	async burnPaste(_id: string, _accessHash: string | null): Promise<Result<BurnResult>> {
		// TODO: Implement. Same rules as the MongoDB adapter (see BurnResult in ../types):
		// - a paste with authHash burns only when accessHash matches and failedAttempts < MAX_BURN_ATTEMPTS
		// - a wrong proof on a password paste increments failedAttempts; the last allowed one deletes it
		// - a paste without authHash burns with or without a proof (legacy)
		// - DELETE FROM pastes WHERE id = ? AND burn_after_read = TRUE AND expires_at > NOW()
		//   RETURNING *
		// - Return the deleted row as Paste, or null if not found
		throw new Error('TODO: Implement burnPaste');
	}

	async cleanupExpired(): Promise<Result<{ deleted: number }>> {
		// TODO: Implement
		// - DELETE WHERE expires_at < NOW()
		// - Return affected rows count
		throw new Error('TODO: Implement cleanupExpired');
	}

	async healthCheck(): Promise<Result<void>> {
		// TODO: Implement
		// - SELECT 1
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
