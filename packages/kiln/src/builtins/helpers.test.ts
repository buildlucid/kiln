import * as fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import { KilnIssue } from "../errors.js";
import { BLOCKED_NAMES, expose } from "../runtime/exposure.js";
import { Markup } from "../runtime/markup.js";
import type { Run } from "../runtime/types.js";
import {
	entriesOf,
	functionArgument,
	Kept,
	keyName,
	toDate,
	toJson,
	toPieces,
} from "./helpers.js";

/** A render with a step limit of 3. */
const run = () =>
	({ state: { steps: 0, maxSteps: 3, page: null, islandStates: null } }) as Run;

describe("entriesOf", () => {
	test("gives values and keys of arrays, hashes, maps and iterables", () => {
		expect(entriesOf(run(), ["a"], "x")).toEqual({
			values: ["a"],
			keys: [0],
			isHash: false,
		});
		expect(entriesOf(run(), { a: 1 }, "x")).toEqual({
			values: [1],
			keys: ["a"],
			isHash: true,
		});
		expect(entriesOf(run(), new Map([["a", 1]]), "x")).toEqual({
			values: [1],
			keys: ["a"],
			isHash: true,
		});
		expect(entriesOf(run(), new Set(["s"]), "x")).toEqual({
			values: ["s"],
			keys: [0],
			isHash: false,
		});
		expect(entriesOf(run(), null, "x")).toEqual({
			values: [],
			keys: [],
			isHash: false,
		});
	});

	test("charges each item of an iterable, and stops at the step limit", () => {
		const counted = run();
		entriesOf(counted, new Set([1, 2]), "x");
		expect(counted.state.steps).toBe(2);
		expect(() => entriesOf(run(), new Set([1, 2, 3, 4]), "x")).toThrow(
			KilnIssue,
		);
	});

	test("refuses strings and numbers", () => {
		expect(() => entriesOf(run(), "abc", "x")).toThrow(KilnIssue);
		expect(() => entriesOf(run(), 1, "x")).toThrow(KilnIssue);
	});
});

describe("functionArgument", () => {
	test("refuses functions that were not written in a template", () => {
		expect(() => functionArgument(() => 1, "map")).toThrow(KilnIssue);
	});
});

describe("keyName", () => {
	test("names primitive keys, and gives null for others without converting them", () => {
		expect([keyName("a"), keyName(1), keyName(true)]).toEqual([
			"a",
			"1",
			"true",
		]);
		const key = { toString: () => "called" };
		expect([keyName(key), keyName(Symbol("s")), keyName(() => 1)]).toEqual([
			null,
			null,
			null,
		]);
	});
});

describe("toDate", () => {
	test("accepts dates, milliseconds and ISO 8601 strings", () => {
		expect(toDate(0, "x").toISOString()).toBe("1970-01-01T00:00:00.000Z");
		expect(toDate("2026-10-15", "x").toISOString()).toBe(
			"2026-10-15T00:00:00.000Z",
		);
		expect(toDate("2026-10-15T10:00:00+02:00", "x").toISOString()).toBe(
			"2026-10-15T08:00:00.000Z",
		);
	});

	test("reads date-times without an offset as UTC", () => {
		expect(toDate("2026-10-15T10:00", "x").toISOString()).toBe(
			"2026-10-15T10:00:00.000Z",
		);
		expect(toDate("2026-10-15 10:00:00", "x").toISOString()).toBe(
			"2026-10-15T10:00:00.000Z",
		);
	});

	test("refuses other strings, other values and invalid dates", () => {
		for (const value of [
			"15/10/2026",
			"now",
			true,
			new Date(Number.NaN),
			"2026-13-45",
			"2026-02-29",
			"2026-04-31T10:00",
		]) {
			expect(() => toDate(value, "x")).toThrow(KilnIssue);
		}
	});
});

describe("toJson", () => {
	const never = () => "cycle";

	test("writes only what templates could read", () => {
		class Post {
			static [expose] = ["title"];
			title = "T";
			secret = "S";
		}
		const data = {
			post: new Post(),
			list: new Set([1]),
			when: new Date(0),
			skip: () => 1,
			n: Number.NaN,
			big: 12n,
			safe: new Markup("<b>", "html"),
		};
		expect(toJson(data, never, { what: "x" })).toBe(
			'{"post":{"title":"T"},"list":[1],"when":"1970-01-01T00:00:00.000Z","n":null,"big":"12","safe":"<b>"}',
		);
	});

	test("writes what JSON.stringify does for plain data, at any indent", async () => {
		await fc.assert(
			fc.property(
				fc.jsonValue(),
				fc.constantFrom("", "  ", "\t", "->"),
				(data, indent) => {
					const options = { what: "x", indent };
					expect(toJson(data, never, options)).toBe(
						// Templates can't read blocked names, such as "constructor".
						JSON.stringify(
							data,
							(key, value) => (BLOCKED_NAMES.has(key) ? undefined : value),
							indent,
						),
					);
					const script = toJson(data, never, { ...options, script: true });
					expect(script).not.toMatch(/[<&\u2028\u2029]/);
				},
			),
		);
	});

	test("orders a map's keys as a hash would, and keeps the last of two with one name", () => {
		const map = new Map<unknown, unknown>([
			["b", 1],
			["2", "text"],
			[2, "number"],
			[1, null],
		]);
		expect(toJson(map, never, { what: "x" })).toBe(
			'{"1":null,"2":"number","b":1}',
		);
	});

	test("calls onCycle for values that contain themselves", () => {
		const loop: Record<string, unknown> = {};
		loop.self = loop;
		const twice = [{ a: 1 }];
		expect(toJson([loop, twice, twice], never, { what: "x" })).toBe(
			'[{"self":cycle},[{"a":1}],[{"a":1}]]',
		);
	});

	test("refuses data nested too deeply, and JSON longer than maxLength", () => {
		let deep: unknown = 1;
		for (let i = 0; i < 2000; i++) deep = [deep];
		expect(() => toJson(deep, never, { what: "x" })).toThrow(KilnIssue);
		const limited = (maxLength: number) => () =>
			toJson(["abcd", "abcd"], never, { what: "x", maxLength });
		expect(limited(20)).not.toThrow();
		expect(limited(10)).toThrow(KilnIssue);
	});
});

describe("toPieces", () => {
	test("decodes the entities the escapers write, and keeps tags and other entities", () => {
		expect(
			toPieces(new Markup('<b class="x">a &amp; b&nbsp;&#60;</b>', "html")),
		).toEqual([
			new Kept('<b class="x">'),
			"a & b",
			new Kept("&nbsp;"),
			"<",
			new Kept("</b>"),
		]);
	});

	test("keeps a script or style element's content with its start tag, to the end tag or the end", () => {
		expect(
			toPieces(
				new Markup("<SCRIPT>a <b && c</SCRIPT >&amp;<style>d > e", "html"),
			),
		).toEqual([
			new Kept("<SCRIPT>a <b && c"),
			new Kept("</SCRIPT >"),
			"&",
			new Kept("<style>d > e"),
		]);
	});

	test("decodes the escape sequences of other strategies", () => {
		expect(toPieces(new Markup(String.raw`a\u0020b`, "js"))).toEqual(["a b"]);
		expect(toPieces(new Markup(String.raw`a\20 b`, "css"))).toEqual(["a b"]);
		expect(toPieces(new Markup("a%20%C3%A9", "url"))).toEqual(["a é"]);
	});
});
