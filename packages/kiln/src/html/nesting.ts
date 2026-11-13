import type { Statement } from "../parser/ast.js";
import type { CompiledTemplate } from "../runtime/types.js";
import {
	BUTTON_SCOPE,
	FIRST_CHILD,
	FLOW,
	FOREIGN,
	HEADINGS,
	MAIN_PARENTS,
	METADATA,
	ONLY_CHILDREN,
	PHRASING_ONLY,
	RAW_TEXT,
	REQUIRED_PARENTS,
	SPECIAL,
	TRANSPARENT,
	VOID,
} from "./data.js";
import type { Report } from "./options.js";
import type { StartTag, Tag } from "./scanner.js";
import { valueOf } from "./tags.js";

const UNKNOWN = "";

/** Elements that stop the parser looking for an open `<a>` to end. */
const FORMATTING_MARKERS = new Set([
	"applet",
	"caption",
	"marquee",
	"object",
	"td",
	"template",
	"th",
]);

const TABLE_STOPS = new Set(["table", "template", "html"]);
const ROW_STOPS = new Set(["tr", ...TABLE_STOPS]);
const SECTION_STOPS = new Set(["thead", "tbody", "tfoot", ...TABLE_STOPS]);

/**
 * The searches the rules make through the open elements, innermost first. Each ends at the first element it accepts,
 * which the rule then reads. Searches for an element to end, as the HTML parser makes, also end at an unknown element.
 */
const SEARCHES = {
	li: (name: string) => name === "li" || name === UNKNOWN || SPECIAL.has(name),
	definition: (name: string) =>
		name === "dd" || name === "dt" || name === UNKNOWN || SPECIAL.has(name),
	cell: (name: string) =>
		name === "td" || name === "th" || name === UNKNOWN || ROW_STOPS.has(name),
	row: (name: string) =>
		name === "tr" || name === UNKNOWN || SECTION_STOPS.has(name),
	section: (name: string) =>
		name === "thead" ||
		name === "tbody" ||
		name === "tfoot" ||
		name === UNKNOWN ||
		TABLE_STOPS.has(name),
	a: (name: string) =>
		name === "a" || name === UNKNOWN || FORMATTING_MARKERS.has(name),
	button: (name: string) =>
		name === "button" || name === UNKNOWN || BUTTON_SCOPE.has(name),
	paragraph: (name: string) =>
		name === "p" || name === UNKNOWN || BUTTON_SCOPE.has(name),
	// Searches of the ancestors Kiln knows of, up to the nearest `<template>`.
	form: (name: string) => name === "form" || name === "template",
	label: (name: string) => name === "label" || name === "template",
	interactive: (name: string) =>
		name === "a" || name === "button" || name === "template",
	headerOrFooter: (name: string) =>
		name === "header" || name === "footer" || name === "template",
	notMainParent: (name: string) =>
		name === "template" ||
		(name !== UNKNOWN && !MAIN_PARENTS.has(name) && !name.includes("-")),
	// The nearest element that decides what may go here: transparent elements such as `<a>` pass it to their parent.
	container: (name: string) => !TRANSPARENT.has(name),
};
type Search = keyof typeof SEARCHES;

/**
 * An open element, which states share. An empty name marks where Kiln doesn't know what is open: the bottom, since a
 * template's content could end up anywhere, and wherever `if` branches left different elements open.
 */
type Entry = {
	readonly name: string;
	readonly parent: Entry | null;
	/** How many elements are open below this one. */
	readonly depth: number;
	/** Where searches from here end, once asked. Kept so no search walks an element twice. */
	readonly found: Partial<Record<Search, Entry>>;
};

const entry = (name: string, parent: Entry | null): Entry => ({
	name,
	parent,
	depth: parent ? parent.depth + 1 : 0,
	found: {},
});

/** Where `search` from `from` ends. The bottom ends every search. */
const find = (from: Entry, search: Search): Entry => {
	const accepts = SEARCHES[search];
	let at = from;
	let found = at.found[search];
	while (found === undefined) {
		if (at.parent === null || accepts(at.name)) found = at;
		else {
			at = at.parent;
			found = at.found[search];
		}
	}
	for (let walked = from; walked !== at; walked = walked.parent as Entry) {
		walked.found[search] = found;
	}
	at.found[search] = found;
	return found;
};

/**
 * What is known at one point in a template: the innermost open element, whether it holds anything yet, how many of each
 * element are open, and the last heading's level. Elements below the innermost always hold something.
 * `endedParagraph` is the block that last ended an open `<p>`, such as the `<div>` in `<p>Text<div>`. That is valid
 * HTML, unless a `</p>` follows, which shows the paragraph was meant to hold the block.
 *
 * States copied for branches share `counts` until one of them changes it.
 */
type State = {
	top: Entry;
	hasChildren: boolean;
	counts: Map<string, number>;
	ownsCounts: boolean;
	heading: number | null;
	endedParagraph: StartTag | null;
};

const fresh = (): State => ({
	top: entry(UNKNOWN, null),
	hasChildren: false,
	counts: new Map(),
	ownsCounts: true,
	heading: null,
	endedParagraph: null,
});

const copy = (state: State): State => {
	state.ownsCounts = false;
	return { ...state };
};

const count = (state: State, name: string, change: number) => {
	if (!state.ownsCounts) {
		state.counts = new Map(state.counts);
		state.ownsCounts = true;
	}
	state.counts.set(name, (state.counts.get(name) ?? 0) + change);
};

const push = (state: State, name: string) => {
	state.top = entry(name, state.top);
	state.hasChildren = false;
	count(state, name, 1);
};

/** Ends `open` and the elements inside it. */
const popThrough = (state: State, open: Entry) => {
	for (let at = state.top; at !== open.parent; at = at.parent as Entry) {
		count(state, at.name, -1);
	}
	state.top = open.parent as Entry;
	state.hasChildren = true;
};

/** The element `search` ends at, when `matches` accepts it. Searches never end at the bottom, which is unknown. */
const findOpen = (
	state: State,
	search: Search,
	matches: (name: string) => boolean,
): Entry | null => {
	const found = find(state.top, search);
	return found.depth > 0 && matches(found.name) ? found : null;
};

/** How many of the leading open elements two states, which come from one state, agree on. */
const agreeing = (a: Entry, b: Entry): number => {
	while (a.depth > b.depth) a = a.parent as Entry;
	while (b.depth > a.depth) b = b.parent as Entry;
	let same = a.depth + 1;
	while (a !== b) {
		if (a.name !== b.name) same = a.depth;
		a = a.parent as Entry;
		b = b.parent as Entry;
	}
	return same;
};

const levelOf = (name: string) =>
	HEADINGS.has(name) ? Number(name.slice(1)) : null;

/** Lists names as `<a>`, `<a> and <b>`, or `<a>, <b> and <c>`. */
const listOf = (names: readonly string[], joiner: "and" | "or") => {
	const tags = names.map((name) => `<${name}>`);
	return tags.length < 2
		? tags.join("")
		: `${tags.slice(0, -1).join(", ")} ${joiner} ${tags.at(-1)}`;
};

/** Whether an element is interactive content, which `<a>` and `<button>` can't hold. Null when Kiln can't tell. */
const interactive = (tag: StartTag): boolean | null => {
	const has = (name: string) => tag.attributes.some((a) => a.name === name);
	if (has("tabindex")) return true;
	switch (tag.name) {
		case "a":
			return has("href") || (tag.complete ? false : null);
		case "button":
		case "details":
		case "embed":
		case "iframe":
		case "label":
		case "select":
		case "textarea":
			return true;
		case "input": {
			const type = valueOf(tag, "type");
			if (type === undefined) return tag.complete ? true : null;
			return type === null ? null : type !== "hidden";
		}
		case "audio":
		case "video":
			return has("controls") || (tag.complete ? false : null);
		case "img":
			return has("usemap") || (tag.complete ? false : null);
		default:
			return false;
	}
};

/**
 * Checks how a template's elements nest, and the order of its headings. It follows the template's tags, branches and
 * loops, and the HTML parser's rules for end tags that can be left out, but never what other templates render.
 */
export const checkNesting = (
	template: CompiledTemplate,
	tags: readonly Tag[],
	report: Report,
): void => {
	const layoutChild = template.ast.body.some((node) => node.type === "Extends");

	const startOf = (tag: Tag) =>
		tag.type === "start" ? tag.span.start : tag.start;
	/** The index of the first tag at or after `offset`. */
	const firstTag = (offset: number) => {
		let low = 0;
		let high = tags.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (startOf(tags[middle] as Tag) < offset) low = middle + 1;
			else high = middle;
		}
		return low;
	};
	/** Whether `offset` is inside a tag, such as an output in `class="{{ x }}"`, rather than between elements. */
	const insideTag = (offset: number) => {
		const before = tags[firstTag(offset) - 1];
		return before !== undefined && offset < before.end;
	};

	/** Combines the states that branches end in. What they disagree on becomes unknown. */
	const merge = (state: State, ends: State[]) => {
		const [first, ...rest] = ends as [State, ...State[]];
		const length = first.top.depth + 1;
		let shared = length;
		for (const end of rest) {
			shared = Math.min(shared, agreeing(first.top, end.top));
		}
		const agree =
			ends.every((end) => end.top.depth + 1 === shared) && length === shared;
		state.top = first.top;
		state.hasChildren = first.hasChildren;
		state.counts = first.counts;
		state.ownsCounts = first.ownsCounts;
		if (shared < length) {
			let lowest = first.top;
			while (lowest.depth > shared) lowest = lowest.parent as Entry;
			popThrough(state, lowest);
		}
		if (!agree) push(state, UNKNOWN);
		state.heading = ends.every((end) => end.heading === first.heading)
			? first.heading
			: null;
		state.endedParagraph = ends.every(
			(end) => end.endedParagraph === first.endedParagraph,
		)
			? first.endedParagraph
			: null;
	};

	/** Content Kiln can't see, such as an include or an output. It may hold headings unless its parent can't. */
	const hole = (state: State, mayHoldHeadings: boolean) => {
		state.hasChildren = true;
		if (mayHoldHeadings) state.heading = null;
	};

	/** Ends the innermost open element `search` ends at, when `matches` accepts it. */
	const close = (
		state: State,
		search: Search,
		matches: (name: string) => boolean,
	) => {
		const open = findOpen(state, search, matches);
		if (open) popThrough(state, open);
	};

	const isCell = (name: string) => name === "td" || name === "th";
	const isSection = (name: string) =>
		name === "thead" || name === "tbody" || name === "tfoot";

	/** Ends open elements the way the HTML parser does when `name` starts, for end tags that can be left out. */
	const impliedEnds = (state: State, name: string) => {
		if (state.top.name === "head" && !METADATA.has(name)) {
			popThrough(state, state.top);
		}
		if (name === "li") {
			close(state, "li", (open) => open === "li");
		} else if (name === "dd" || name === "dt") {
			close(state, "definition", (open) => open === "dd" || open === "dt");
		} else if (isCell(name)) {
			close(state, "cell", isCell);
		} else if (name === "tr") {
			close(state, "cell", isCell);
			close(state, "row", (open) => open === "tr");
		} else if (
			["thead", "tbody", "tfoot", "caption", "colgroup"].includes(name)
		) {
			close(state, "cell", isCell);
			close(state, "row", (open) => open === "tr");
			close(state, "section", isSection);
		} else if (name === "option" || name === "optgroup") {
			if (state.top.name === "option") popThrough(state, state.top);
			if (name === "optgroup" && state.top.name === "optgroup") {
				popThrough(state, state.top);
			}
		} else if (name === "rt" || name === "rp") {
			const top = state.top.name;
			if (top === "rt" || top === "rp") popThrough(state, state.top);
		}
	};

	/** The innermost open ancestor `search` ends at, among those Kiln knows of up to the nearest `<template>`. */
	const ancestor = (state: State, search: Search): string | undefined => {
		const found = find(state.top, search).name;
		return found === "template" || found === UNKNOWN ? undefined : found;
	};

	const start = (tag: StartTag, state: State) => {
		const { name, span } = tag;
		impliedEnds(state, name);

		// The parser ends an open link or button before another, and ignores a form inside a form.
		if (name === "a" || name === "button") {
			const open = findOpen(state, name, (open) => open === name);
			if (open) {
				report(
					"html-nested-interactive",
					`<${name}> can't be inside another <${name}>, so the browser ends the first one here`,
					span,
				);
				popThrough(state, open);
			}
		}
		if (name === "form" && ancestor(state, "form")) {
			report(
				"html-permitted-content",
				"<form> can't be inside another <form>, so the browser ignores it",
				span,
			);
			return;
		}
		if (FLOW.has(name)) {
			const open = findOpen(state, "paragraph", (open) => open === "p");
			if (open) {
				popThrough(state, open);
				state.endedParagraph = name === "p" ? null : tag;
			}
		}
		if (name === "p") state.endedParagraph = null;

		const parent = state.top;
		const holder = find(state.top, "container");
		const headingAllowed =
			HEADINGS.has(name) &&
			(holder.name === "summary" || holder.name === "legend");
		if (FLOW.has(name) && PHRASING_ONLY.has(holder.name) && !headingAllowed) {
			report(
				"html-permitted-content",
				`<${name}> can't be inside <${holder.name}>, which only holds text and inline elements`,
				span,
			);
		} else if (ONLY_CHILDREN[parent.name]?.includes(name) === false) {
			report(
				"html-permitted-content",
				`<${name}> can't be inside <${parent.name}>, which only holds ${listOf(ONLY_CHILDREN[parent.name] ?? [], "and")}`,
				span,
			);
		} else if (
			parent.name !== UNKNOWN &&
			parent.name !== "template" &&
			REQUIRED_PARENTS[name]?.includes(parent.name) === false
		) {
			report(
				"html-permitted-content",
				`<${name}> must be inside ${listOf(REQUIRED_PARENTS[name] ?? [], "or")}`,
				span,
			);
		} else if (FIRST_CHILD[name] === parent.name && state.hasChildren) {
			report(
				"html-permitted-content",
				`<${name}> must be the first child of <${parent.name}>`,
				span,
			);
		}
		// A heading inside a heading: the parser ends the outer one.
		if (HEADINGS.has(name) && HEADINGS.has(parent.name)) {
			popThrough(state, parent);
		}

		const isInteractive = interactive(tag);
		const holderOfInteractive = ancestor(state, "interactive");
		if (isInteractive && holderOfInteractive) {
			report(
				"html-nested-interactive",
				`<${name}> can't be inside <${holderOfInteractive}>, since interactive elements can't hold each other`,
				span,
			);
		} else if (name === "label" && ancestor(state, "label")) {
			report(
				"html-nested-interactive",
				"<label> can't be inside another <label>",
				span,
			);
		}
		if (name === "header" || name === "footer") {
			const outer = ancestor(state, "headerOrFooter");
			if (outer) {
				report(
					"html-permitted-content",
					`<${name}> can't be inside <${outer}>`,
					span,
				);
			}
		}
		if (name === "main") {
			const wrong = ancestor(state, "notMainParent");
			if (wrong) {
				report(
					"html-permitted-content",
					`<main> can't be inside <${wrong}>. It belongs in <body>, a <div> or a <form>`,
					span,
				);
			}
		}

		const level = levelOf(name);
		if (level !== null) {
			if (state.heading !== null && level > state.heading + 1) {
				report(
					"html-heading-order",
					`<${name}> skips a level after <h${state.heading}>. Use <h${state.heading + 1}>`,
					span,
				);
			}
			state.heading = level;
		}

		state.hasChildren = true;
		const leaf = VOID.has(name) || RAW_TEXT.has(name) || FOREIGN.has(name);
		if (!leaf) push(state, name);
	};

	const end = (name: string, state: State) => {
		if (name === "p") {
			const open = findOpen(state, "paragraph", (open) => open === "p");
			if (open) popThrough(state, open);
			else if (state.endedParagraph) {
				report(
					"html-permitted-content",
					`<${state.endedParagraph.name}> can't be inside <p>, so the browser ends the paragraph before it`,
					state.endedParagraph.span,
				);
				state.endedParagraph = null;
			}
			return;
		}
		// Any heading's end tag ends the open heading, whatever its level.
		const names = HEADINGS.has(name) ? [...HEADINGS] : [name];
		if (!names.some((open) => state.counts.get(open))) return;
		let open = state.top;
		while (!names.includes(open.name)) open = open.parent as Entry;
		popThrough(state, open);
	};

	/** Walks a body that renders somewhere else, such as a macro, so its parent is unknown. */
	const elsewhere = (body: Statement[]) => walk(body, fresh());

	/** Walks a body that renders in place, or may be replaced, such as a layout's block. */
	const replaceable = (body: Statement[], state: State) => {
		const before = copy(state);
		const after = copy(state);
		walk(body, after);
		merge(state, [before, after]);
		hole(state, true);
	};

	const walk = (list: Statement[], state: State): void => {
		for (const node of list) {
			if (node.type !== "Text" && insideTag(node.span.start)) continue;
			switch (node.type) {
				case "Text":
					for (
						let i = firstTag(node.span.start);
						i < tags.length && startOf(tags[i] as Tag) < node.span.end;
						i++
					) {
						const tag = tags[i] as Tag;
						if (tag.type === "start") start(tag, state);
						else end(tag.name, state);
					}
					break;
				case "Output": {
					// Phrasing elements and `<p>` can't hold headings, so an output inside one can't add any.
					const holder = find(state.top, "container").name;
					hole(state, !PHRASING_ONLY.has(holder) && holder !== "p");
					break;
				}
				case "Include":
					hole(state, true);
					break;
				case "Component":
					elsewhere(node.body);
					for (const fill of node.fills) elsewhere(fill.body);
					hole(state, true);
					break;
				case "Island":
					elsewhere(node.body);
					hole(state, true);
					break;
				case "If":
				case "For": {
					const bodies =
						node.type === "If"
							? [
									...node.branches.map((branch) => branch.body),
									node.alternate ?? [],
								]
							: [node.body, node.alternate ?? []];
					const ends = bodies.map((body) => {
						const branch = copy(state);
						walk(body, branch);
						return branch;
					});
					merge(state, ends);
					break;
				}
				case "Block":
					if (layoutChild) elsewhere(node.body);
					else replaceable(node.body, state);
					break;
				case "Slot":
					replaceable(node.body, state);
					break;
				case "With":
				case "Cache":
				case "Autoescape":
					walk(node.body, state);
					break;
				case "Macro":
				case "SetBlock":
				case "Add":
				case "Apply":
					elsewhere(node.body);
					break;
				default:
					break;
			}
		}
	};

	walk(template.ast.body, fresh());
};
