import { Transform } from 'node:stream';

/**
 * Replace exact secret values in a byte stream with `[cloakbin: redacted NAME]`. Secrets that
 * overlap in the output become one label, so no part of either is left over.
 *
 * A secret can arrive split across chunks, so the redactor holds back only the trailing bytes
 * that could still be the start of a secret. Other output passes through at once, so prompts
 * and progress lines are not delayed.
 * @param {{ name: string, value: string }[]} secrets non-empty values
 */
export function createRedactor(secrets) {
	const needles = secrets
		.map(({ name, value }) => ({
			bytes: Buffer.from(value, 'utf8'),
			label: Buffer.from(`[cloakbin: redacted ${name}]`, 'utf8')
		}))
		.filter((n) => n.bytes.length > 0)
		// WHY longest first: when two values match at the same position, name the longer one.
		.sort((a, b) => b.bytes.length - a.bytes.length);
	let pending = Buffer.alloc(0);
	/** How many leading bytes of `pending` are part of a secret whose label is already written. */
	let covered = 0;

	/** Every match that starts before `end`, by start and then longest first. */
	function* matches(buf, end) {
		// PERF: each secret keeps its next position, so an absent one is searched for only once.
		const next = needles.map((n) => buf.indexOf(n.bytes));
		for (;;) {
			let best = -1;
			for (let i = 0; i < needles.length; i++) {
				if (next[i] !== -1 && (best === -1 || next[i] < next[best])) best = i;
			}
			if (best === -1 || next[best] >= end) return;
			yield { at: next[best], n: needles[best] };
			next[best] = buf.indexOf(needles[best].bytes, next[best] + 1);
		}
	}

	/** Start of the longest trailing slice of `buf` that is a proper prefix of a secret. */
	function holdFrom(buf) {
		let hold = buf.length;
		for (const { bytes } of needles) {
			const first = bytes[0];
			for (let p = Math.max(0, buf.length - bytes.length + 1); p < hold; p++) {
				if (buf[p] !== first) continue;
				if (buf.subarray(p).equals(bytes.subarray(0, buf.length - p))) {
					hold = p;
					break;
				}
			}
		}
		return hold;
	}

	/**
	 * Output for the bytes before `hold`. A match that starts at or after `hold` waits, because
	 * a longer secret may still start there.
	 */
	function drain(buf, hold) {
		const out = [];
		let pos = covered;
		for (const { at, n } of matches(buf, hold)) {
			// A match that starts inside the last one only makes the hidden region longer.
			if (at >= pos) out.push(buf.subarray(pos, at), n.label);
			pos = Math.max(pos, at + n.bytes.length);
		}
		if (pos < hold) out.push(buf.subarray(pos, hold));
		covered = Math.max(0, pos - hold);
		pending = Buffer.from(buf.subarray(hold));
		return Buffer.concat(out);
	}

	return {
		/** @param {Buffer} chunk @returns {Buffer} bytes that are safe to write now */
		push(chunk) {
			const buf = pending.length ? Buffer.concat([pending, chunk]) : chunk;
			return drain(buf, holdFrom(buf));
		},
		/** The held-back tail at end of stream: a longer secret can no longer complete. */
		flush() {
			return drain(pending, pending.length);
		}
	};
}

/** A Transform stream that redacts the given secrets. */
export function redactStream(secrets) {
	const redactor = createRedactor(secrets);
	return new Transform({
		transform(chunk, _enc, done) {
			const out = redactor.push(chunk);
			done(null, out.length ? out : undefined);
		},
		flush(done) {
			const out = redactor.flush();
			done(null, out.length ? out : undefined);
		}
	});
}
