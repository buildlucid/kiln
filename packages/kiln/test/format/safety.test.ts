import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { format } from "../../src/format.js";
import { KilnSyntaxError } from "../../src/index.js";
import { page } from "../generators.js";
import { precompiling } from "../helpers.js";

describe("format: safety", () => {
	test.skipIf(precompiling)(
		"a second format leaves a generated page unchanged",
		async () => {
			const indentation = fc.record({
				useTabs: fc.boolean(),
				tabWidth: fc.integer({ min: 1, max: 8 }),
			});
			await fc.assert(
				fc.property(page, indentation, (source, options) => {
					const once = format(source, options);
					expect(format(once, options)).toBe(once);
				}),
			);
		},
	);

	test("throws KilnSyntaxError for a template with syntax errors", () => {
		expect(() => format("{% if %}")).toThrow(KilnSyntaxError);
		expect(() => format("{{ a|nope( }}")).toThrow(KilnSyntaxError);
	});

	// The documentation site's own templates make a good corpus of real Kiln.
	const root = join(import.meta.dirname, "../../../../apps/documentation/src");
	const templates = readdirSync(root, { recursive: true })
		.map(String)
		.filter((file) => file.endsWith(".kiln"));

	test.each(templates)(
		"formats %s, and formatting again changes nothing",
		(file) => {
			const once = format(readFileSync(join(root, file), "utf8"));
			expect(format(once)).toBe(once);
		},
	);

	test("formats a template that ends with an island", () => {
		expect(format('<div>\n{% island "c" %}\nfallback\n{% endisland %}')).toBe(
			'<div>\n\t{% island "c" %}\n\t\tfallback\n\t{% endisland %}',
		);
	});
});
