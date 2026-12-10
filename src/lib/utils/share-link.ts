/** localStorage key that remembers "Don't show again" on the Paste Created dialog. */
export const SHARE_DIALOG_DISMISSED_KEY = 'cloakbin_share_dialog_dismissed';

const FALLBACK_ID = 'paste';
// The alphabet nanoid draws paste ids from. Anything else is not an id we issued, and the
// id ends up in a download file name, so it must not carry path or shell characters.
const PASTE_ID = /^[A-Za-z0-9_-]+$/;
// Only resolves relative links like "/p/<id>"; absolute links keep their own origin.
const RELATIVE_BASE = 'http://localhost';

export type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type ClipboardWriter = Pick<Clipboard, 'writeText'>;
/** The Web Share part of Navigator; both methods are missing in many desktop browsers. */
export type WebShare = {
	share?: (data: { url: string }) => Promise<void>;
	canShare?: (data: { url: string }) => boolean;
};
export type CopyResult = 'copied' | 'failed';
export type ShareResult = 'shared' | 'cancelled' | 'failed';

// URL.canParse would read better, but Safari only has it from 17.
const parseUrl = (url: string): URL | null => {
	try {
		return new URL(url, RELATIVE_BASE);
	} catch {
		return null;
	}
};

/**
 * The paste id in a share link (".../p/<id>", with or without "#key"), or 'paste' when the
 * link is not a paste link.
 */
export const pasteIdFromUrl = (url: string): string => {
	const parsed = parseUrl(url);
	if (!parsed) return FALLBACK_ID;
	const segments = parsed.pathname.split('/').filter(Boolean);
	const id = segments.at(-1);
	if (segments.at(-2) !== 'p' || id === undefined || !PASTE_ID.test(id)) return FALLBACK_ID;
	return id;
};

/** File name for the "Save" download of a share link. */
export const linkFileName = (url: string): string => `cloakbin-paste-${pasteIdFromUrl(url)}.txt`;

/**
 * window.localStorage, or null when there is none or reading it throws (some privacy modes
 * block storage, and then the getter itself throws).
 */
export const browserStorage = (
	read: () => PreferenceStorage | null | undefined = () => globalThis.localStorage
): PreferenceStorage | null => {
	try {
		return read() ?? null;
	} catch {
		return null;
	}
};

/**
 * Whether the user ticked "Don't show again". Storage can be missing or throw (private mode,
 * blocked cookies); then the dialog shows, because it is the safe way to hand over the link.
 */
export const readShareDialogDismissed = (
	storage: PreferenceStorage | null | undefined
): boolean => {
	if (!storage) return false;
	try {
		return storage.getItem(SHARE_DIALOG_DISMISSED_KEY) === 'true';
	} catch {
		return false;
	}
};

/** Saves or clears "Don't show again". Returns false when the browser would not store it. */
export const writeShareDialogDismissed = (
	storage: PreferenceStorage | null | undefined,
	dismissed: boolean
): boolean => {
	if (!storage) return false;
	try {
		if (dismissed) storage.setItem(SHARE_DIALOG_DISMISSED_KEY, 'true');
		else storage.removeItem(SHARE_DIALOG_DISMISSED_KEY);
		return true;
	} catch {
		return false;
	}
};

/** Copies the link. navigator.clipboard is undefined outside secure contexts. */
export const copyLink = async (
	clipboard: ClipboardWriter | undefined,
	url: string
): Promise<CopyResult> => {
	if (!clipboard) return 'failed';
	try {
		await clipboard.writeText(url);
		return 'copied';
	} catch {
		return 'failed';
	}
};

/** True when the browser has a share sheet that accepts this link. */
export const canShareLink = (nav: WebShare | undefined, url: string): boolean => {
	if (typeof nav?.share !== 'function' || typeof nav.canShare !== 'function') return false;
	try {
		return nav.canShare({ url });
	} catch {
		return false;
	}
};

/** Opens the share sheet. Closing the sheet without picking a target is 'cancelled'. */
export const shareLink = async (nav: WebShare | undefined, url: string): Promise<ShareResult> => {
	if (typeof nav?.share !== 'function') return 'failed';
	try {
		await nav.share({ url });
		return 'shared';
	} catch (error) {
		return error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed';
	}
};
