import { describe, expect, test } from "vite-plus/test";
import { suggest } from "./suggest.js";

describe("suggest", () => {
	test("suggests a close name, counting a swap as one edit", () => {
		expect(suggest("titel", ["title", "body"])).toBe('Did you mean "title"?');
	});

	test("ignores case", () => {
		expect(suggest("Title", ["title"])).toBe('Did you mean "title"?');
	});

	test("prefers the closest candidate", () => {
		expect(suggest("pages", ["page", "pagess", "pager"])).toBe(
			'Did you mean "page"?',
		);
	});

	test("suggests nothing when no candidate is close", () => {
		expect(suggest("x", ["title"])).toBeUndefined();
		expect(suggest("title", ["title"])).toBeUndefined();
	});

	test("suggests nothing for a name over 64 characters", () => {
		const name = "a".repeat(65);
		expect(suggest(name, [`${name}b`])).toBeUndefined();
		expect(suggest("a".repeat(64), [`${"a".repeat(64)}b`])).toBe(
			`Did you mean "${"a".repeat(64)}b"?`,
		);
	});
});
