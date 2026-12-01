/** Link failures that permit an exclusive-create fallback without overwriting a destination. */
export const canCopyAfterLinkError = (error) =>
	['EPERM', 'ENOTSUP', 'EXDEV', 'EISDIR'].includes(error.code);
