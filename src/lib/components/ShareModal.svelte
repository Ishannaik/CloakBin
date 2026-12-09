<script lang="ts">
	import { untrack } from 'svelte';
	import { fade } from 'svelte/transition';
	import { Check, Copy, Download, Share2, TriangleAlert, X } from 'lucide-svelte';
	import { canShareLink, copyLink, linkFileName, shareLink } from '$lib/utils/share-link';

	type Props = {
		open: boolean;
		/** The full share link, including "#key" for key links. */
		url: string;
		hasPassword: boolean;
		/** Called on every way out of the dialog: X, Escape, backdrop click and View Paste. */
		onClose: (dontShowAgain: boolean) => void;
	};
	let { open, url, hasPassword, onClose }: Props = $props();

	const COPIED_FEEDBACK_MS = 2000;
	const FOCUSABLE =
		'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

	let dontShowAgain = $state(false);
	let copied = $state(false);
	let actionError = $state('');
	let backdrop = $state<HTMLDivElement | null>(null);
	let panel = $state<HTMLDivElement | null>(null);
	let urlInput = $state<HTMLInputElement | null>(null);
	let copyButton = $state<HTMLButtonElement | null>(null);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;

	const canShare = $derived(
		open && typeof navigator !== 'undefined' && canShareLink(navigator, url)
	);

	function clearCopiedTimer() {
		clearTimeout(copiedTimer);
		copiedTimer = undefined;
	}

	// Each opening is a new paste: start clean, move focus in, and hand focus back on close.
	$effect(() => {
		if (!open) return;
		return untrack(() => {
			const returnFocusTo = document.activeElement;
			dontShowAgain = false;
			copied = false;
			actionError = '';
			copyButton?.focus();
			return () => {
				clearCopiedTimer();
				if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) {
					returnFocusTo.focus();
				}
			};
		});
	});

	function close() {
		onClose(dontShowAgain);
	}

	async function handleCopy() {
		clearCopiedTimer();
		const result = await copyLink(navigator.clipboard, url);
		if (result === 'copied') {
			actionError = '';
			copied = true;
			copiedTimer = setTimeout(() => (copied = false), COPIED_FEEDBACK_MS);
			return;
		}
		copied = false;
		// Focusing the field selects the link, so Ctrl+C right after copies it.
		urlInput?.focus();
		urlInput?.select();
		actionError = "Couldn't copy automatically. The link is selected: press Ctrl+C (Cmd+C on Mac).";
	}

	async function handleShare() {
		const result = await shareLink(navigator, url);
		actionError = result === 'failed' ? "Couldn't open the share menu. Copy the link instead." : '';
	}

	function handleSave() {
		const href = URL.createObjectURL(new Blob([url], { type: 'text/plain' }));
		const link = document.createElement('a');
		link.href = href;
		link.download = linkFileName(url);
		link.click();
		URL.revokeObjectURL(href);
	}

	// Keeps Tab and Shift+Tab cycling inside the dialog.
	function trapTab(e: KeyboardEvent) {
		if (!panel) return;
		const focusable = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
		const first = focusable[0];
		const last = focusable.at(-1);
		if (!first || !last) return;
		const active = document.activeElement;
		const inside = active instanceof Node && panel.contains(active);
		if (e.shiftKey && (!inside || active === first)) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && (!inside || active === last)) {
			e.preventDefault();
			first.focus();
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			close();
		} else if (e.key === 'Tab') {
			trapTab(e);
		}
	}

	// Anything that focuses the page behind (a click script, an autofocus) is sent back here.
	function handleDocumentFocusIn(e: FocusEvent) {
		if (!open || !backdrop) return;
		if (e.target instanceof Node && !backdrop.contains(e.target)) copyButton?.focus();
	}
</script>

<svelte:document onfocusin={handleDocumentFocusIn} />

{#if open}
	<div
		bind:this={backdrop}
		class="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
		role="dialog"
		aria-modal="true"
		aria-labelledby="share-dialog-title"
		tabindex="-1"
		onclick={(e) => {
			if (e.target === e.currentTarget) close();
		}}
		onkeydown={handleKeydown}
		transition:fade={{ duration: 150 }}
	>
		<div
			bind:this={panel}
			class="bg-zinc-800 border border-zinc-700 rounded-xl shadow-2xl max-w-lg w-full max-h-[calc(100dvh-2rem)] overflow-y-auto p-6"
		>
			<div class="flex items-center justify-between mb-4">
				<div class="flex items-center gap-2">
					<div class="w-8 h-8 bg-teal-500/20 rounded-full flex items-center justify-center">
						<Check class="w-5 h-5 text-teal-400" aria-hidden="true" />
					</div>
					<h2 id="share-dialog-title" class="text-lg font-semibold text-zinc-100">
						Paste Created!
					</h2>
				</div>
				<button
					type="button"
					onclick={close}
					class="text-zinc-400 hover:text-zinc-200 p-1 rounded transition-colors"
					aria-label="Close"
				>
					<X class="w-5 h-5" aria-hidden="true" />
				</button>
			</div>

			<div class="mb-4">
				<label for="share-url" class="block text-sm text-zinc-400 mb-2">Your secure link:</label>
				<input
					bind:this={urlInput}
					id="share-url"
					type="text"
					readonly
					value={url}
					onfocus={(e) => e.currentTarget.select()}
					class="w-full min-w-0 bg-zinc-900 border border-zinc-600 rounded-lg px-3 py-2.5 text-sm text-zinc-200 font-mono truncate"
				/>
				<div class="mt-2 flex gap-2">
					<button
						bind:this={copyButton}
						type="button"
						onclick={handleCopy}
						class="flex-1 px-4 py-3 bg-teal-500 hover:bg-teal-400 text-zinc-900 text-base font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-300 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-800"
						aria-live="polite"
					>
						{#if copied}
							<Check class="w-5 h-5" aria-hidden="true" /> Copied!
						{:else}
							<Copy class="w-5 h-5" aria-hidden="true" /> Copy link
						{/if}
					</button>
					{#if canShare}
						<button
							type="button"
							onclick={handleShare}
							class="shrink-0 px-3 py-3 border border-zinc-600 hover:border-zinc-500 hover:bg-zinc-700/50 text-zinc-300 rounded-lg transition-colors flex items-center gap-2"
							aria-label="Share link"
							title="Share link"
						>
							<Share2 class="w-4 h-4" aria-hidden="true" />
							<span class="hidden sm:inline text-sm">Share</span>
						</button>
					{/if}
					<button
						type="button"
						onclick={handleSave}
						class="shrink-0 px-3 py-3 border border-zinc-600 hover:border-zinc-500 hover:bg-zinc-700/50 text-zinc-300 rounded-lg transition-colors flex items-center gap-2"
						aria-label="Download link as text file"
						title="Save link as a text file"
					>
						<Download class="w-4 h-4" aria-hidden="true" />
						<span class="hidden sm:inline text-sm">Save</span>
					</button>
				</div>
				{#if actionError}
					<p role="alert" class="mt-2 text-sm text-red-400">{actionError}</p>
				{/if}
			</div>

			<div class="bg-amber-500/10 border border-amber-500/20 rounded-lg p-4 mb-5">
				<div class="flex gap-3">
					<TriangleAlert class="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
					<div class="text-sm">
						<p class="text-amber-200 font-medium mb-2">Important:</p>
						<ul class="text-amber-200/80 space-y-1.5">
							{#if hasPassword}
								<li>• Share this link + the password you set</li>
								<li>• Anyone with this link and the password can read it</li>
							{:else}
								<li>• The link <strong>is</strong> the password — share the full thing</li>
								<li>• Anyone with this link can read it</li>
								<li>• Lost the <strong>#key</strong> part? We can't recover it</li>
							{/if}
						</ul>
					</div>
				</div>
			</div>

			<div class="flex items-center justify-between gap-3">
				<label class="flex items-center gap-2 cursor-pointer min-w-0">
					<input
						type="checkbox"
						bind:checked={dontShowAgain}
						class="w-4 h-4 shrink-0 cursor-pointer appearance-none rounded border border-zinc-600 bg-zinc-800 checked:bg-teal-500 checked:border-teal-500 relative checked:after:content-['✓'] checked:after:absolute checked:after:inset-0 checked:after:flex checked:after:items-center checked:after:justify-center checked:after:text-[10px] checked:after:text-zinc-900 checked:after:font-bold"
					/>
					<span class="text-sm text-zinc-400">Don't show again</span>
				</label>
				<button
					type="button"
					onclick={close}
					class="shrink-0 whitespace-nowrap px-5 py-2 border border-zinc-600 hover:border-zinc-500 hover:bg-zinc-700/50 text-zinc-200 font-medium rounded-lg transition-colors"
				>
					View Paste
				</button>
			</div>
		</div>
	</div>
{/if}
