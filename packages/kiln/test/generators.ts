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
