import { issue } from "../errors.js";
import { escapeHtml } from "../runtime/escape.js";
import { Markup } from "../runtime/markup.js";
import { buildRange } from "../runtime/operators.js";
import { checkLength, consume } from "../runtime/render.js";
import type { CallableEntry, Run } from "../runtime/types.js";
import {
	compare,
	hashKeys,
	isEmpty,
	isHashLike,
	isPlainObject,
	toStr,
	typeName,
	unwrap,
} from "../runtime/values.js";
import {
	entriesOf,
	integerArgument,
	keyName,
	listOf,
	toDate,
	toJson,
} from "./helpers.js";

type BuiltinEntry = Extract<CallableEntry, { kind: "builtin" }>;

const define = (
	call: BuiltinEntry["call"],
	params: readonly string[] = [],
): BuiltinEntry => ({ kind: "builtin", call, params });

/** Attribute names HTML allows: no spaces, quotes, `>`, `/`, `=` or control characters. */
const ATTRIBUTE_NAME = /^[^\s"'>/=\p{Cc}]+$/u;

/** Checks a name against `ATTRIBUTE_NAME`. Most names are lowercase letters and hyphens, which need no pattern. */
const isAttributeName = (name: string): boolean => {
	for (let i = 0; i < name.length; i++) {
		const code = name.charCodeAt(i);
		if ((code < 97 || code > 122) && code !== 45) {
			return ATTRIBUTE_NAME.test(name);
		}
	}
	return name !== "";
};

/** `max` and `min`, of their arguments or of the items of one list or the values of one hash. Charges for the items compared. */
const extremes = (
	run: Run,
	values: unknown[],
	what: string,
	pick: (order: number) => boolean,
): unknown => {
	const [only] = values;
	const items =
		values.length === 1 &&
		(Array.isArray(only) || only instanceof Set || isHashLike(only))
			? entriesOf(run, only, what).values
			: values;
	if (items === values) consume(run, items.length);
	if (items.length === 0) return null;
	let best = items[0];
	for (let i = 1; i < items.length; i++) {
		const item = items[i];
		if (pick(compare(item, best))) best = item;
	}
	return best ?? null;
};

/**
 * Turns one `attrs` value into its attribute text, or null to leave the attribute out. Lists are charged per item,
 * and refused once their text passes `maxOutputLength`.
 */
const attributeValue = (run: Run, value: unknown): string | null => {
	if (value === null || value === undefined || value === false) return null;
	if (!Array.isArray(value)) return attributeText(value);
	consume(run, value.length);
	let text: string | null = null;
	for (const item of value) {
		if (item === null || item === undefined || item === false || item === "") {
			continue;
		}
		const part = attributeText(item);
		text = text === null ? part : `${text} ${part}`;
		if (text.length > run.state.maxSize) attributesTooLong(run);
	}
	return text;
};

const attributesTooLong = (run: Run): never =>
	issue(
		"limit-output",
		`"attrs" would build a string longer than the output limit of ${run.state.maxSize}`,
	);

/** Adds one attribute to the `html` that `attrs` has built so far. */
const addAttribute = (
	run: Run,
	html: string,
	name: string,
	value: unknown,
): string => {
	if (!isAttributeName(name)) {
		issue("invalid-argument", `"${name}" is not a valid attribute name`);
	}
	if (value === true) return `${html} ${name}`;
	const text = attributeValue(run, value);
	if (text === null) return html;
	if (html.length + name.length + text.length + 4 > run.state.maxSize) {
		attributesTooLong(run);
	}
	return `${html} ${name}="${text}"`;
};

/** HTML markup is kept, except for `"`, which would end the quoted attribute. */
const attributeText = (value: unknown): string =>
	value instanceof Markup && value.strategy === "html"
		? value.value.replaceAll('"', "&quot;")
		: escapeHtml(toStr(value));

export const builtinFunctions: Record<string, BuiltinEntry> = {
	range: define(
		(run, start, end, step) => {
			const items = buildRange(start, end, step, run.state.maxSteps);
			consume(run, items.length);
			return items;
		},
		["start", "end", "step"],
	),
	max: define((run, ...values) =>
		extremes(run, values, "max", (order) => order > 0),
	),
	min: define((run, ...values) =>
		extremes(run, values, "min", (order) => order < 0),
	),
	cycle: define(
		(run, values, position) => {
			const items = listOf(run, values, "cycle");
			if (items.length === 0) return null;
			const index = integerArgument(position, '"cycle" position');
			return items[((index % items.length) + items.length) % items.length];
		},
		["values", "position"],
	),
	date: define(
		(_run, ...args) => {
			// Only a missing argument means now. A null date stays null, so a missing field never prints as today.
			if (args.length === 0) return new Date();
			const value = args[0];
			return value === null || value === undefined
				? null
				: toDate(value, '"date"');
		},
		["value"],
	),
	attrs: define(
		(run, attributes) => {
			const target = unwrap(attributes);
			if (target === null || target === undefined)
				return new Markup("", "html");
			let html = "";
			if (isPlainObject(target)) {
				const names = hashKeys(target);
				consume(run, names.length);
				for (const name of names) {
					html = addAttribute(run, html, name, target[name]);
				}
			} else if (target instanceof Map) {
				const { values, keys } = entriesOf(run, target, "attrs");
				for (let i = 0; i < keys.length; i++) {
					const name = keyName(keys[i]);
					if (name !== null) html = addAttribute(run, html, name, values[i]);
				}
			} else {
				return issue(
					"type-error",
					`"attrs" needs a hash, but got a ${typeName(target)}`,
				);
			}
			return new Markup(html, "html");
		},
		["attributes"],
	),
	dump: define((run, ...values) => {
		if (!run.state.env.debug) return new Markup("", "html");
		const several = values.length !== 1;
		const items = values.map(
			(value) =>
				toJson(value, () => '"[Circular]"', {
					what: "dump",
					charge: (count) => consume(run, count),
					maxLength: run.state.maxSize,
					indent: "  ",
					depth: several ? 1 : 0,
				}) ?? "null",
		);
		const text = checkLength(
			run,
			several && items.length > 0
				? `[\n  ${items.join(",\n  ")}\n]`
				: (items[0] ?? "[]"),
		);
		return new Markup(
			checkLength(run, `<pre class="kiln-dump">${escapeHtml(text)}</pre>`),
			"html",
		);
	}),
};

export const builtinTests: Record<string, BuiltinEntry> = {
	null: define((_run, value) => value === null || value === undefined),
	empty: define((_run, value) => isEmpty(value)),
	even: define(
		(_run, value) =>
			typeof value === "number" && Number.isInteger(value) && value % 2 === 0,
	),
	odd: define(
		(_run, value) =>
			typeof value === "number" &&
			Number.isInteger(value) &&
			Math.abs(value % 2) === 1,
	),
	iterable: define((_run, value) => {
		if (value === null || value === undefined || typeof value !== "object")
			return false;
		if (value instanceof Markup) return false;
		return (
			Array.isArray(value) ||
			isPlainObject(value) ||
			typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] ===
				"function"
		);
	}),
	"divisible by": define(
		(_run, value, divisor) => {
			if (typeof value !== "number" || typeof divisor !== "number") {
				return issue("type-error", '"divisible by" needs numbers');
			}
			if (divisor === 0)
				return issue(
					"invalid-argument",
					'"divisible by" cannot divide by zero',
				);
			return value % divisor === 0;
		},
		["divisor"],
	),
};
