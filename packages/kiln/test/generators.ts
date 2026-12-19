import * as fc from "fast-check";

const text = fc.oneof(
	fc.string({ unit: "binary", maxLength: 12 }),
	fc.constantFrom("", "a & b", "<b>'\"</b>", "ß", "🌍", "\n  next"),
);

export const pageData = fc.record({
	title: text,
	items: fc.array(text, { maxLength: 5 }),
});

// Each fragment is valid on its own inside the loop, so shrinking can drop any of them.
const fragment = fc.constantFrom(
	"{{item}}",
	"{{- item|upper -}}",
	"{{loop.index}}.{{ item ~ title }}",
	"<em>{{ load(item) }}</em>",
	"{% set label=load(item) %}{{label|lower}}",
	'{% add to "head" %}{{ item }}{% endadd %}',
	'{% add to "head" once %}{{ load(item) }}{% endadd %}',
);
const part = fc.oneof(
	{ withCrossShrink: true },
	fragment,
	fragment.map(
		(body) => `{% if item %}\n${body}\n{% else %}{{ title }}{% endif %}`,
	),
	fragment.map(
		(body) => `{% for item in [item,title] %}\n${body}\n{% endfor %}`,
	),
	fragment.map(
		(body) => `{% with { item: load(title) } %}${body}{% endwith %}`,
	),
	fragment.map((body) => `{% set copy %}${body}{% endset %}{{ copy }}`),
);
const gap = fc.constantFrom("", " ", "\n", "\r\n  ", "\n\n");

/** Small pages with a mix of inline and standalone tags and calls to a host function, load. */
export const page = fc
	.array(fc.tuple(gap, part), { minLength: 1, maxLength: 6 })
	.map((parts) =>
		[
			'<header>{% outlet "head" %}</header>',
			"{% for item in items %}",
			parts.map(([space, body]) => space + body).join(""),
			"{% else %}empty{% endfor %}",
			"{% flush %}",
			"<footer>{{ load(title) }}</footer>",
		].join("\n"),
	);

// Favour fragments that take the lexer into an expression, a string or a tag.
const syntax = fc.constantFrom(
	..."{{ }} {% %} {# #} {{- -}} {%- -%} #{".split(" "),
	..."( ) [ ] { } | ?. ?? + => ...".split(" "),
	..."if else endif for in endfor set props item 1".split(" "),
	"{% verbatim %}",
	"{% endverbatim %}",
	'"',
	"'",
	"\\",
	"\\u{",
	" ",
	"\r\n",
	"\0",
	"\uFEFF",
	"\uD800",
);
const fragments = fc.string({ unit: syntax, maxLength: 80, size: "medium" });

// An editor may send a partial template or one with a single damaged region.
const editedPage = page.chain((source) =>
	fc
		.tuple(
			fc.integer({ min: 0, max: source.length }),
			fc.integer({ min: 1, max: 24 }),
			fc.constantFrom("truncate", "delete", "insert", "replace"),
			syntax,
		)
		.map(([at, length, edit, token]) => {
			const before = source.slice(0, at);
			if (edit === "truncate") return before;
			const after = source.slice(at + length);
			if (edit === "delete") return before + after;
			if (edit === "insert") return before + token + source.slice(at);
			return before + token + after;
		}),
);

// Mix long chains and nested constructs with an unfinished expression.
const repeated = fc
	.tuple(
		fc.constantFrom("x + ", "x ?? ", "f(", '"#{', "{% if x %}", "\\"),
		fc.integer({ min: 1, max: 300 }),
		syntax,
	)
	.map(([unit, count, tail]) => {
		const prefix = unit === "\\" ? '{{ "' : unit === "{% if x %}" ? "" : "{{ ";
		return prefix + unit.repeat(count) + tail;
	});

export const parserInput = fc.oneof(
	fc.string({ unit: "binary", maxLength: 500, size: "medium" }),
	fragments,
	fragments.map((text) => `{{ ${text} }}`),
	editedPage,
	repeated,
);
