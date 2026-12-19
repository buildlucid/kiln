import * as fc from "fast-check";
import { describe, expect, test, vi } from "vite-plus/test";
import {
	createKiln,
	deferIslands,
	type KilnCache,
	memoryCache,
	memoryLoader,
	safe,
	streamIslands,
	withRender,
} from "../../src/index.js";
import {
	environment,
	errorCode,
	lines,
	readParts,
	render,
	renderError,
	renderStream,
	settle,
} from "../helpers.js";

/** A store that records what it saves. */
const recording = () => {
	const saved = new Map<string, { value: string; seconds: number | null }>();
	const cache: KilnCache = {
		get: ({ key }) => saved.get(key)?.value ?? null,
		set: ({ key, value, seconds }) => {
			saved.set(key, { value, seconds });
		},
	};
	return { cache, saved };
};

describe("cache", () => {
	test("renders its content every time without a store", async () => {
		const template = '{% cache "a" %}{{ n }}{% endcache %}';
		expect(await render(template, { context: { n: 1 } })).toBe("1");
		expect(await render(template, { context: { n: 2 } })).toBe("2");
	});

	test("reuses the saved copy for the same key", async () => {
		const cache = memoryCache();
		const template = '{% cache "a" %}{{ n }}{% endcache %}';
		expect(await render(template, { cache, context: { n: 1 } })).toBe("1");
		expect(await render(template, { cache, context: { n: 2 } })).toBe("1");
	});

	test("renders again when the key changes", async () => {
		const cache = memoryCache();
		const template = '{% cache ["post", version] %}{{ version }}{% endcache %}';
		expect(await render(template, { cache, context: { version: 1 } })).toBe(
			"1",
		);
		expect(await render(template, { cache, context: { version: 2 } })).toBe(
			"2",
		);
	});

	test("adds the template, a hash of its content, locale and time zone to the key, and passes for", async () => {
		const { cache, saved } = recording();
		await render('{% cache ["post", 1, true, null] for 600 %}x{% endcache %}', {
			cache,
		});
		await render('{% cache "post" %}y{% endcache %}', {
			cache,
			locale: "de",
			timeZone: "Europe/Berlin",
		});
		const [first, second] = [...saved];
		expect(first?.[0]).toMatch(
			/^""\|index\.kiln\|\w+\|en\|UTC\|\["post",1,true,null\]$/,
		);
		expect(first?.[1].seconds).toBe(600);
		expect(second?.[0]).toMatch(
			/^""\|index\.kiln\|\w+\|de\|Europe\/Berlin\|\["post"\]$/,
		);
		expect(second?.[1].seconds).toBeNull();
	});

	test("editing the content gives the tag new keys", async () => {
		const cache = memoryCache();
		expect(await render('{% cache "a" %}old{% endcache %}', { cache })).toBe(
			"old",
		);
		expect(await render('{% cache "a" %}new{% endcache %}', { cache })).toBe(
			"new",
		);
	});

	test("a deployment namespace separates saved output when an included template changes", async () => {
		const cache = memoryCache();
		const template = '{% cache "footer" %}{% include "footer" %}{% endcache %}';
		expect(
			await render(template, {
				cache,
				cacheNamespace: "site:build-1",
				templates: { footer: "old" },
			}),
		).toBe("old");
		expect(
			await render(template, {
				cache,
				cacheNamespace: "site:build-1",
				templates: { footer: "new" },
			}),
		).toBe("old");
		expect(
			await render(template, {
				cache,
				cacheNamespace: "site:build-2",
				templates: { footer: "new" },
			}),
		).toBe("new");
	});

	// Delimiters inside a namespace must never turn it into another key's prefix.
	test("namespaces are encoded as whole strings", async () => {
		const { cache, saved } = recording();
		await render('{% cache "a" %}x{% endcache %}', {
			cache,
			cacheNamespace: 'a|"b',
		});
		expect([...saved.keys()][0]?.startsWith(JSON.stringify('a|"b') + "|")).toBe(
			true,
		);
	});

	test("tags in one template with the same key share copies only when their content is the same", async () => {
		const cache = memoryCache();
		const template =
			'{% cache "a" %}1{% endcache %}{% cache "a" %}2{% endcache %}{% cache "a" %}1{% endcache %}';
		expect(await render(template, { cache })).toBe("121");
	});

	test("dates in a key are written as ISO 8601", async () => {
		const { cache, saved } = recording();
		await render("{% cache at %}x{% endcache %}", {
			cache,
			context: { at: new Date(Date.UTC(2026, 9, 15)) },
		});
		expect([...saved.keys()][0]).toContain("2026-10-15T00:00:00.000Z");
	});

	test("keeps typed keys separate from their text and rejects non-finite numbers", async () => {
		const cache = memoryCache();
		const template = '{% cache ["a", key] %}{{ value }}{% endcache %}';
		const date = new Date(0);
		const keys = [
			date,
			date.toISOString(),
			safe("a"),
			safe("a", "js"),
			"a",
			0,
			-0,
			null,
		];
		for (const [value, key] of keys.entries()) {
			expect(await render(template, { cache, context: { key, value } })).toBe(
				String(value),
			);
		}
		for (const key of [Infinity, -Infinity, NaN]) {
			expect(await errorCode(template, { cache, context: { key } })).toBe(
				"invalid-argument",
			);
		}
	});

	test("works with a store that returns promises", async () => {
		const saved = new Map<string, string>();
		const cache: KilnCache = {
			get: async ({ key }) => saved.get(key),
			set: async ({ key, value }) => {
				saved.set(key, value);
			},
		};
		const template = '{% cache "a" %}{{ n }}{% endcache %}';
		expect(await render(template, { cache, context: { n: 1 } })).toBe("1");
		expect(await render(template, { cache, context: { n: 2 } })).toBe("1");
	});

	test("shares concurrent reads and writes and replays each addition in order", async () => {
		const { cache, saved } = recording();
		const get = vi.fn(async (entry: Parameters<KilnCache["get"]>[0]) =>
			cache.get(entry),
		);
		const set = vi.fn(async (entry: Parameters<KilnCache["set"]>[0]) =>
			cache.set(entry),
		);
		const badge = vi.fn(async (id: number) => id);
		const template =
			'{% outlet "head" %}|{% for id in [1,2,1,2] %}{% cache id %}{% add to "head" %}{{ id }}{% endadd %}{{ badge(id) }}{% endcache %}{% endfor %}';
		const options = { cache: { get, set }, functions: { badge } };
		expect(await render(template, options)).toBe("1212|1212");
		expect(saved.size).toBe(2);
		expect(get).toHaveBeenCalledTimes(2);
		expect(await render(template, options)).toBe("1212|1212");
		expect(get).toHaveBeenCalledTimes(4);
		expect(set).toHaveBeenCalledTimes(2);
		expect(badge).toHaveBeenCalledTimes(2);
	});

	test("an earlier section never waits for a later one that needs its once additions", async () => {
		const template =
			'{% outlet "head" %}{% for id in [1,2] %}{% cache key(id) %}{% add to "head" once %}ok{% endadd %}x{% endcache %}{% endfor %}';
		expect(
			await render(template, {
				cache: memoryCache(),
				functions: {
					key: (id: number) => (id === 1 ? Promise.resolve("k") : "k"),
				},
			}),
		).toBe("okxx");
	});

	test.each(["lookup", "body"])(
		"an abort during the %s prevents a later write",
		async (stage) => {
			const controller = new AbortController();
			const started = Promise.withResolvers<void>();
			const pending = Promise.withResolvers<null>();
			const wait = () => {
				started.resolve();
				return pending.promise;
			};
			const set = vi.fn();
			const result = render(
				stage === "lookup"
					? '{% cache "k" %}text{% endcache %}'
					: '{% cache "k" %}{{ wait() }}{% endcache %}',
				{
					cache: { get: stage === "lookup" ? wait : () => null, set },
					functions: { wait },
					signal: controller.signal,
				},
			);
			await started.promise;
			controller.abort();
			await expect(result).rejects.toMatchObject({ code: "aborted" });
			pending.resolve(null);
			await settle();
			expect(set).not.toHaveBeenCalled();
		},
	);

	test("a failing time leaves no unhandled rejection from its key", async () => {
		const functions = {
			key: () => Promise.reject(new Error("key")),
			time: () => {
				throw new Error("time");
			},
		};
		const template = "{% cache key() for time() %}x{% endcache %}";
		expect(await errorCode(template, { cache: memoryCache(), functions })).toBe(
			"host-error",
		);
		await settle();
	});

	test.each([
		["get", "sync"],
		["get", "async"],
		["set", "sync"],
		["set", "async"],
	])("a failing store's %s (%s) is a located error", async (method, kind) => {
		const cause = new Error("down");
		const fail = () => {
			if (kind === "async") return Promise.reject(cause);
			throw cause;
		};
		const cache: KilnCache = {
			get: method === "get" ? fail : () => null,
			set: method === "set" ? fail : () => {},
		};
		const error = await renderError('{% cache "a" %}x{% endcache %}', {
			cache,
		});
		expect(error).toMatchObject({
			code: "host-error",
			message: expect.stringContaining("The cache store threw an error: down"),
			line: 1,
			cause,
		});
	});

	test("a value Kiln didn't make is treated as missing", async () => {
		const cache: KilnCache = { get: () => "<p>old</p>", set: () => {} };
		expect(await render('{% cache "a" %}new{% endcache %}', { cache })).toBe(
			"new",
		);
	});

	test("a saved copy keeps the indentation it was rendered with", async () => {
		const cache = memoryCache();
		const template = lines(
			"<ul>",
			'	{% cache "list" %}',
			"		{% for item in items %}",
			"			<li>{{ item }}</li>",
			"		{% endfor %}",
			"	{% endcache %}",
			"</ul>",
		);
		const options = { cache, context: { items: ["a", "b"] } };
		const first = await render(template, options);
		expect(first).toBe(lines("<ul>", "	<li>a</li>", "	<li>b</li>", "</ul>"));
		expect(await render(template, options)).toBe(first);
	});

	test("saves what the section adds to outlets, and adds it again", async () => {
		const cache = memoryCache();
		const templates = {
			card: '{% add to "head" once %}<link>{% endadd %}<p>{{ n }}</p>',
		};
		const template =
			'<head>{% outlet "head" %}</head>{% cache "cards" %}{% include "card" with { n } %}{% include "card" with { n } %}{% endcache %}';
		const first = await render(template, {
			cache,
			templates,
			context: { n: 1 },
		});
		expect(first).toBe("<head><link></head><p>1</p><p>1</p>");
		expect(
			await render(template, { cache, templates, context: { n: 2 } }),
		).toBe(first);
	});

	test("ignores copies from before sections isolated their once additions", async () => {
		const old = JSON.stringify({
			v: 3,
			html: "old",
			add: [],
			isl: [],
			scr: false,
			tag: [],
		});
		const cache = { get: () => old, set: vi.fn() };
		expect(await render('{% cache "k" %}fresh{% endcache %}', { cache })).toBe(
			"fresh",
		);
		expect(cache.set).toHaveBeenCalledOnce();
	});

	test("variables set inside stay inside", async () => {
		const template =
			'{% set x = "out" %}{% cache "a" %}{% set x = "in" %}{{ x }}{% endcache %}{{ x }}';
		expect(await render(template, { cache: memoryCache() })).toBe("inout");
	});

	test("variables set by blocks and fills inside stay inside", async () => {
		const templates = {
			base: '{% set n = 0 %}{% cache "a" %}{% block b %}{% endblock %}{% endcache %}|{{ n }}',
			child:
				'{% extends "base" %}{% block b %}{% set n = 1 %}{{ n }}{% endblock %}',
			called:
				'{% set n = 0 %}{% cache "b" %}{{ block("b") }}{% endcache %}|{{ n }}{% if false %}{% block b %}{% set n = 1 %}{{ n }}{% endblock %}{% endif %}',
			box: '{% cache "c" %}{% slot %}{% endslot %}{% endcache %}',
			filled:
				'{% set n = 0 %}{% component "box" %}{% set n = 1 %}{{ n }}{% endcomponent %}|{{ n }}',
		};
		const cache = memoryCache();
		for (const name of ["child", "called", "filled"]) {
			const template = `{% include "${name}" %}`;
			expect(await render(template, { cache, templates })).toBe("1|0");
			expect(await render(template, { cache, templates })).toBe("1|0");
		}
	});

	test("globals still can't be set inside", async () => {
		expect(
			await errorCode('{% cache "a" %}{% set site = 1 %}{% endcache %}', {
				globals: { site: 0 },
			}),
		).toBe("assign-global");
	});

	test("saves nothing when the content fails", async () => {
		const set = vi.fn();
		const cache: KilnCache = { get: () => null, set };
		expect(
			await errorCode('{% cache "a" %}{{ missing }}{% endcache %}', { cache }),
		).toBe("undefined-variable");
		expect(set).not.toHaveBeenCalled();
	});

	test("a key must be made of strings, numbers, booleans, dates and null", async () => {
		expect(await errorCode("{% cache { a: 1 } %}{% endcache %}")).toBe(
			"type-error",
		);
		expect(await errorCode('{% cache ["a", [1]] %}{% endcache %}')).toBe(
			"type-error",
		);
	});

	test("for must be a number of seconds above 0", async () => {
		expect(await errorCode('{% cache "a" for 0 %}{% endcache %}')).toBe(
			"invalid-argument",
		);
		expect(await errorCode('{% cache "a" for "1h" %}{% endcache %}')).toBe(
			"invalid-argument",
		);
	});

	test("needs a key and an endcache", async () => {
		expect(await errorCode("{% cache %}{% endcache %}")).toBe(
			"unexpected-token",
		);
		expect(await errorCode('{% cache "a" %}')).toBe("unclosed-block");
	});
});

describe("cache tags", () => {
	test("shares pending copies and replays only the sections left after clearing a tag", async () => {
		const template =
			'{% outlet "head" %}|{% for id in ids %}{% cache id %}' +
			'{% set v = badge(id, version) %}{% add to "head" once %}{{ v }}{% endadd %}' +
			"{{ v }};{% endcache %}{% endfor %}";
		const badge = withRender((info, id: number, version: string) => {
			info.tagCache(String(id));
			return version + id;
		});

		await fc.assert(
			fc.property(
				fc.array(fc.nat(3), { maxLength: 8 }),
				fc.scheduler(),
				async (keys, scheduler) => {
					const store = memoryCache();
					let writes = 0;
					const kiln = await environment(template, {
						functions: { badge },
						cache: {
							get: (entry) =>
								scheduler.schedule(Promise.resolve(store.get(entry)), "get"),
							set: async (entry) => {
								await scheduler.schedule(Promise.resolve(), "set");
								writes++;
								store.set(entry);
							},
						},
					});
					const run = (ids: number[], version: string) =>
						scheduler.waitFor(kiln.render("index", { ids, version }));

					// Repeat 0 and make 1 supply the once addition from its saved copy on the next page.
					const ids = [0, ...keys, 0, 1];
					expect(await run(ids, "a")).toBe(`a0|a${ids.join(";a")};`);
					expect(writes).toBe(new Set(ids).size);

					store.clear({ tags: ["0"] });
					const reversed = ids.toReversed();
					const values = reversed.map((id) => (id === 0 ? "b0" : `a${id}`));
					expect(await run(reversed, "b")).toBe(`a1|${values.join(";")};`);
					expect(writes).toBe(new Set(ids).size + 1);
				},
			),
			{ numRuns: 50 },
		);
	});

	/** A function that tags the section it runs in with its collection, as a host's data function would. */
	const functions = {
		documents: withRender((render, collection: string) => {
			render.tagCache(`collection:${collection}`);
			return collection;
		}),
	};

	/** A store that records each section's tags, by the key the template gave. */
	const tagged = () => {
		const values = new Map<string, string>();
		const tags = new Map<string, string[]>();
		const cache: KilnCache = {
			get: ({ key }) => values.get(key) ?? null,
			set: ({ key, value, tags: saved }) => {
				values.set(key, value);
				tags.set(key.slice(key.lastIndexOf("|") + 1), saved);
			},
		};
		return { cache, tags };
	};

	test("passes a section's tags to the store, sorted and once each", async () => {
		const { cache, tags } = tagged();
		const output = await render(
			'{% cache "a" %}{{ documents("pages") }}{{ documents("menus") }}{% include "part" %}{{ documents("pages") }}{% endcache %}{{ documents("posts") }}',
			{ cache, functions, templates: { part: '{{ documents("blocks") }}' } },
		);
		expect(output).toBe("pagesmenusblockspagesposts");
		expect(tags.get('["a"]')).toEqual([
			"collection:blocks",
			"collection:menus",
			"collection:pages",
		]);
	});

	test("gives the store the render's state, so it can read and save per request", async () => {
		type SiteState = { request: string };
		const seen: string[] = [];
		const kiln = createKiln<SiteState>({
			loader: memoryLoader({ index: '{% cache "a" %}x{% endcache %}' }),
			cache: {
				get: ({ state }) => {
					seen.push(`get:${state.request}`);
					return null;
				},
				set: ({ state }) => {
					seen.push(`set:${state.request}`);
				},
			},
		});
		await kiln.render("index", {}, { state: { request: "1" } });
		await kiln.render("index", {}, { state: { request: "2" } });
		expect(seen).toEqual(["get:1", "set:1", "get:2", "set:2"]);
	});

	test("gives a section the tags of sections inside it, rendered or saved", async () => {
		const { cache, tags } = tagged();
		const template =
			'{% cache ["outer", v] %}{% cache "inner" %}{{ documents("pages") }}{% endcache %}{{ documents("menus") }}{% endcache %}';
		await render(template, { cache, functions, context: { v: 1 } });
		expect(tags.get('["inner"]')).toEqual(["collection:pages"]);
		expect(tags.get('["outer",1]')).toEqual([
			"collection:menus",
			"collection:pages",
		]);
		// The inner section comes from the store this time, and still tags the outer one.
		await render(template, { cache, functions, context: { v: 2 } });
		expect(tags.get('["outer",2]')).toEqual([
			"collection:menus",
			"collection:pages",
		]);
	});

	test("keeps the tags of sections that render at the same time apart", async () => {
		const { cache, tags } = tagged();
		const slow = withRender(async (render, collection: string, ms: number) => {
			render.tagCache(`collection:${collection}`);
			await new Promise((resolve) => setTimeout(resolve, ms));
			render.tagCache(`late:${collection}`);
			return collection;
		});
		const output = await render(
			'{% cache "a" %}{{ slow("pages", 20) }}{% endcache %}{% cache "b" %}{{ slow("menus", 1) }}{% endcache %}',
			{ cache, functions: { slow } },
		);
		expect(output).toBe("pagesmenus");
		expect(tags.get('["a"]')).toEqual(["collection:pages", "late:pages"]);
		expect(tags.get('["b"]')).toEqual(["collection:menus", "late:menus"]);
	});

	test("memoryCache clears the copies with a tag", async () => {
		const cache = memoryCache();
		const template =
			'{% cache "a" %}{{ documents("pages") }}{{ n }}{% endcache %}';
		const run = (n: number) =>
			render(template, { cache, functions, context: { n } });
		expect(await run(1)).toBe("pages1");
		cache.clear({ tags: ["collection:menus"] });
		expect(await run(2)).toBe("pages1");
		cache.clear({ tags: ["collection:pages"] });
		expect(await run(3)).toBe("pages3");
	});

	test("tags must be strings", async () => {
		const tagNumber = withRender((render) => {
			render.tagCache(1 as unknown as string);
			return "";
		});
		expect(
			await errorCode('{% cache "a" %}{{ tagNumber() }}{% endcache %}', {
				cache: memoryCache(),
				functions: { tagNumber },
			}),
		).toBe("host-error");
	});
});

describe("noStore", () => {
	const privateValue = withRender(async (render, value: string) => {
		await Promise.resolve();
		render.noStore();
		return value;
	});

	test("renders a private section and its parents again while reusing its sibling", async () => {
		const { cache, saved } = recording();
		const run = (value: string) =>
			render(
				'{% cache "outer" %}{% cache "inner" %}{% include "part" with { value } %}{% endcache %}/{% cache "public" %}{{ value }}{% endcache %}{% endcache %}',
				{
					cache,
					templates: { part: "{{ privateValue(value) }}" },
					functions: { privateValue },
					context: { value },
				},
			);
		expect(await run("first")).toBe("first/first");
		expect(await run("second")).toBe("second/first");
		expect(saved.size).toBe(1);
	});

	test("concurrent sections with the same key keep private results separate", async () => {
		const set = vi.fn();
		expect(
			await render(
				'{% for value in ["A", "B", "C"] %}{% cache "k" %}{{ privateValue(value) }}{% endcache %}{% endfor %}',
				{
					cache: { get: async () => null, set },
					functions: { privateValue },
				},
			),
		).toBe("ABC");
		expect(set).not.toHaveBeenCalled();
	});

	test("a sibling never saves an earlier private once addition", async () => {
		const { cache, saved } = recording();
		const templates = {
			card: '{% add to "head" once %}{{ privateValue(value) }}{% endadd %}',
		};
		const run = (value: string, first: boolean) =>
			render(
				'{% outlet "head" %}{% if first %}{% cache "one" %}{% include "card" with { value } %}{% endcache %}{% endif %}{% cache "two" %}{% include "card" with { value } %}{% endcache %}',
				{
					cache,
					templates,
					functions: { privateValue },
					context: { value, first },
				},
			);
		expect(await run("Alice", true)).toBe("Alice");
		expect(await run("Bob", false)).toBe("Bob");
		expect(saved.size).toBe(0);
	});

	test("does nothing outside a cached section", async () => {
		const cache = memoryCache();
		const run = (value: string) =>
			render(
				'{{ privateValue(value) }}/{% cache "public" %}{{ value }}{% endcache %}',
				{
					cache,
					functions: { privateValue },
					context: { value },
				},
			);
		expect(await run("first")).toBe("first/first");
		expect(await run("second")).toBe("second/first");
	});
});

describe("cached", () => {
	/** Says whether it runs inside a cached section, as a function reading request data would check. */
	const where = withRender((render) => (render.cached ? "saved" : "live"));
	const functions = { where };

	test("tells functions whether they run inside a cached section, with or without a store", async () => {
		const template =
			'{{ where() }} {% cache "a" %}{{ where() }} {% include "part" %}{% endcache %} {{ where() }}';
		const templates = { part: "{{ where() }}" };
		expect(await render(template, { functions, templates })).toBe(
			"live saved saved live",
		);
		expect(
			await render(template, { functions, templates, cache: memoryCache() }),
		).toBe("live saved saved live");
	});

	test.each(["tag", "host"])(
		"saves a %s once addition from the section's own render",
		async (kind) => {
			const cache = memoryCache();
			const note = withRender((info) => {
				info.addTo("head", info.cached ? "saved" : "live", { once: "note" });
				return "";
			});
			const card =
				kind === "tag"
					? '{% add to "head" once %}{{ where() }}{% endadd %}'
					: "{{ note() }}";
			const run = (first: boolean) =>
				render(
					'{% outlet "head" %}{% if first %}{% include "card" %}{% endif %}{% cache "two" %}{% include "card" %}{% endcache %}',
					{
						cache,
						templates: { card },
						functions: { note, where },
						context: { first },
					},
				);
			expect(await run(true)).toBe("live");
			expect(await run(false)).toBe("saved");
		},
	);

	test("is true in islands that render in place inside a cached section, but not in deferred ones", async () => {
		const template =
			'{% cache "a" %}{% island "part" %}…{% endisland %}{% endcache %}';
		const templates = { part: "{{ where() }}" };
		const parts = await readParts(
			await renderStream(template, {
				functions,
				templates,
				cache: memoryCache(),
				islands: streamIslands(),
			}),
		);
		expect(parts.join("")).toBe("saved");

		const islands = deferIslands({ url: "/i/" });
		const kiln = createKiln({
			loader: memoryLoader({ ...templates, index: template }),
			functions,
			cache: memoryCache(),
		});
		await kiln.render("index", {}, { islands });
		const [entry] = Object.values(islands.manifest);
		if (!entry) throw new Error("Expected an island");
		expect(await kiln.render(entry.template, entry.props)).toBe("live");
	});
});
