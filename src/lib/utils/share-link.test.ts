import { describe, expect, it, vi } from 'vitest';
import {
	SHARE_DIALOG_DISMISSED_KEY,
	canShareLink,
	copyLink,
	linkFileName,
	pasteIdFromUrl,
	readShareDialogDismissed,
	shareLink,
	writeShareDialogDismissed
} from './share-link';

const memoryStorage = (initial: Record<string, string> = {}) => {
	const data = new Map(Object.entries(initial));
	return {
		data,
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			data.set(key, value);
		},
		removeItem: (key: string) => {
			data.delete(key);
		}
	};
};

const throwingStorage = () => {
	const fail = () => {
		throw new DOMException('The operation is insecure.', 'SecurityError');
	};
	return { getItem: fail, setItem: fail, removeItem: fail };
};

describe('pasteIdFromUrl', () => {
	it.each([
		['a key link', 'https://cloakbin.example/p/AbC_12-x#k3y-material', 'AbC_12-x'],
		['a password link without a fragment', 'https://cloakbin.example/p/AbC12xyz', 'AbC12xyz'],
		['a trailing slash', 'https://cloakbin.example/p/AbC12xyz/#key', 'AbC12xyz'],
		['a query string', 'https://cloakbin.example/p/AbC12xyz?share=true#key', 'AbC12xyz'],
		['an empty fragment', 'https://cloakbin.example/p/AbC12xyz#', 'AbC12xyz'],
		['a base path in front', 'https://example.org/tools/cloakbin/p/AbC12xyz#key', 'AbC12xyz'],
		['a fragment that contains slashes', 'https://cloakbin.example/p/AbC12xyz#a/b/c', 'AbC12xyz'],
		['a relative link', '/p/AbC12xyz#key', 'AbC12xyz']
	])('reads the id from %s', (_, url, expected) => {
		expect(pasteIdFromUrl(url)).toBe(expected);
	});

	it.each([
		['an empty string', ''],
		['garbage', 'not a url at all'],
		['the site root', 'https://cloakbin.example/'],
		['the paste prefix with no id', 'https://cloakbin.example/p/'],
		['a page that is not a paste', 'https://cloakbin.example/about'],
		['the raw view', 'https://cloakbin.example/r/AbC12xyz'],
		['an id with characters outside the id alphabet', 'https://cloakbin.example/p/..%2F..%2Fetc'],
		['an id with a dot', 'https://cloakbin.example/p/abc.txt'],
		['a nested path under the id', 'https://cloakbin.example/p/AbC12xyz/extra']
	])('falls back to "paste" for %s', (_, url) => {
		expect(pasteIdFromUrl(url)).toBe('paste');
	});
});

describe('linkFileName', () => {
	it('names the file after the paste id', () => {
		expect(linkFileName('https://cloakbin.example/p/AbC12xyz#key')).toBe(
			'cloakbin-paste-AbC12xyz.txt'
		);
	});

	it('uses a safe fallback name when the id cannot be read', () => {
		expect(linkFileName('garbage')).toBe('cloakbin-paste-paste.txt');
	});
});

describe('readShareDialogDismissed', () => {
	it('is false when nothing is stored', () => {
		expect(readShareDialogDismissed(memoryStorage())).toBe(false);
	});

	it('is true after the dialog was dismissed', () => {
		expect(readShareDialogDismissed(memoryStorage({ [SHARE_DIALOG_DISMISSED_KEY]: 'true' }))).toBe(
			true
		);
	});

	it.each(['false', '', '1', 'TRUE', 'yes'])('is false for the stored value %j', (value) => {
		expect(readShareDialogDismissed(memoryStorage({ [SHARE_DIALOG_DISMISSED_KEY]: value }))).toBe(
			false
		);
	});

	it('is false when storage is unavailable', () => {
		expect(readShareDialogDismissed(undefined)).toBe(false);
		expect(readShareDialogDismissed(null)).toBe(false);
	});

	it('is false when reading storage throws', () => {
		expect(readShareDialogDismissed(throwingStorage())).toBe(false);
	});
});

describe('writeShareDialogDismissed', () => {
	it('stores the dismissal under the documented key', () => {
		const storage = memoryStorage();
		expect(writeShareDialogDismissed(storage, true)).toBe(true);
		expect(storage.data.get('cloakbin_share_dialog_dismissed')).toBe('true');
		expect(readShareDialogDismissed(storage)).toBe(true);
	});

	it('clears the dismissal', () => {
		const storage = memoryStorage({ [SHARE_DIALOG_DISMISSED_KEY]: 'true' });
		expect(writeShareDialogDismissed(storage, false)).toBe(true);
		expect(storage.data.has(SHARE_DIALOG_DISMISSED_KEY)).toBe(false);
		expect(readShareDialogDismissed(storage)).toBe(false);
	});

	it('writing the same value twice keeps it', () => {
		const storage = memoryStorage();
		writeShareDialogDismissed(storage, true);
		writeShareDialogDismissed(storage, true);
		expect(readShareDialogDismissed(storage)).toBe(true);
	});

	it('reports failure when storage is unavailable', () => {
		expect(writeShareDialogDismissed(undefined, true)).toBe(false);
		expect(writeShareDialogDismissed(null, false)).toBe(false);
	});

	it('reports failure instead of throwing when storage throws', () => {
		expect(writeShareDialogDismissed(throwingStorage(), true)).toBe(false);
		expect(writeShareDialogDismissed(throwingStorage(), false)).toBe(false);
	});
});

describe('copyLink', () => {
	const url = 'https://cloakbin.example/p/AbC12xyz#key';

	it('writes the link to the clipboard', async () => {
		const writeText = vi.fn(async () => {});
		expect(await copyLink({ writeText }, url)).toBe('copied');
		expect(writeText).toHaveBeenCalledWith(url);
	});

	it('fails when the clipboard API is missing (insecure context)', async () => {
		expect(await copyLink(undefined, url)).toBe('failed');
	});

	it('fails when the browser rejects the write', async () => {
		const writeText = async () => {
			throw new DOMException('Write permission denied.', 'NotAllowedError');
		};
		expect(await copyLink({ writeText }, url)).toBe('failed');
	});
});

describe('canShareLink', () => {
	const url = 'https://cloakbin.example/p/AbC12xyz#key';
	const share = async () => {};

	it('is true when the browser can share the link', () => {
		const canShare = vi.fn(() => true);
		expect(canShareLink({ share, canShare }, url)).toBe(true);
		expect(canShare).toHaveBeenCalledWith({ url });
	});

	it('is false when the browser cannot share a url', () => {
		expect(canShareLink({ share, canShare: () => false }, url)).toBe(false);
	});

	it('is false without navigator.share or navigator.canShare', () => {
		expect(canShareLink({ canShare: () => true }, url)).toBe(false);
		expect(canShareLink({ share }, url)).toBe(false);
		expect(canShareLink({}, url)).toBe(false);
		expect(canShareLink(undefined, url)).toBe(false);
	});

	it('is false when canShare throws', () => {
		const canShare = () => {
			throw new TypeError('bad data');
		};
		expect(canShareLink({ share, canShare }, url)).toBe(false);
	});
});

describe('shareLink', () => {
	const url = 'https://cloakbin.example/p/AbC12xyz#key';

	it('shares the link', async () => {
		const share = vi.fn(async () => {});
		expect(await shareLink({ share }, url)).toBe('shared');
		expect(share).toHaveBeenCalledWith({ url });
	});

	it('reports a cancelled share sheet separately from a failure', async () => {
		const share = async () => {
			throw new DOMException('Share canceled', 'AbortError');
		};
		expect(await shareLink({ share }, url)).toBe('cancelled');
	});

	it('reports other errors as failures', async () => {
		const share = async () => {
			throw new DOMException('Not allowed', 'NotAllowedError');
		};
		expect(await shareLink({ share }, url)).toBe('failed');
	});

	it('reports a failure when sharing is not supported', async () => {
		expect(await shareLink({}, url)).toBe('failed');
		expect(await shareLink(undefined, url)).toBe('failed');
	});
});
