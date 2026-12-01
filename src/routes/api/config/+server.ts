/**
 * GET /api/config - Public settings clients need before they create a paste
 *
 * Response: { expiries: string[] }, the values POST /api/paste accepts for expiry, shortest first.
 */

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { EXPIRY_OPTIONS } from '$lib/server/expiry';

export const GET: RequestHandler = () =>
	json({ expiries: EXPIRY_OPTIONS }, { headers: { 'Cache-Control': 'public, max-age=300' } });
