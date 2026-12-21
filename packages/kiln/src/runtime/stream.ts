import { closeOutlets, takeFinal } from "./outlets.js";
import { lengthOf, type Out, type RenderState } from "./types.js";

/**
 * Characters of a streamed page's output in one piece. JavaScript joins and encodes a page faster in pieces than
 * whole: one character such as a curly quote makes the whole string it is in take twice the memory.
 */
export const PIECE = 4096;

/**
 * Takes the text in a streamed page's output, or output running ahead of it, as a piece. `write` calls it once there
 * is enough for one.
 */
export const gather = (out: Out, maxSize: number): void => {
	if (out.s !== "") {
		(out.pieces ??= []).push(out.s);
		out.gathered += out.s.length;
		out.s = "";
	}
	if (out.ahead === null) out.limit = Math.min(PIECE, maxSize - out.gathered);
};

/**
 * Sends a streamed render's output as it becomes final, for `renderStream`.
 *
 * The output is gathered in pieces as the render writes it, so a send never copies output already sent, however many
 * times the page flushes.
 *
 * Host code that returns a promise calls `wait`. The send happens once the render is really waiting, after the
 * microtasks already queued, so promises that settle at once share one send instead of making many small ones.
 */
export class RenderStream {
	#timer: ReturnType<typeof setTimeout> | null = null;

	/** Where the output's first piece starts, as pieces already sent are dropped. */
	#start = 0;

	/** Open cache buffers writing directly to the page, outermost first. */
	readonly #sections: Out[] = [];

	constructor(
		readonly state: RenderState,
		readonly root: Out,
		/** Sends a part of the page, in pieces. Must not throw, since it runs from a timer. */
		readonly send: (pieces: readonly string[]) => void,
	) {
		gather(root, state.maxSize);
	}

	/** The render is about to wait for host code. */
	wait(): void {
		this.#timer ??= setTimeout(() => {
			this.#timer = null;
			this.flush();
		}, 0);
	}

	/** Include an unfinished section in the next send unless it is running ahead or in a capture. */
	enter(parent: Out, section: Out): void {
		if ((this.#sections.at(-1) ?? this.root) === parent)
			this.#sections.push(section);
	}

	leave(section: Out): void {
		if (this.#sections.at(-1) === section) this.#sections.pop();
	}

	/** Sends the output that is final so far. */
	flush(): void {
		const { root, state } = this;
		gather(root, state.maxSize);
		const pieces = root.pieces ?? [];
		const output = [...pieces];
		let length = root.gathered;
		for (const section of this.#sections) {
			output.push(...(section.pieces ?? []), section.s);
			length += lengthOf(section);
		}
		const final: string[] = [];
		let index = 0;
		let start = this.#start;
		takeFinal(
			state,
			length,
			(from, to) => {
				while (start < to) {
					const piece = output[index] as string;
					const end = start + piece.length;
					// A section's output may have been sent before it joined the page's.
					if (end > from) {
						final.push(piece.slice(Math.max(from - start, 0), to - start));
					}
					if (end > to) return;
					start = end;
					index++;
				}
			},
			(content) => {
				if (content !== "") final.push(content);
			},
		);
		pieces.splice(0, index);
		this.#start = Math.min(start, root.gathered);
		if (final.length > 0) this.send(final);
	}

	/** Sends the rest of the output, once the render has finished. */
	end(): void {
		this.stop();
		closeOutlets(this.state);
		this.flush();
	}

	/** Cancels a pending send. */
	stop(): void {
		if (this.#timer === null) return;
		clearTimeout(this.#timer);
		this.#timer = null;
	}
}

/** Whether text ends with the first half of a character, whose second half may start the text after it. */
const endsInHalf = (text: string): boolean => {
	const last = text.charCodeAt(text.length - 1);
	return last >= 0xd800 && last <= 0xdbff;
};

/**
 * Encodes a page sent in parts, each made of pieces of text, as UTF-8. Characters split between pieces stay whole:
 * the first half of one waits for the next piece.
 */
export class PieceEncoder {
	readonly #encoder = new TextEncoder();
	#held = "";

	/** Encodes one part, writing every piece into the same bytes. */
	encode(pieces: readonly string[]): Uint8Array {
		let left = this.#held.length;
		for (const piece of pieces) left += piece.length;
		// Enough when every character is ASCII, as most of a page is.
		let bytes = new Uint8Array(left);
		let used = 0;
		for (const piece of pieces) {
			let text = this.#held === "" ? piece : this.#held + piece;
			this.#held = "";
			if (endsInHalf(text)) {
				this.#held = text.slice(-1);
				text = text.slice(0, -1);
			}
			left -= text.length;
			let { read, written } = this.#encoder.encodeInto(
				text,
				bytes.subarray(used),
			);
			used += written;
			if (read === text.length) continue;
			// A character takes up to three bytes, so there is now room for the rest of the piece.
			text = text.slice(read);
			const grown = new Uint8Array(used + text.length * 3 + left * 2);
			grown.set(bytes.subarray(0, used));
			bytes = grown;
			({ read, written } = this.#encoder.encodeInto(
				text,
				bytes.subarray(used),
			));
			used += written;
		}
		return used === bytes.length ? bytes : bytes.slice(0, used);
	}

	/** Encodes half of a character that nothing followed, once the page is done. */
	end(): Uint8Array {
		const text = this.#held;
		this.#held = "";
		return this.#encoder.encode(text);
	}
}
