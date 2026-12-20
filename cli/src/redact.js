import { Transform } from 'node:stream';

/**
 * Replace exact secret values in a byte stream with `[cloakbin: redacted NAME]`.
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
		// WHY longest first: when two values match at the same position, hide the longer one.
		.sort((a, b) => b.bytes.length - a.bytes.length);
	let pending = Buffer.alloc(0);

	/** Earliest full match at or after `from`. */
	function nextMatch(buf, from) {
		let best = null;
		for (const n of needles) {
			const at = buf.indexOf(n.bytes, from);
			if (at !== -1 && (best === null || at < best.at)) best = { at, n };
		}
		return best;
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

	return {
		/** @param {Buffer} chunk @returns {Buffer} bytes that are safe to write now */
		push(chunk) {
			const buf = pending.length ? Buffer.concat([pending, chunk]) : chunk;
			const out = [];
			let pos = 0;
			for (let m = nextMatch(buf, pos); m; m = nextMatch(buf, pos)) {
				out.push(buf.subarray(pos, m.at), m.n.label);
				pos = m.at + m.n.bytes.length;
			}
			const rest = buf.subarray(pos);
			const hold = holdFrom(rest);
			out.push(rest.subarray(0, hold));
			pending = Buffer.from(rest.subarray(hold));
			return Buffer.concat(out);
		},
		/** The held-back tail at end of stream: it can no longer complete a secret. */
		flush() {
			const rest = pending;
			pending = Buffer.alloc(0);
			return rest;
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
