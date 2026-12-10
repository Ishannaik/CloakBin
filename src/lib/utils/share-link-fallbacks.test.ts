import { afterEach, describe, expect, it } from 'vitest';
import {
	browserStorage,
	linkFileName,
	pasteIdFromUrl,
	readShareDialogDismissed,
	writeShareDialogDismissed
} from './share-link';

const securityError = () => new DOMException('The operation is insecure.', 'SecurityError');

describe('pasteIdFromUrl without URL.canParse (Safari before 17)', () => {
	const canParse = Object.getOwnPropertyDescriptor(URL, 'canParse');

	afterEach(() => {
		if (canParse) Object.defineProperty(URL, 'canParse', canParse);
	});

	it.each([
		['http://127.0.0.1:3000/p/AbC12xyz#key', 'AbC12xyz'],
		['/p/AbC12xyz', 'AbC12xyz'],
		['https://cloakbin.com/p/a_b-C/', 'a_b-C'],
		['http://[::1', 'paste'],
		['', 'paste'],
		['/r/AbC12xyz', 'paste']
	])('%j -> %j', (url, id) => {
		Object.defineProperty(URL, 'canParse', { value: undefined, configurable: true });
		expect(pasteIdFromUrl(url)).toBe(id);
		expect(linkFileName(url)).toBe(`cloakbin-paste-${id}.txt`);
	});
});

describe('browserStorage', () => {
	const own = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

	afterEach(() => {
		if (own) Object.defineProperty(globalThis, 'localStorage', own);
		else Reflect.deleteProperty(globalThis, 'localStorage');
	});

	it('returns the storage the getter gives', () => {
		const storage = { getItem: () => 'true', setItem: () => {}, removeItem: () => {} };
		expect(browserStorage(() => storage)).toBe(storage);
	});

	it('returns null when the getter throws, so reading shows the dialog and writing reports failure', () => {
		const throwing = () => {
			throw securityError();
		};
		expect(browserStorage(throwing)).toBeNull();
		expect(readShareDialogDismissed(browserStorage(throwing))).toBe(false);
		expect(writeShareDialogDismissed(browserStorage(throwing), true)).toBe(false);
	});

	it('returns null when the getter gives nothing', () => {
		expect(browserStorage(() => undefined)).toBeNull();
		expect(browserStorage(() => null)).toBeNull();
	});

	it('reads window.localStorage by default and survives its getter throwing', () => {
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			get: () => {
				throw securityError();
			}
		});
		expect(browserStorage()).toBeNull();
		expect(readShareDialogDismissed(browserStorage())).toBe(false);
	});

	it('reads window.localStorage by default when it works', () => {
		const storage = { getItem: () => 'true', setItem: () => {}, removeItem: () => {} };
		Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
		expect(browserStorage()).toBe(storage);
		expect(readShareDialogDismissed(browserStorage())).toBe(true);
	});
});
