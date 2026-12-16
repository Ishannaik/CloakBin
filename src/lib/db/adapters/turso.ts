/**
 * Turso/LibSQL Adapter for CloakBin
 * Edge-friendly SQLite (works with Turso remote URLs or local libSQL/SQLite files)
 */

import { timingSafeEqual } from 'node:crypto';
import { createClient, type Client, type Row } from '@libsql/client';
import { nanoid } from 'nanoid';
import { MAX_BURN_ATTEMPTS } from '../types';
import type { BurnResult, CreatePasteInput, DatabaseAdapter, Paste, Result } from '../types';

export interface TursoAdapterConfig {
	url: string;
	authToken?: string;
}

const SCHEMA_STATEMENTS = [
	`CREATE TABLE IF NOT EXISTS pastes (
		id TEXT PRIMARY KEY,
		content TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL,
		has_password INTEGER NOT NULL DEFAULT 0,
		salt TEXT,
		burn_after_read INTEGER NOT NULL DEFAULT 0,
		language TEXT NOT NULL DEFAULT 'plaintext',
		auth_hash TEXT,
		failed_burn_attempts INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_pastes_expires_at ON pastes(expires_at)`
];

function safeHexEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function rowToPaste(row: Row, includeRequiresProof = false): Paste {
	const paste: Paste = {
		id: String(row.id),
		content: String(row.content),
		createdAt: new Date(Number(row.created_at)),
		expiresAt: new Date(Number(row.expires_at)),
		hasPassword: Number(row.has_password) === 1,
		salt: row.salt === null || row.salt === undefined ? null : String(row.salt),
		burnAfterRead: Number(row.burn_after_read) === 1,
		language: row.language ? String(row.language) : 'plaintext'
	};
	if (includeRequiresProof) {
		paste.requiresAccessProof = row.auth_hash !== null && row.auth_hash !== undefined;
	}
	return paste;
}

export class TursoAdapter implements DatabaseAdapter {
	private client: Client;
	private initPromise: Promise<void> | null = null;

	constructor(config?: TursoAdapterConfig) {
		const url = config?.url ?? process.env.TURSO_URL ?? process.env.TURSO_DATABASE_URL;
		const authToken = config?.authToken ?? process.env.TURSO_AUTH_TOKEN;
		if (!url) {
			throw new Error('TURSO_URL (or TURSO_DATABASE_URL) is required for TursoAdapter');
		}
		this.client = createClient({
			url,
			...(authToken ? { authToken } : {})
		});
	}

	async ensureSchema(): Promise<void> {
		if (!this.initPromise) {
			this.initPromise = (async () => {
				for (const sql of SCHEMA_STATEMENTS) {
					await this.client.execute(sql);
				}
			})().catch((err) => {
				this.initPromise = null;
				throw err;
			});
		}
		await this.initPromise;
	}

	async close(): Promise<void> {
		this.client.close();
	}

	async createPaste(input: CreatePasteInput): Promise<Result<{ id: string }>> {
		try {
			await this.ensureSchema();
			const id = nanoid(8);
			const now = Date.now();
			await this.client.execute({
				sql: `INSERT INTO pastes (
					id, content, created_at, expires_at, has_password, salt, burn_after_read, language, auth_hash, failed_burn_attempts
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
				args: [
					id,
					input.content,
					now,
					input.expiresAt.getTime(),
					input.hasPassword ? 1 : 0,
					input.salt ?? null,
					input.burnAfterRead ? 1 : 0,
					input.language ?? 'plaintext',
					input.authHash ?? null
				]
			});
			return { success: true, data: { id } };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : 'Failed to create paste'
			};
		}
	}

	async getPaste(id: string): Promise<Result<Paste | null>> {
		try {
			await this.ensureSchema();
			const res = await this.client.execute({
				sql: `SELECT id, content, created_at, expires_at, has_password, salt, burn_after_read, language, auth_hash
					FROM pastes WHERE id = ? LIMIT 1`,
				args: [id]
			});
			const row = res.rows[0];
			if (!row) return { success: true, data: null };

			if (Number(row.expires_at) < Date.now()) {
				await this.client.execute({ sql: 'DELETE FROM pastes WHERE id = ?', args: [id] });
				return { success: true, data: null };
			}

			// Do NOT delete burn-after-read pastes here; the client confirms first via burnPaste.
			return { success: true, data: rowToPaste(row, true) };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : 'Failed to fetch paste'
			};
		}
	}

	async deletePaste(id: string): Promise<Result<void>> {
		try {
			await this.ensureSchema();
			await this.client.execute({ sql: 'DELETE FROM pastes WHERE id = ?', args: [id] });
			return { success: true, data: undefined };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : 'Failed to delete paste'
			};
		}
	}

	async burnPaste(id: string, accessHash: string | null): Promise<Result<BurnResult>> {
		try {
			await this.ensureSchema();
			const tx = await this.client.transaction('write');
			try {
				const res = await tx.execute({
					sql: `SELECT id, content, created_at, expires_at, has_password, salt, burn_after_read, language, auth_hash, failed_burn_attempts
						FROM pastes WHERE id = ? AND burn_after_read = 1 LIMIT 1`,
					args: [id]
				});
				const row = res.rows[0];
				if (!row) {
					await tx.rollback();
					return { success: true, data: { status: 'notFound' } };
				}

				if (Number(row.expires_at) < Date.now()) {
					await tx.execute({ sql: 'DELETE FROM pastes WHERE id = ?', args: [id] });
					await tx.commit();
					return { success: true, data: { status: 'notFound' } };
				}

				const storedHash =
					row.auth_hash === null || row.auth_hash === undefined ? null : String(row.auth_hash);
				const failedAttempts = Number(row.failed_burn_attempts ?? 0);
				const hasPassword = Number(row.has_password) === 1;

				if (storedHash === null) {
					await tx.execute({ sql: 'DELETE FROM pastes WHERE id = ?', args: [id] });
					await tx.commit();
					return { success: true, data: { status: 'burned', paste: rowToPaste(row) } };
				}

				if (accessHash === null) {
					await tx.rollback();
					return { success: true, data: { status: 'proofRequired' } };
				}

				if (failedAttempts >= MAX_BURN_ATTEMPTS) {
					await tx.execute({ sql: 'DELETE FROM pastes WHERE id = ?', args: [id] });
					await tx.commit();
					return { success: true, data: { status: 'deletedAfterTooManyAttempts' } };
				}

				if (safeHexEqual(accessHash, storedHash)) {
					await tx.execute({ sql: 'DELETE FROM pastes WHERE id = ?', args: [id] });
					await tx.commit();
					return { success: true, data: { status: 'burned', paste: rowToPaste(row) } };
				}

				if (!hasPassword) {
					await tx.rollback();
					return { success: true, data: { status: 'wrongProof', attemptsLeft: null } };
				}

				const nextAttempts = failedAttempts + 1;
				if (nextAttempts >= MAX_BURN_ATTEMPTS) {
					await tx.execute({ sql: 'DELETE FROM pastes WHERE id = ?', args: [id] });
					await tx.commit();
					return { success: true, data: { status: 'deletedAfterTooManyAttempts' } };
				}

				await tx.execute({
					sql: 'UPDATE pastes SET failed_burn_attempts = ? WHERE id = ?',
					args: [nextAttempts, id]
				});
				await tx.commit();
				return {
					success: true,
					data: { status: 'wrongProof', attemptsLeft: MAX_BURN_ATTEMPTS - nextAttempts }
				};
			} finally {
				tx.close();
			}
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : 'Failed to burn paste'
			};
		}
	}

	async cleanupExpired(): Promise<Result<{ deleted: number }>> {
		try {
			await this.ensureSchema();
			const res = await this.client.execute({
				sql: 'DELETE FROM pastes WHERE expires_at < ?',
				args: [Date.now()]
			});
			return { success: true, data: { deleted: res.rowsAffected } };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : 'Failed to clean up expired pastes'
			};
		}
	}

	async healthCheck(): Promise<Result<void>> {
		try {
			await this.ensureSchema();
			await this.client.execute('SELECT 1');
			return { success: true, data: undefined };
		} catch (error) {
			return {
				success: false,
				error: error instanceof Error ? error.message : 'Turso health check failed'
			};
		}
	}
}
