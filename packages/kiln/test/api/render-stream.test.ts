import * as fc from "fast-check";
import { describe, expect, test } from "vite-plus/test";
import {
	createKiln,
	KilnRenderError,
	type Loader,
	memoryCache,
} from "../../src/index.js";
import { page, pageData } from "../generators.js";
import {
	environment,
	lines,
	readParts,
	render,
	renderStream,
	settle,
} from "../helpers.js";

/** A host function that waits until the test calls `resolve`. */
const waiting = () => {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	return { slow: () => promise, resolve, reject };
};

/** Reads the next part a stream sends, as text. */
const next = async (
	reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string | null> => {
	const { done, value } = await reader.read();
	return done ? null : new TextDecoder().decode(value);
};

describe("renderStream", () => {
	test("streamed pages match render even when calls finish in a different order", async () => {
		await fc.assert(
			fc.property(
				page,
				pageData,
				fc.scheduler(),
				async (template, context, scheduler) => {
					const load = scheduler.scheduleFunction(async (text: string) => text);
					const kiln = await environment(template, { functions: { load } });
					const parts = await scheduler.waitFor(
						kiln.renderStream("index", context).then(readParts),
					);
					const html = await scheduler.waitFor(kiln.render("index", context));
					expect(parts.join("")).toBe(html);
				},
			),
			{ numRuns: 50 },
		);
	});

	test("sends the same HTML as render", async () => {
		const template = lines(
			"<head>",
			'	{% outlet "head" %}',
			"</head>",
			"{% flush %}",
			"<body>",
			"	{% for post in posts() %}",
			'		{% add to "end" once %}<script></script>{% endadd %}',
			"		<p>{{ post|upper }}</p>",
			"	{% endfor %}",
			'	{% outlet "end" %}',
			"</body>",
		);
		const options = {
			functions: { posts: async () => ["a", "b"] },
			filters: { upper: async (value: unknown) => String(value).toUpperCase() },
		};
		const parts = await readParts(await renderStream(template, options));
		expect(parts.join("")).toBe(await render(template, options));
	});

	// Long pages are gathered and encoded in pieces, so these cover text that crosses from one piece to the next.
	test("sends a long page whole, wherever its text and outlets fall", async () => {
		const template = lines(
			'{% outlet "head" %}',
			"{% for n in 1..40 %}",
			"	{{ text(n) }}{{ halves[0] }}{{ halves[1] }}",
			'	{% cache "section" ~ n %}<b>{{ n }}: {{ text(n) }}</b>{% endcache %}',
			"	{% if n == 20 %}",
			'		{% add to "head" %}<i>{{ n }}</i>{% endadd %}',
			"		{% flush %}",
			'		{% outlet "middle" %}',
			"	{% endif %}",
			"{% endfor %}",
			'{% add to "middle" %}<u>’</u>{% endadd %}',
		);
		const wait = async (n: number) => {
			if (n % 7 === 0) await settle();
			return `${n % 3 === 0 ? "’" : ""}${"abcdefghi ".repeat(n * 5)}`;
		};
		const options = {
			functions: { text: wait },
			context: { halves: ["\ud83d", "\ude00"] },
		};
		const html = await render(template, options);
		expect(html.length).toBeGreaterThan(80_000);
		const cache = memoryCache();
		for (const stage of ["missing", "saved"]) {
			const parts = await readParts(
				await renderStream(template, { ...options, cache }),
			);
			expect(parts.length, stage).toBeGreaterThan(1);
			expect(parts.join(""), stage).toBe(html);
		}

		const limited = (maxOutputLength: number) =>
			renderStream(template, { ...options, limits: { maxOutputLength } });
		expect((await readParts(await limited(html.length))).join("")).toBe(html);
		await expect(
			limited(html.length - 1).then(readParts),
		).rejects.toMatchObject({ code: "limit-output" });
	});

	test("sends a template that never waits in one part", async () => {
		expect(await readParts(await renderStream("<p>{{ 1 + 1 }}</p>"))).toEqual([
			"<p>2</p>",
		]);
	});

	test("sends what's ready while the render waits", async () => {
		const { slow, resolve } = waiting();
		const stream = await renderStream("<h1>Title</h1>{{ slow() }}<p>end</p>", {
			functions: { slow },
		});
		const reader = stream.getReader();
		expect(await next(reader)).toBe("<h1>Title</h1>");
		resolve("body");
		expect(await next(reader)).toBe("body<p>end</p>");
		expect(await next(reader)).toBeNull();
	});

	test("never splits a character between parts", async () => {
		const { slow, resolve } = waiting();
		const stream = await renderStream("{{ high|raw }}{{ slow()|raw }}", {
			functions: { slow },
			context: { high: "\ud83d" },
		});
		const reader = stream.getReader();
		resolve("\ude00!");
		expect(await next(reader)).toBe("😀!");
		expect(await next(reader)).toBeNull();
	});

	test("rejects when the render fails before anything is sent", async () => {
		const failing = renderStream("{% set page = load() %}<h1>{{ page }}</h1>", {
			functions: {
				load: async () => {
					throw new Error("Not found");
				},
			},
		});
		await expect(failing).rejects.toBeInstanceOf(KilnRenderError);
	});

	test("holds blank output until the page has content, so a page can still fail", async () => {
		const template =
			"{% export paths = [] %}\n\n{% set page = load() %}{{ page }}";
		const load = async (page: () => string) => {
			await settle();
			return page();
		};
		await expect(
			renderStream(template, {
				functions: {
					load: () =>
						load(() => {
							throw new Error("Not found");
						}),
				},
			}),
		).rejects.toBeInstanceOf(KilnRenderError);

		for (const page of ["<h1></h1>", ""]) {
			const options = { functions: { load: () => load(() => page) } };
			const parts = await readParts(await renderStream(template, options));
			expect(parts.join("")).toBe(await render(template, options));
		}
	});

	test("errors the stream when the render fails after a part is sent", async () => {
		const { slow, reject } = waiting();
		const stream = await renderStream("<h1>Title</h1>{{ slow() }}", {
			functions: { slow },
		});
		const reader = stream.getReader();
		expect(await next(reader)).toBe("<h1>Title</h1>");
		reject(new Error("Timed out"));
		await expect(reader.read()).rejects.toBeInstanceOf(KilnRenderError);
	});

	test("holds back output from an open outlet", async () => {
		const { slow, resolve } = waiting();
		const stream = await renderStream(
			'<head>{% outlet "head" %}</head>{{ slow() }}{% add to "head" %}<link>{% endadd %}',
			{ functions: { slow } },
		);
		const reader = stream.getReader();
		expect(await next(reader)).toBe("<head>");
		resolve("body");
		expect(await next(reader)).toBe("<link></head>body");
	});

	test("sends up to flush once its outlets close", async () => {
		const { slow, resolve } = waiting();
		const stream = await renderStream(
			'{% add to "head" %}<link>{% endadd %}<head>{% outlet "head" %}</head>{% flush %}<body>{{ slow() }}</body>',
			{ functions: { slow } },
		);
		const reader = stream.getReader();
		expect(await next(reader)).toBe("<head><link></head>");
		expect(await next(reader)).toBe("<body>");
		resolve("text");
		expect(await next(reader)).toBe("text</body>");
	});

	test("sends while waiting for the loader", async () => {
		const { promise, resolve } = Promise.withResolvers<string>();
		const loader: Loader = {
			load: (name) =>
				name === "page.kiln" ? '<h1></h1>{% include "late" %}' : promise,
		};
		const reader = (
			await createKiln({ loader }).renderStream("page")
		).getReader();
		expect(await next(reader)).toBe("<h1></h1>");
		resolve("<p>late</p>");
		expect(await next(reader)).toBe("<p>late</p>");
	});

	test("sends while waiting for the cache store", async () => {
		const { promise, resolve } = Promise.withResolvers<string | null>();
		const stream = await renderStream(
			'<h1></h1>{% cache "k" %}<p>fresh</p>{% endcache %}',
			{ cache: { get: () => promise, set: () => {} } },
		);
		const reader = stream.getReader();
		expect(await next(reader)).toBe("<h1></h1>");
		resolve(null);
		expect(await next(reader)).toBe("<p>fresh</p>");
	});

	test("sends the ready part of nested cache misses while their bodies wait", async () => {
		const { slow, resolve } = waiting();
		const stream = await renderStream(
			'a{% cache "one" %}b{% cache "two" %}c{{ slow() }}e{% endcache %}f{% endcache %}g',
			{
				cache: { get: () => null, set: () => {} },
				functions: { slow },
			},
		);
		const reader = stream.getReader();
		expect(await next(reader)).toBe("abc");
		resolve("d");
		expect(await next(reader)).toBe("defg");
		expect(await next(reader)).toBeNull();
	});

	test("counts the whole page against maxOutputLength", async () => {
		const failing = renderStream(
			'{% add to "a" %}0123456789{% endadd %}{% outlet "a" %}',
			{ limits: { maxOutputLength: 5 } },
		);
		await expect(failing).rejects.toMatchObject({ code: "limit-output" });
	});

	test("errors the stream as soon as the render is aborted, even while it waits", async () => {
		const controller = new AbortController();
		const stream = await renderStream("<h1></h1>{{ never() }}", {
			functions: { never: () => new Promise(() => {}) },
			signal: controller.signal,
		});
		const reader = stream.getReader();
		expect(await next(reader)).toBe("<h1></h1>");
		controller.abort();
		await expect(reader.read()).rejects.toMatchObject({ code: "aborted" });
	});

	test("finishes the render after the stream is cancelled", async () => {
		const { slow, resolve } = waiting();
		let finished = false;
		const stream = await renderStream("<h1></h1>{{ slow() }}{{ done() }}", {
			functions: {
				slow,
				done: () => {
					finished = true;
					return "";
				},
			},
		});
		await stream.cancel();
		resolve("");
		await settle();
		expect(finished).toBe(true);
	});
});
