import { describe, expect, test } from "vite-plus/test";
import { errorCode, render } from "../helpers.js";

describe("map", () => {
	test("transforms each array item", async () => {
		expect(await render('{{ [1, 2]|map(n => n * 10)|join(",") }}')).toBe(
			"10,20",
		);
	});

	test("keeps the keys of a hash", async () => {
		expect(
			await render(
				"{% set h = { a: 1, b: 2 }|map(v => v + 1) %}{{ h.a }}{{ h.b }}",
			),
		).toBe("23");
	});

	test("keeps the order of a sorted hash", async () => {
		expect(
			await render('{{ { "2": "a", "1": "b" }|sort|map(v => v)|keys|join }}'),
		).toBe("21");
	});

	test("needs an arrow function", async () => {
		expect(await errorCode('{{ [1]|map("upper") }}')).toBe("type-error");
	});

	test("a promise from the data an arrow that never waits returns is not waited for", async () => {
		const data = Promise.resolve("awaited");
		expect(
			await render("{{ same([o]|map(v => v.p)|first) }}", {
				context: { o: { p: data } },
				functions: { same: (v: unknown) => v === data },
			}),
		).toBe("true");
	});
});
