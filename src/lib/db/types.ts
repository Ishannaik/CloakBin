/**
 * CloakBin Database Types & Adapter Interface
 * Adapter pattern allows swapping database implementations
 */

export interface Paste {
	id: string;
	content: string; // encrypted ciphertext
	createdAt: Date;
	expiresAt: Date;
	// Privacy: No viewCount tracking - zero-knowledge principle
	hasPassword: boolean; // true if password-protected
	salt: string | null; // PBKDF2 salt (null if no password)
	burnAfterRead: boolean; // true if delete after first view
	language: string; // detected language (e.g., "javascript", "python", "plaintext")
	// Burn pastes: true when /burn checks an access proof. Never the hash itself.
	requiresAccessProof?: boolean;
	// Member who created the paste, or null for anonymous and admin pastes. Server-side only:
	// the public GET never returns it.
	ownerId?: string | null;
}

export interface CreatePasteInput {
	content: string;
	expiresAt: Date;
	hasPassword?: boolean;
	salt?: string | null;
	burnAfterRead?: boolean;
	language?: string;
	/**
	 * SHA-256 (hex) of the burn access proof, derived from the paste key by the client.
	 * Stored only; never returned. Null for pastes made by clients that predate it.
	 */
	authHash?: string | null;
	/** Signed-in member creating the paste; lets them list and delete it later. */
	ownerId?: string | null;
}

/** One of a member's own pastes, as `GET /api/cli/pastes` lists it. Metadata only. */
export interface OwnedPasteItem {
	id: string;
	createdAt: Date;
	expiresAt: Date;
	sizeBytes: number; // length of the stored ciphertext
	language: string;
	burnAfterRead: boolean;
	hasPassword: boolean;
}

/** Position after the last item of a page: pages run newest first, ties broken by id. */
export interface OwnedPasteCursor {
	createdAt: Date;
	id: string;
}

export interface OwnedPastePage {
	pastes: OwnedPasteItem[];
	/** Null on the last page. */
	next: OwnedPasteCursor | null;
}

/** Wrong burn proofs a password paste survives; the next wrong one deletes it. */
export const MAX_BURN_ATTEMPTS = 5;

/**
 * Outcome of a burn attempt.
 * - burned: the paste was deleted and is returned
 * - notFound: no live burn-after-read paste with this id
 * - proofRequired: the paste needs a proof and none was sent (nothing counted)
 * - wrongProof: the proof did not match; attemptsLeft is null for link pastes, which never run out
 * - deletedAfterTooManyAttempts: that wrong proof was the last allowed, so the paste is gone
 */
export type BurnResult =
	| { status: 'burned'; paste: Paste }
	| { status: 'notFound' }
	| { status: 'proofRequired' }
	| { status: 'wrongProof'; attemptsLeft: number | null }
	| { status: 'deletedAfterTooManyAttempts' };

export type Result<T> = { success: true; data: T } | { success: false; error: string };

export interface DatabaseAdapter {
	createPaste(input: CreatePasteInput): Promise<Result<{ id: string }>>;
	getPaste(id: string): Promise<Result<Paste | null>>;
	deletePaste(id: string): Promise<Result<void>>;
	/**
	 * Atomically delete a burn-after-read paste and return its content.
	 * Returns the paste data if found and burnAfterRead is true, null otherwise.
	 * This must be atomic: the paste is deleted in the same operation that reads it,
	 * ensuring it can only be viewed once.
	 */
	/**
	 * Atomically delete and return a burn-after-read paste.
	 * accessHash: SHA-256 (hex) of the proof the reader sent, or null if none was sent.
	 */
	burnPaste(id: string, accessHash: string | null): Promise<Result<BurnResult>>;
	cleanupExpired(): Promise<Result<{ deleted: number }>>;
	healthCheck(): Promise<Result<void>>;
	/**
	 * A member's unexpired pastes, newest first (createdAt desc, then id desc), starting after
	 * `after`. `limit` is already clamped by the caller. Never returns content.
	 */
	listPastesByOwner(
		ownerId: string,
		options: { limit: number; after: OwnedPasteCursor | null }
	): Promise<Result<OwnedPastePage>>;
}

// ============================================
// Admin Types (for admin dashboard)
// ============================================

export interface AdminPasteStats {
	total: number;
	today: number;
	withPassword: number;
	burnAfterRead: number;
	totalSizeBytes: number;
	avgSizeBytes: number;
}

export interface PasteListItem {
	id: string;
	createdAt: Date;
	expiresAt: Date;
	hasPassword: boolean;
	burnAfterRead: boolean;
	sizeBytes: number;
}

export interface PasteListOptions {
	page?: number;
	limit?: number;
	hasPassword?: boolean;
	burnAfterRead?: boolean;
	search?: string;
	sizeMin?: number; // in bytes
	sizeMax?: number; // in bytes
	createdAfter?: Date;
	createdBefore?: Date;
	status?: 'expired' | 'expiring' | 'active';
	sortBy?: 'createdAt' | 'expiresAt' | 'encryptedSize' | string;
	sortOrder?: 'asc' | 'desc';
}

export interface DailyCount {
	date: string;
	count: number;
}

/**
 * Extended adapter for admin operations
 * Adds stats, listing, and bulk operations
 */
export interface AdminAdapter extends DatabaseAdapter {
	// Stats for dashboard
	getPasteStats(): Promise<Result<AdminPasteStats>>;
	getDailyPasteCounts(days: number): Promise<Result<DailyCount[]>>;

	// Paste list (metadata only - zero knowledge)
	listPastes(
		options: PasteListOptions
	): Promise<Result<{ pastes: PasteListItem[]; total: number }>>;

	// Bulk operations
	deletePastes(ids: string[]): Promise<Result<{ deleted: number }>>;
}
