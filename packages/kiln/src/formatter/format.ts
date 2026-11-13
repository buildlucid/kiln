import { builtinTests } from "../builtins/functions.js";
import { KilnSyntaxError } from "../errors.js";
import { createDiagnostic } from "../errors.js";
import { BLOCK } from "../html/data.js";
import {
	type DelimitedPart,
	type Part,
	scanControlled,
} from "../lexer/lexer.js";
import type { Statement, TemplateNode } from "../parser/ast.js";
import { parse } from "../parser/parser.js";
import { type Span, Source } from "../source.js";
import { printDelimiter } from "./delimiters.js";

export type FormatOptions = {
	/** Indent with tabs. Default `true`. */
	useTabs?: boolean;
	/** Spaces per step without tabs, and the width of a tab when moving lines. A whole number of at least 1. Default `4`. */
	tabWidth?: number;
	/** Only format lines that overlap this range of offsets. */
	range?: { start: number; end: number };
};

/** Replace `start` to `end` of the original source with `text`. */
export type FormatEdit = { start: number; end: number; text: string };

/** Thrown when formatting would have changed what a template renders. That is a bug in the formatter. */
export class KilnFormatError extends Error {
	override name = "KilnFormatError";
}

/**
 * How the formatter treats one line.
 *
 * - `indent`: set its indentation to `level` steps.
 * - `shift`: move it by as much as line `anchor` moved, keeping its own indentation relative to it. For scripts, styles and comments.
 * - `keep`: leave it alone, for `<pre>`, `<textarea>`, `verbatim`, text inside attribute values, and the body of a `set` or `apply` whose tag shares its line.
 * - `inside`: it starts inside an output or tag, which `printDelimiter` indents.
 */
type Line =
	| { kind: "indent"; start: number; level: number }
	| { kind: "shift"; start: number; anchor: number }
	| { kind: "keep" | "inside"; start: number };

type Frame = { kind: "kiln" | "html"; name: string };

/**
 * Where the scanner is in the HTML.
 *
 * - `tag`: inside `<name ...>` or `</name>`, which started on line `line`. `inner` counts block tags open inside it.
 * - `raw`: inside `<script>` or `<style>`, or kept as written inside `<pre>`, `<textarea>` and the like.
 * - `kept`: inside the body of block tag `name`, output as written: `verbatim`, or a `set` or `apply` whose tag shares
 *   its line, where Kiln doesn't remove the body's indentation. `depth` counts the tags of that name open.
 */
type Mode =
	| { kind: "data" }
	| {
			kind: "tag";
			name: string;
			closing: boolean;
			quote: string | null;
			line: number;
			atLineStart: boolean;
			inner: number;
	  }
	| { kind: "comment"; anchor: number; level: number }
	| { kind: "raw"; name: string; keep: boolean; anchor: number; level: number }
	| { kind: "kept"; name: string; depth: number; level: number };

const VOID_ELEMENTS = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"source",
	"track",
	"wbr",
]);

/** Elements written in `<script>` or `<style>`'s own language, whose lines move together. */
const RAW_ELEMENTS = new Set(["script", "style"]);
/** Elements whose whitespace shows on the page. Nothing closes `<plaintext>`. */
const KEPT_ELEMENTS = new Set([
	"pre",
	"textarea",
	"xmp",
	"listing",
	"plaintext",
]);

/** Whether `</name` starts at `index`, as a whole tag name. */
const closesElement = (text: string, index: number, name: string): boolean => {
	if (name === "plaintext") return false;
	const end = index + 2 + name.length;
	return (
		text.slice(index, end).toLowerCase() === `</${name}` &&
		(end === text.length || /[\s/>]/.test(text[end] as string))
	);
};

/**
 * Whether a line starting with `trimmed` begins with the tag that ends the outermost `kept` body, and the formatter
 * may indent it. It may when Kiln removes the whitespace before the tag: a `-` trim marker, or a tag alone on its line.
 */
const endsKept = (
	trimmed: string,
	mode: Extract<Mode, { kind: "kept" }>,
): boolean => {
	const match = /^\{%(-?)\s*end([A-Za-z]+)\s*-?%\}([^\n]*)/.exec(trimmed);
	return (
		match !== null &&
		match[2] === mode.name &&
		mode.depth === 1 &&
		(match[1] === "-" || /^[ \t\r]*$/.test(match[3] as string))
	);
};

/** Elements that the next of these siblings closes, such as a `<li>` without `</li>`. */
const CLOSED_BY: Record<string, readonly string[]> = {
	li: ["li"],
	dt: ["dt", "dd"],
	dd: ["dt", "dd"],
	p: ["p"],
	option: ["option"],
	tr: ["tr"],
	td: ["td", "th"],
	th: ["td", "th"],
	thead: ["tbody", "tfoot"],
	tbody: ["tbody", "tfoot"],
};

/** Block tags that hold a body, and so indent what follows. */
const BLOCK_TAGS = new Set([
	"if",
	"for",
	"set",
	"block",
	"component",
	"fill",
	"slot",
	"macro",
	"with",
	"cache",
	"island",
	"add",
	"apply",
	"autoescape",
	"verbatim",
]);

/** What a tag does to indentation: opens a body, starts another branch of one, closes one, or nothing. */
const roleOf = (
	part: DelimitedPart,
): { kind: "open" | "close"; name: string } | { kind: "branch" } | null => {
	const name = part.tokens[1];
	if (name?.type !== "name") return null;
	if (BLOCK_TAGS.has(name.value)) {
		if (
			name.value === "set" &&
			part.tokens.some((token) => token.type === "punct" && token.value === "=")
		) {
			return null;
		}
		// `{% block title page.title %}` is the short form, with no body.
		if (name.value === "block" && part.tokens.length > 4) return null;
		return { kind: "open", name: name.value };
	}
	if (name.value === "else" || name.value === "elseif")
		return { kind: "branch" };
	if (name.value.startsWith("end")) {
		return { kind: "close", name: name.value.slice(3) };
	}
	return null;
};

const BLOCK_TAG = /[ \t]*<\/?([A-Za-z][A-Za-z0-9-]*)/y;

/** Whether the line at `start` begins with a tag of an element shown on a line of its own, such as `<p>` or `</td>`, before which HTML shows no space. */
const startsWithBlock = (text: string, start: number): boolean => {
	BLOCK_TAG.lastIndex = start;
	const name = BLOCK_TAG.exec(text)?.[1];
	return name !== undefined && BLOCK.has(name.toLowerCase());
};

const isLetter = (char: string | undefined) =>
	char !== undefined && /[A-Za-z]/.test(char);

const isTest = (name: string) => Object.hasOwn(builtinTests, name);

/** The start offset of every line. */
const lineStarts = (text: string): number[] => {
	const starts = [0];
	for (let index = text.indexOf("\n"); index !== -1;) {
		starts.push(index + 1);
		index = text.indexOf("\n", index + 1);
	}
	return starts;
};

/**
 * What the output before a point may end with, as flags: the start of a line, the middle of one, or either. `UNSEEN`
 * means content the template can't see the end of, such as an include's, which may end mid-line.
 */
const LINE_START = 1;
const MID_LINE = 2;
const UNSEEN = 4;

/** Block tags whose body renders somewhere else, such as where a macro is called, so it starts at an unknown point. */
const ELSEWHERE = new Set(["macro", "set", "add", "component", "fill"]);
/**
 * Tags that insert content from elsewhere where they stand. A `block` may be a child template's, and a child's block
 * body renders after whatever its parent has before the block.
 */
const INSERTS = new Set(["include", "outlet", "block"]);
/** Block tags whose output, after their end tag, may come from elsewhere: a component's, a slot's fill, a child's block. */
const INSERTED_BODIES = new Set(["component", "slot", "block"]);

/**
 * The start of each line whose indentation may render in the middle of a line, so changing it changes the spacing
 * between words. Kiln removes a line holding only tags with its line break, so the next line follows whatever came
 * before them, which a trim marker can leave mid-line, as can the end of a loop's body for its next iteration.
 *
 * `unseen` holds the lines that may render mid-line only after content the template can't see the end of: what an
 * include or component inserts, or for the first line of a `set`, `macro` or `block` body, whatever comes before it
 * where it is used. Most of that content ends with a line break, so `formatEdits` keeps these lines only when
 * formatting would change them. See `movedLines`. A line starting with a block tag, such as `<p>`, is left out, since
 * HTML shows no space before it.
 */
const midLineStarts = (
	text: string,
	parts: readonly Part[],
	standalone: ReadonlyMap<number, number>,
): { starts: number[]; unseen: number[] } => {
	type Frame = {
		name: string;
		start: number;
		before: number;
		/** For `if`, how the branches before the current one end. For `for` with `else`, how the loop's body ends. */
		ends: number;
		hasElse: boolean;
	};
	// How each loop's body ends, by the loop tag's start. A loop's body follows its own end, so passes repeat until
	// these settle. Flags only ever get added, so they do.
	const loopEnds = new Map<number, number>();
	for (;;) {
		const starts: number[] = [];
		const unseen: number[] = [];
		const frames: Frame[] = [];
		let settled = true;
		let state = LINE_START;
		const endLoop = (frame: Frame, end: number) => {
			if (loopEnds.get(frame.start) !== end) settled = false;
			loopEnds.set(frame.start, end);
		};
		for (const [index, part] of parts.entries()) {
			if (part.kind === "text") {
				const at = part.from;
				const previous = parts[index - 1];
				const next = parts[index + 1];
				// Cut at a line start by a removed line, not by a trim marker, which would trim new indentation too.
				const cut =
					at > part.start &&
					text[at - 1] === "\n" &&
					!(
						previous !== undefined &&
						previous.kind !== "text" &&
						previous.trimAfter
					);
				const shows =
					at < part.to ||
					(at === part.end &&
						next !== undefined &&
						next.kind !== "text" &&
						!next.trimBefore &&
						!standalone.has(next.start));
				if (cut && shows && state & MID_LINE) starts.push(at);
				else if (cut && shows && state & UNSEEN && !startsWithBlock(text, at)) {
					unseen.push(at);
				}
				// Spaces and tabs at the end leave the output where it was: at a line start, they are its indentation.
				let end = part.to;
				while (end > part.from && " \t\r".includes(text[end - 1] as string)) {
					end--;
				}
				if (end > part.from)
					state = text[end - 1] === "\n" ? LINE_START : MID_LINE;
				continue;
			}
			if (part.kind === "output") state = LINE_START | MID_LINE;
			if (part.kind !== "tag") continue;
			const role = roleOf(part);
			const name = part.tokens[1]?.value;
			if (name !== undefined && INSERTS.has(name)) state |= UNSEEN;
			if (role?.kind === "open") {
				frames.push({
					name: role.name,
					start: part.start,
					before: state,
					ends: 0,
					hasElse: false,
				});
				if (ELSEWHERE.has(role.name)) state = LINE_START | UNSEEN;
				else if (role.name === "for") state |= loopEnds.get(part.start) ?? 0;
			} else if (role?.kind === "branch") {
				const frame = frames.at(-1);
				if (!frame) continue;
				if (frame.name === "for") endLoop(frame, state);
				frame.ends |= state;
				frame.hasElse ||= part.tokens[1]?.value === "else";
				state = frame.before;
			} else if (role?.kind === "close") {
				let frame = frames.pop();
				while (frame && frame.name !== role.name) frame = frames.pop();
				if (!frame) continue;
				if (frame.name === "if") {
					state |= frame.ends | (frame.hasElse ? 0 : frame.before);
				} else if (frame.name === "for") {
					if (!frame.hasElse) endLoop(frame, state);
					state |= frame.hasElse ? frame.ends : frame.before;
				} else if (ELSEWHERE.has(frame.name)) state = frame.before;
				if (INSERTED_BODIES.has(frame.name)) state |= UNSEEN;
			}
		}
		if (settled) return { starts, unseen };
	}
};

/**
 * Ranges of the template, as [start, end] offsets, whose lines the formatter leaves as they are, for each line in
 * `starts` that may render mid-line. That line's rendered indentation depends on the indentation of the lines around
 * it, through the indentation Kiln removes inside tags, so the whole top-level tag around it stays. See `midLineStarts`.
 */
const keptRanges = (
	body: readonly Statement[],
	starts: readonly number[],
): [number, number][] => {
	const ranges: [number, number][] = [];
	let index = 0;
	for (const start of starts) {
		while (
			index < body.length &&
			(body[index] as Statement).span.end <= start
		) {
			index++;
		}
		const node = body[index];
		const range: [number, number] =
			node && node.span.start <= start && node.type !== "Text"
				? [node.span.start, node.span.end]
				: [start, start];
		const last = ranges.at(-1);
		if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
		else ranges.push(range);
	}
	return ranges;
};

/**
 * Walks the template once, tracking open block tags and HTML elements, and decides how to treat each line.
 *
 * Returns the lines, which lines may lose trailing whitespace, and the outputs and tags to print.
 */
const planLines = (text: string, parts: readonly Part[]) => {
	const starts = lineStarts(text);
	const lines: Line[] = [];
	const trimEnd: boolean[] = [];
	const stack: Frame[] = [];
	let mode: Mode = { kind: "data" };
	let atLineStart = true;
	// A line that starts where the next part does, recorded when that part begins.
	let pendingLine = -1;

	const lineText = (index: number) =>
		text.slice(starts[index], starts[index + 1] ?? text.length);
	/** Whether only spaces and tabs come between `offset` and the end of its line. */
	const endsLine = (offset: number) => {
		let index = offset;
		while (index < text.length && " \t\r".includes(text[index] as string)) {
			index++;
		}
		return index === text.length || text[index] === "\n";
	};
	const current = () => lines.length - 1;

	/** Lowers the current line's level when a closing tag comes before anything else on it. */
	const outdent = (line: number, level: number, first: boolean) => {
		const info = lines[line];
		if (first && info?.kind === "indent") {
			info.level = Math.min(info.level, level);
		}
	};

	const levelOf = (line: number): number => {
		const info = lines[line];
		return info?.kind === "indent" ? info.level : stack.length;
	};

	/** Records how to treat the line that starts at `start`, from the current state. */
	const beginLine = (start: number) => {
		const index = lines.length;
		const trimmed = lineText(index).trimStart();
		atLineStart = true;
		switch (mode.kind) {
			case "data":
				lines.push({ kind: "indent", start, level: stack.length });
				return;
			case "tag": {
				if (mode.quote !== null) {
					lines.push({ kind: "keep", start });
					return;
				}
				const base = levelOf(mode.line);
				const level =
					trimmed.startsWith(">") || trimmed.startsWith("/>")
						? base
						: base + 1 + mode.inner;
				lines.push({ kind: "indent", start, level });
				return;
			}
			case "comment":
				lines.push(
					trimmed.startsWith("-->")
						? { kind: "indent", start, level: mode.level }
						: { kind: "shift", start, anchor: mode.anchor },
				);
				return;
			case "raw":
				if (mode.keep) lines.push({ kind: "keep", start });
				else if (closesElement(trimmed, 0, mode.name)) {
					lines.push({ kind: "indent", start, level: mode.level });
				} else lines.push({ kind: "shift", start, anchor: mode.anchor });
				return;
			case "kept":
				lines.push(
					endsKept(trimmed, mode)
						? { kind: "indent", start, level: mode.level }
						: { kind: "keep", start },
				);
		}
	};

	/** Whether trailing whitespace on a line ending here can go. Not inside attribute values or kept elements. */
	const canTrimHere = () =>
		!(mode.kind === "tag" && mode.quote !== null) &&
		!(mode.kind === "raw" && mode.keep) &&
		mode.kind !== "kept";

	const finishTag = (
		tag: Extract<Mode, { kind: "tag" }>,
		selfClosing: boolean,
	) => {
		mode = { kind: "data" };
		const name = tag.name;
		if (tag.closing) {
			// Close the nearest open element of this name, without crossing a block tag.
			for (let index = stack.length - 1; index >= 0; index--) {
				const frame = stack[index] as Frame;
				if (frame.kind === "kiln") break;
				if (frame.name === name) {
					stack.length = index;
					outdent(tag.line, index, tag.atLineStart);
					break;
				}
			}
			return;
		}
		if (name.startsWith("!") || selfClosing || VOID_ELEMENTS.has(name)) return;
		if (RAW_ELEMENTS.has(name) || KEPT_ELEMENTS.has(name)) {
			mode = {
				kind: "raw",
				name,
				keep: KEPT_ELEMENTS.has(name),
				anchor: tag.line,
				level: stack.length,
			};
			return;
		}
		const top = stack[stack.length - 1];
		if (top?.kind === "html" && CLOSED_BY[top.name]?.includes(name)) {
			stack.pop();
			outdent(tag.line, stack.length, tag.atLineStart);
		}
		stack.push({ kind: "html", name });
	};

	/** Starts a tag at `index` if one starts there, and returns where scanning continues. */
	const startTag = (index: number, closing: boolean): number => {
		const nameStart = index + (closing ? 2 : 1);
		let nameEnd = nameStart;
		while (
			nameEnd < text.length &&
			/[A-Za-z0-9:!_-]/.test(text[nameEnd] as string)
		) {
			nameEnd++;
		}
		mode = {
			kind: "tag",
			name: text.slice(nameStart, nameEnd).toLowerCase(),
			closing,
			quote: null,
			line: current(),
			atLineStart,
			inner: 0,
		};
		atLineStart = false;
		return nameEnd;
	};

	/** Moves through a text part one character at a time. */
	const scanText = (start: number, end: number) => {
		for (let index = start; index < end; index++) {
			const char = text[index] as string;
			if (char === "\n") {
				trimEnd[current()] = canTrimHere();
				if (index + 1 < end) beginLine(index + 1);
				else if (index + 1 === text.length) {
					// The file ends with a line break: there is no further line.
				} else pendingLine = index + 1;
				continue;
			}
			switch (mode.kind) {
				case "data":
					if (char === " " || char === "\t" || char === "\r") break;
					if (char === "<") {
						if (text.startsWith("<!--", index)) {
							mode = {
								kind: "comment",
								anchor: current(),
								level: levelOf(current()),
							};
							atLineStart = false;
							index += 3;
						} else if (text[index + 1] === "/" && isLetter(text[index + 2])) {
							index = startTag(index, true) - 1;
						} else if (isLetter(text[index + 1]) || text[index + 1] === "!") {
							index = startTag(index, false) - 1;
						} else atLineStart = false;
					} else atLineStart = false;
					break;
				case "tag":
					if (mode.quote !== null) {
						if (char === mode.quote) mode.quote = null;
					} else if (char === '"' || char === "'") mode.quote = char;
					else if (char === ">") finishTag(mode, text[index - 1] === "/");
					else if (char !== " " && char !== "\t" && char !== "\r") {
						atLineStart = false;
					}
					break;
				case "comment":
					if (text.startsWith("-->", index)) {
						mode = { kind: "data" };
						index += 2;
					}
					break;
				case "raw":
					if (char === "<" && closesElement(text, index, mode.name)) {
						index = startTag(index, true) - 1;
					}
					break;
				case "kept":
					break;
			}
		}
	};

	/** Applies a block tag to the stack, or to the count of block tags open inside an HTML tag. */
	const applyTag = (part: DelimitedPart) => {
		const role = roleOf(part);
		const first = atLineStart;
		atLineStart = false;
		if (!role) return;
		if (mode.kind === "tag") {
			const base = levelOf(mode.line) + 1;
			if (role.kind === "open") mode.inner++;
			else if (role.kind === "close") {
				mode.inner = Math.max(0, mode.inner - 1);
				outdent(current(), base + mode.inner, first);
			} else outdent(current(), base + mode.inner - 1, first);
			return;
		}
		if (mode.kind === "kept") {
			if (role.kind === "open" && role.name === mode.name) mode.depth++;
			else if (
				role.kind === "close" &&
				role.name === mode.name &&
				--mode.depth === 0
			) {
				const index = stack.findLastIndex((frame) => frame.kind === "kiln");
				if (index !== -1) stack.length = index;
				mode = { kind: "data" };
			}
			return;
		}
		if (mode.kind !== "data") return;
		if (role.kind === "open") {
			stack.push({ kind: "kiln", name: role.name });
			if (
				role.name === "verbatim" ||
				((role.name === "set" || role.name === "apply") &&
					!(first && endsLine(part.end)))
			) {
				mode = {
					kind: "kept",
					name: role.name,
					depth: 1,
					level: stack.length - 1,
				};
			}
			return;
		}
		const index =
			role.kind === "branch"
				? stack.findLastIndex((frame) => frame.kind === "kiln")
				: stack.findLastIndex(
						(frame) => frame.kind === "kiln" && frame.name === role.name,
					);
		if (index === -1) return;
		// Elements opened in this body or branch end with it.
		stack.length = role.kind === "branch" ? index + 1 : index;
		outdent(current(), index, first);
	};

	beginLine(0);
	const delimiters: { part: DelimitedPart; line: number }[] = [];

	for (const part of parts) {
		if (pendingLine !== -1) {
			beginLine(pendingLine);
			pendingLine = -1;
		}
		if (part.kind === "text") {
			scanText(part.start, part.end);
			continue;
		}
		const line = current();
		if (part.kind === "comment") atLineStart = false;
		else {
			delimiters.push({ part, line });
			if (part.kind === "tag") applyTag(part);
			else atLineStart = false;
		}
		// Lines that start inside this delimiter.
		for (
			let index = text.indexOf("\n", part.start);
			index !== -1 && index < part.end;
			index = text.indexOf("\n", index + 1)
		) {
			trimEnd[current()] = part.kind === "comment";
			lines.push(
				part.kind === "comment"
					? { kind: "shift", start: index + 1, anchor: line }
					: { kind: "inside", start: index + 1 },
			);
		}
	}
	trimEnd[current()] ??= canTrimHere();
	return { lines, trimEnd, delimiters };
};

const widthOf = (whitespace: string, tabWidth: number): number => {
	let width = 0;
	for (const char of whitespace) width += char === "\t" ? tabWidth : 1;
	return width;
};

/**
 * Works out the edits that format a template, without checking them. See `formatEdits`.
 */
const planEdits = (
	text: string,
	parts: readonly Part[],
	kept: readonly [number, number][],
	options: Required<Omit<FormatOptions, "range">>,
): FormatEdit[] => {
	const { useTabs, tabWidth } = options;
	const unit = useTabs ? "\t" : " ".repeat(tabWidth);
	const indentOfWidth = (width: number) =>
		useTabs
			? "\t".repeat(Math.floor(width / tabWidth)) + " ".repeat(width % tabWidth)
			: " ".repeat(width);
	const { lines, trimEnd, delimiters } = planLines(text, parts);
	// Lines that overlap a kept range stay as they are. Both lists are in source order.
	let range = 0;
	for (const [index, line] of lines.entries()) {
		const next = lines[index + 1]?.start ?? text.length + 1;
		while (
			range < kept.length &&
			(kept[range] as [number, number])[1] < line.start
		) {
			range++;
		}
		const overlaps =
			range < kept.length && (kept[range] as [number, number])[0] < next;
		if (overlaps && (line.kind === "indent" || line.kind === "shift")) {
			lines[index] = { kind: "keep", start: line.start };
		}
	}

	const oldIndent = (line: number) => {
		const start = lines[line]?.start ?? 0;
		let end = start;
		while (text[end] === " " || text[end] === "\t") end++;
		return text.slice(start, end);
	};
	/** Where a line's content ends: at its line break, or the end of the file. */
	const lineEnd = (line: number) => {
		const next = lines[line + 1]?.start;
		if (next !== undefined) return next - 1;
		return text.endsWith("\n") ? text.length - 1 : text.length;
	};
	const isBlank = (line: number) => {
		const info = lines[line] as Line;
		return (
			info.kind !== "keep" &&
			info.kind !== "inside" &&
			text.slice(info.start, lineEnd(line)).trim() === ""
		);
	};

	// Whitespace before the first content and after the last is output as written wherever the template is placed, so
	// it stays as it is, as does a file of only whitespace.
	let firstContent = 0;
	while (firstContent < lines.length && isBlank(firstContent)) firstContent++;
	let lastContent = lines.length - 1;
	while (lastContent >= 0 && isBlank(lastContent)) lastContent--;

	const newIndents = new Map<number, string | null>();
	const newIndent = (line: number): string | null => {
		if (newIndents.has(line)) return newIndents.get(line) ?? null;
		const info = lines[line];
		let indent: string | null = null;
		if (info?.kind === "indent") {
			// The first content line keeps its indentation. See `firstContent`.
			indent =
				line === firstContent ? oldIndent(line) : unit.repeat(info.level);
		} else if (info?.kind === "shift") {
			const anchor = newIndent(info.anchor);
			const moved =
				anchor === null
					? 0
					: widthOf(anchor, tabWidth) -
						widthOf(oldIndent(info.anchor), tabWidth);
			indent = indentOfWidth(
				Math.max(0, widthOf(oldIndent(line), tabWidth) + moved),
			);
		}
		newIndents.set(line, indent);
		return indent;
	};

	const edits: FormatEdit[] = [];
	// Blank lines go where the line before is blank too, so runs become one.
	let previousBlank = false;

	for (const [index, info] of lines.entries()) {
		if (index > lastContent) break;
		if (index < firstContent) continue;
		const start = info.start;
		const end = lineEnd(index);
		if (isBlank(index)) {
			if (info.kind === "indent" && previousBlank) {
				edits.push({ start, end: end + 1, text: "" });
			} else if (end > start) edits.push({ start, end, text: "" });
			previousBlank = true;
			continue;
		}
		previousBlank = false;

		const indent = newIndent(index);
		if (indent !== null) {
			const current = oldIndent(index);
			if (current !== indent) {
				edits.push({ start, end: start + current.length, text: indent });
			}
		}
		if (!trimEnd[index] || info.kind === "keep") continue;
		if (index !== lastContent) {
			let from = end;
			while (from > start && /[ \t\r]/.test(text[from - 1] as string)) from--;
			if (from < end && !insideDelimiter(delimiters, from)) {
				edits.push({ start: from, end, text: "" });
			}
		} else if (text[end - 1] === "\r" && text[end] === "\n") {
			// The last content line keeps its trailing spaces, but its line break still becomes `\n`.
			edits.push({ start: end - 1, end, text: "" });
		}
	}

	// The new indentation of lines that start inside a delimiter, from how that delimiter printed them, for a delimiter
	// that starts on one, as in `}} {{ b`.
	const insideIndents = new Map<number, string>();
	for (const { part, line } of delimiters) {
		const indent =
			newIndent(line) ?? insideIndents.get(line) ?? oldIndent(line);
		const source = text.slice(part.start, part.end);
		const printed = printDelimiter(text, part, indent, unit);
		if (printed !== null && printed !== source) {
			edits.push({ start: part.start, end: part.end, text: printed });
		}
		const lastBreak = (printed ?? source).lastIndexOf("\n");
		if (lastBreak !== -1) {
			const endLine = line + (source.match(/\n/g)?.length ?? 0);
			const after = (printed ?? source).slice(lastBreak + 1);
			insideIndents.set(endLine, /^[ \t]*/.exec(after)?.[0] ?? "");
		}
	}

	return edits.sort((a, b) => a.start - b.start || a.end - b.end);
};

/** Whether `offset` is strictly inside one of `delimiters`, which are in source order. */
const insideDelimiter = (
	delimiters: readonly { part: DelimitedPart }[],
	offset: number,
) => {
	// The last delimiter that starts before `offset`.
	let low = 0;
	let high = delimiters.length;
	while (low < high) {
		const middle = (low + high) >>> 1;
		if ((delimiters[middle] as { part: DelimitedPart }).part.start < offset) {
			low = middle + 1;
		} else high = middle;
	}
	const before = delimiters[low - 1];
	return before !== undefined && offset < before.part.end;
};

const applyEdits = (text: string, edits: readonly FormatEdit[]): string => {
	let out = "";
	let position = 0;
	for (const edit of edits) {
		out += text.slice(position, edit.start) + edit.text;
		position = edit.end;
	}
	return out + text.slice(position);
};

/**
 * How the safety check compares the leading whitespace of a line that may render mid-line: `exact`ly, or only whether
 * there is `any`, since HTML shows any run of it as one space. See `midLineStarts`.
 */
type MidLine = "exact" | "any";

/** The lines of a template that may render mid-line, by their start, and how to compare each. */
const midLinesOf = (
	text: string,
	parts: readonly Part[],
	standalone: ReadonlyMap<number, number>,
) => {
	const { starts, unseen } = midLineStarts(text, parts, standalone);
	const kinds = new Map<number, MidLine>();
	for (const start of starts) kinds.set(start, "exact");
	for (const start of unseen) kinds.set(start, "any");
	return { starts, unseen, kinds };
};

/**
 * Removes whitespace at the start and end of lines, and blank lines, which the formatter may change. With `midLine`,
 * the text starts a line that may render mid-line, so its leading spaces and tabs stay, or for `any`, whether it has any.
 */
const normaliseText = (value: string, midLine: MidLine | undefined) => {
	const indent = midLine ? (/^[ \t]*/.exec(value)?.[0] ?? "") : "";
	return (
		(midLine === "any" && indent !== "" ? " " : indent) +
		value
			.slice(indent.length)
			// Only from the start of a run, so a long run is not searched again from each of its characters.
			.replace(/(?<![ \t\r\f\v])[ \t\r\f\v]+$/gm, "")
			.replace(/^[ \t\f\v]+/gm, "")
			.replace(/\n{2,}/g, "\n")
	);
};

/**
 * A copy of a syntax tree without positions or layout, with text normalised and text left empty by that removed.
 * Text starting at one of `midLine` keeps its leading whitespace. See `midLineStarts`.
 */
const normaliseTree = (
	value: unknown,
	midLine: ReadonlyMap<number, MidLine>,
): unknown => {
	if (Array.isArray(value)) {
		return value
			.map((item) => normaliseTree(item, midLine))
			.filter(
				(item) =>
					!(
						typeof item === "object" &&
						item !== null &&
						(item as { type?: unknown }).type === "Text" &&
						(item as { value?: unknown }).value === ""
					),
			);
	}
	if (typeof value !== "object" || value === null) return value;
	const node = value as { type?: unknown; span?: Span };
	const copy: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (key === "span" || key === "nameSpan" || key === "indent") continue;
		copy[key] =
			key === "value" && node.type === "Text"
				? normaliseText(item as string, midLine.get(node.span?.start ?? -1))
				: normaliseTree(item, midLine);
	}
	return copy;
};

/** A syntax tree as JSON, without the whitespace the formatter may change, so two trees can be compared. */
const shape = (
	value: TemplateNode | Statement,
	midLine: ReadonlyMap<number, MidLine>,
): string => JSON.stringify(normaliseTree(value, midLine));

/**
 * The lines in `unseen` whose rendered indentation formatting changes, as the safety check compares it: those in a
 * top-level statement that differs once formatted. `formatEdits` keeps these, with the statement, as written.
 */
const movedLines = (
	before: { body: readonly Statement[]; kinds: ReadonlyMap<number, MidLine> },
	after: { body: readonly Statement[]; kinds: ReadonlyMap<number, MidLine> },
	unseen: readonly number[],
): number[] => {
	// Formatting only changes whitespace, so the statements match one to one. Keep every line if they somehow don't.
	if (before.body.length !== after.body.length) return [...unseen];
	const moved: number[] = [];
	let index = 0;
	for (const [position, node] of before.body.entries()) {
		const inside: number[] = [];
		for (; index < unseen.length; index++) {
			const start = unseen[index] as number;
			if (start >= node.span.end) break;
			if (start >= node.span.start) inside.push(start);
		}
		if (
			inside.length > 0 &&
			shape(node, before.kinds) !==
				shape(after.body[position] as Statement, after.kinds)
		) {
			moved.push(...inside);
		}
	}
	return moved;
};

/**
 * Works out the edits that format a template, in source order and never overlapping. Editors apply these so the cursor and undo history stay put. See `format` for what it throws.
 */
export const formatEdits = (
	text: string,
	options: FormatOptions = {},
): FormatEdit[] => {
	const parsed = parse(text, { isTest });
	if (parsed.problems.length > 0) {
		const source = new Source("template.kiln", text);
		throw new KilnSyntaxError(
			parsed.problems.map((problem) =>
				createDiagnostic(source, problem.code, problem.message, problem.span),
			),
			source,
		);
	}

	const tabWidth = options.tabWidth ?? 4;
	if (!Number.isInteger(tabWidth) || tabWidth < 1) {
		throw new RangeError(
			`tabWidth must be a whole number of at least 1, but got ${tabWidth}`,
		);
	}
	const { parts, standalone } = scanControlled(text);
	const before = midLinesOf(text, parts, standalone);
	const range = options.range;
	/** The edits, keeping lines starting at `starts` as written, with the top-level tags around them. */
	const plan = (starts: readonly number[]) => {
		const edits = planEdits(text, parts, keptRanges(parsed.ast.body, starts), {
			useTabs: options.useTabs ?? true,
			tabWidth,
		});
		return range
			? edits.filter(
					(edit) => edit.end >= range.start && edit.start <= range.end,
				)
			: edits;
	};
	const formatWith = (starts: readonly number[]) => {
		const edits = plan(starts);
		const formatted = applyEdits(text, edits);
		const changed = parse(formatted, { isTest });
		const scanned = scanControlled(formatted);
		return {
			edits,
			changed,
			kinds: midLinesOf(formatted, scanned.parts, scanned.standalone).kinds,
		};
	};

	let result = formatWith(before.starts);
	// Lines after unseen content usually render at a line start, so they stay as written only when formatting moves
	// them. Keeping a statement leaves alone the lines it shares with the next, which can move another, so this repeats.
	let kept = before.starts;
	for (let unseen = before.unseen; result.changed.problems.length === 0;) {
		const moved = movedLines(
			{ body: parsed.ast.body, kinds: before.kinds },
			{ body: result.changed.ast.body, kinds: result.kinds },
			unseen,
		);
		if (moved.length === 0) break;
		kept = [...kept, ...moved].sort((a, b) => a - b);
		const done = new Set(moved);
		unseen = unseen.filter((start) => !done.has(start));
		result = formatWith(kept);
	}

	const { edits, changed, kinds } = result;
	if (
		changed.problems.length > 0 ||
		shape(changed.ast, kinds) !== shape(parsed.ast, before.kinds)
	) {
		throw new KilnFormatError(
			"Formatting would have changed what this template renders, so nothing was changed. This is a bug in Kiln's formatter.",
		);
	}
	return edits;
};

/**
 * Formats a template: indents it to match its structure, and tidies spacing inside outputs and tags. Never changes what it renders.
 *
 * Throws `KilnSyntaxError` when the template has syntax errors, `KilnFormatError` if the safety check fails, and
 * `RangeError` for a `tabWidth` that isn't a whole number of at least 1.
 *
 * ```ts
 * const formatted = format(source, { useTabs: false, tabWidth: 2 });
 * ```
 */
export const format = (text: string, options: FormatOptions = {}): string =>
	applyEdits(text, formatEdits(text, options));
