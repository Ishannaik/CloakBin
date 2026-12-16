/**
 * Database Adapter Export
 * Requires explicit database selection via environment variables
 */

import { env } from '$env/dynamic/private';
import type { DatabaseAdapter } from './types';
import { MemoryAdapter } from './adapters/memory';
import { MongoDBAdapter } from './adapters/mongodb';
import { TursoAdapter } from './adapters/turso';

// Supported database types
type DBType = 'memory' | 'mongodb' | 'turso';

function getAdapter(): DatabaseAdapter {
	const dbType = env.DB_TYPE as DBType | undefined;

	// Require explicit database selection
	if (!dbType) {
		throw new Error(
			'DB_TYPE environment variable is required.\n' +
				'Options:\n' +
				'  DB_TYPE=memory    - In-memory (dev only, data lost on restart)\n' +
				'  DB_TYPE=mongodb   - MongoDB (requires MONGODB_URI)\n' +
				'  DB_TYPE=turso     - Turso/libSQL (requires TURSO_URL or TURSO_DATABASE_URL)\n'
		);
	}

	switch (dbType) {
		case 'memory':
			console.warn('Using Memory adapter (data will be lost on restart)');
			return new MemoryAdapter();

		case 'mongodb':
			if (!env.MONGODB_URI) {
				throw new Error('MONGODB_URI is required when DB_TYPE=mongodb');
			}
			return new MongoDBAdapter();

		case 'turso': {
			const url = env.TURSO_URL ?? env.TURSO_DATABASE_URL;
			if (!url) {
				throw new Error('TURSO_URL (or TURSO_DATABASE_URL) is required when DB_TYPE=turso');
			}
			return new TursoAdapter({ url, authToken: env.TURSO_AUTH_TOKEN });
		}

		default:
			throw new Error(`Unknown DB_TYPE: ${dbType}. Use 'memory', 'mongodb', or 'turso'`);
	}
}

export const db: DatabaseAdapter = getAdapter();

// Re-export types
export type { DatabaseAdapter, Paste, CreatePasteInput, Result } from './types';
