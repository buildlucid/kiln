import { contentStart } from "./lexer/lexer.js";

/** A range of a template's source, as zero-based offsets. `end` is exclusive. */
export type Span = { start: number; end: number };

export type Position = {
	/** Zero-based offset into the source. */
	offset: number;
	/** One-based. */
	line: number;
	/** One-based, counted in UTF-16 code units. */
	column: number;
};

/** Lines longer than this show only `FRAME_WIDTH` characters around the span in a frame. */
const MAX_FRAME_LINE = 200;
const FRAME_WIDTH = 120;

/**
 * A template's text and resolved name.
 *
 * The line index is built on first use, because only errors and tooling need lines and columns. A byte order mark at the
 * start is not counted in columns or shown in frames, as editors hide it, but offsets still count it.
 */
export class Source {
	#lineStarts: number[] | undefined;

	constructor(
		readonly name: string,
		readonly text: string,
	) {}

	/** Converts an offset into a line and column. */
	position(offset: number): Position {
		const starts = this.#getLineStarts();
		let low = 0;
		let high = starts.length - 1;
		while (low < high) {
			const middle = (low + high + 1) >> 1;
			if ((starts[middle] ?? 0) <= offset) low = middle;
			else high = middle - 1;
		}
		const bom = low === 0 && offset > 0 ? contentStart(this.text) : 0;
		return {
			offset,
			line: low + 1,
			column: offset - (starts[low] ?? 0) - bom + 1,
		};
	}

	/**
	 * Renders a few lines around a span, with a marker under it.
	 *
	 * ```text
	 *   3 | {% block content %}
	 * > 4 |   <h1>{{ titel }}</h1>
	 *     |          ^^^^^
	 * ```
	 */
	frame(span: Span, context = 1): string {
		const starts = this.#getLineStarts();
		const start = this.position(span.start);
		const firstLine = Math.max(1, start.line - context);
		const lastLine = Math.min(starts.length, start.line + context);
		const gutter = String(lastLine).length;
		const lines: string[] = [];
		// Long lines show only the columns around the span, such as in a minified template.
		const from = Math.max(0, start.column - 1 - FRAME_WIDTH / 2);

		for (let line = firstLine; line <= lastLine; line++) {
			const full = this.#lineText(line);
			const long = full.length > MAX_FRAME_LINE;
			const shownFrom = long ? Math.min(from, full.length - FRAME_WIDTH) : 0;
			const shownTo = long ? shownFrom + FRAME_WIDTH : full.length;
			const before = shownFrom > 0 ? "…" : "";
			const text = `${before}${full.slice(shownFrom, shownTo)}${shownTo < full.length ? "…" : ""}`;
			const number = String(line).padStart(gutter);
			const marker = line === start.line ? ">" : " ";
			lines.push(`${marker} ${number} | ${text}`);

			if (line === start.line) {
				const lineEnd = this.#lineStart(line) + shownTo;
				const width = Math.max(1, Math.min(span.end, lineEnd) - span.start);
				// Keep tabs so the marker lines up with tab-indented source.
				const indent = (
					before + full.slice(shownFrom, start.column - 1)
				).replace(/[^\t]/g, " ");
				lines.push(`  ${" ".repeat(gutter)} | ${indent}${"^".repeat(width)}`);
			}
		}
		return lines.join("\n");
	}

	#lineText(line: number): string {
		const starts = this.#getLineStarts();
		const next = starts[line];
		const end = next === undefined ? this.text.length : next - 1;
		return this.text.slice(this.#lineStart(line), end).replace(/\r$/, "");
	}

	/** Where a one-based line's text starts, after any byte order mark on the first line. */
	#lineStart(line: number): number {
		const start = this.#getLineStarts()[line - 1] ?? 0;
		return line === 1 ? start + contentStart(this.text) : start;
	}

	#getLineStarts(): number[] {
		if (this.#lineStarts) return this.#lineStarts;
		const starts = [0];
		const text = this.text;
		for (let i = 0; i < text.length; i++) {
			if (text.charCodeAt(i) === 10) starts.push(i + 1);
		}
		this.#lineStarts = starts;
		return starts;
	}
}
