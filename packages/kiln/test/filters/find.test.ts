import { describe, expect, test } from "vite-plus/test";
import { later, render } from "../helpers.js";

const users = [
	{ name: "a", admin: false },
	{ name: "b", admin: true },
];

describe("find", () => {
	test("returns the first matching item", async () => {
		expect(
			await render("{{ users|find(u => u.admin).name }}", {
				context: { users },
			}),
		).toBe("b");
	});

	test("returns null when nothing matches", async () => {
		expect(
			await render('{{ users|find(u => u.name == "x") ?? "none" }}', {
				context: { users },
			}),
		).toBe("none");
	});
});

describe("hashes", () => {
	test("finds a value in a hash", async () => {
		expect(await render("{{ {a: 1, b: 5}|find(v => v > 3) }}")).toBe("5");
	});
});

describe("async", () => {
	test("an arrow that never waits returning a promise from the data finds the item", async () => {
		const o = { p: Promise.resolve(false) };
		expect(
			await render("{{ same([o]|find(v => v.p)) }}", {
				context: { o },
				functions: { same: (v: unknown) => v === o },
			}),
		).toBe("true");
	});

	test("a promise from the data it finds after waiting is not waited for", async () => {
		const data = Promise.resolve("awaited");
		expect(
			await render("{{ same([data]|find(v => wait())) }}", {
				context: { data },
				functions: {
					wait: () => later(true),
					same: (v: unknown) => v === data,
				},
			}),
		).toBe("true");
	});
});
