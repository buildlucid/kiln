import * as fc from "fast-check";

const text = fc.oneof(
	fc.string({ unit: "binary", maxLength: 12 }),
	fc.constantFrom("", "a & b", "<b>'\"</b>", "ß", "🌍", "\n  next"),
);

export const pageData = fc.record({
	title: text,
	items: fc.array(text, { maxLength: 5 }),
});

// Each part is valid on its own inside the loop, so shrinking can drop any of them.
const part = fc.constantFrom(
	"{{item}}",
	"{{- item|upper -}}",
	"<em>{{ load(item) }}</em>",
	"{% set label=load(item) %}{{label|lower}}",
	"{% if item %}{{ item }}{% else %}{{ title }}{% endif %}",
	"{% for word in [item,title] %}{{loop.index}}.{{load(word)}}{% endfor %}",
	'{% add to "head" %}{{ item }}{% endadd %}',
	'{% add to "head" once %}{{ load(item) }}{% endadd %}',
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
