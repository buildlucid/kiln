/**
 * Benchmarks Kiln on a CMS-driven site: the way a host such as a CMS plugin uses it, rather than against other
 * engines. Templates come from source or precompiled, most functions take `RenderInfo`, reads are async, and pages
 * stream with a flush, outlets and islands. Nothing is written; compare runs of two builds.
 *
 * node src/site.ts                          time every case with the workspace's build
 * node src/site.ts --build ../kiln-old/dist  time another build of @lucidkiln/core, such as an earlier commit's
 * node src/site.ts --case page               time only cases whose name includes "page"
 * node src/site.ts --json                    print the results as JSON
 */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { PrecompiledTemplate } from "@lucidkiln/core";
import { readTemplates } from "./engine.ts";
import {
	type Core,
	createFunctions,
	type SiteState,
	types,
} from "./site-data.ts";

const { values: args } = parseArgs({
	options: {
		build: { type: "string" },
		case: { type: "string" },
		json: { type: "boolean", default: false },
		html: { type: "boolean", default: false },
	},
});

const core = (await import(
	args.build
		? pathToFileURL(resolve(args.build, "index.js")).href
		: "@lucidkiln/core"
)) as Core;

const sources = await readTemplates(join(import.meta.dirname, "..", "site"));

type Templates = Record<string, string | PrecompiledTemplate>;

/** An environment as a CMS makes one. A host may make several over one loader, such as one with a cache and one without. */
const createSite = (loader: ReturnType<Core["memoryLoader"]>, cache = true) =>
	core.createKiln<SiteState>({
		loader,
		cache: cache ? core.memoryCache() : undefined,
		cacheNamespace: "build-1",
		globals: { locale: "en" },
		functions: createFunctions(core),
		types,
	});
type Site = ReturnType<typeof createSite>;

const precompile = async (): Promise<Templates> => {
	const site = createSite(core.memoryLoader(sources));
	return Object.fromEntries(
		await Promise.all(
			Object.keys(sources).map(async (name) => {
				const code = await site.precompile(name);
				const module = (await import(
					`data:text/javascript,${encodeURIComponent(code)}`
				)) as { default: PrecompiledTemplate };
				return [name, module.default] as const;
			}),
		),
	);
};

const pages = {
	"pages/page": "/en",
	"pages/post": "/en/blog/post-3",
	"pages/listing": "/en/blog",
	"pages/contact": "/en/contact",
	"pages/islands": "/en/islands",
};
type Page = keyof typeof pages;

const signal = new AbortController().signal;
const request = (page: Page) =>
	[
		page,
		{ route: { path: pages[page], params: { locale: "en" } } },
		{
			state: { preview: false, query: new URLSearchParams() },
			locale: "en",
			globals: { locale: "en" },
			signal,
		},
	] as const;

const encoder = new TextEncoder();

/** Renders a page as a server that streams each request would, and returns the parts it sends. */
const stream = async (site: Site, page: Page) => {
	const [name, data, options] = request(page);
	const body = await site.renderStream(name, data, {
		...options,
		islands: core.streamIslands(),
	});
	const parts: Uint8Array[] = [];
	const reader = body.getReader();
	for (let part = await reader.read(); !part.done; part = await reader.read()) {
		parts.push(part.value);
	}
	return parts;
};

/** Renders a page to store and serve again, as bytes, with its islands left for later requests. */
const store = async (site: Site, page: Page) => {
	const [name, data, options] = request(page);
	const html = await site.render(name, data, {
		...options,
		islands: core.deferIslands({ url: "/_islands/", query: true }),
	});
	return [encoder.encode(html)];
};

/** A server starting: one environment reads every page's exports, then another renders the first request. */
const start = async (templates: Templates) => {
	const loader = core.memoryLoader(templates);
	const fresh = createSite(loader, false);
	for (const page of Object.keys(pages)) await fresh.analyze(page);
	return stream(createSite(loader), "pages/page");
};

const builds: Record<string, Templates> = {
	source: sources,
	precompiled: await precompile(),
};
const cases: { name: string; run: () => Promise<Uint8Array[]> }[] = [];
for (const [build, templates] of Object.entries(builds)) {
	const site = createSite(core.memoryLoader(templates));
	for (const page of Object.keys(pages) as Page[]) {
		const name = page.slice("pages/".length);
		cases.push(
			{ name: `${build} ${name} stream`, run: () => stream(site, page) },
			{ name: `${build} ${name} store`, run: () => store(site, page) },
		);
	}
	cases.push({ name: `${build} start`, run: () => start(templates) });
}

const WARMUP_MS = 250;
const ROUND_MS = 60;
const ROUNDS = 7;

/** Mean microseconds per run in the fastest of several rounds, so other work on the machine counts for less. */
const time = async (run: () => Promise<unknown>) => {
	const round = async (ms: number) => {
		const from = performance.now();
		let runs = 0;
		let elapsed = 0;
		do {
			await run();
			runs++;
			elapsed = performance.now() - from;
		} while (elapsed < ms);
		return (elapsed / runs) * 1000;
	};
	await round(WARMUP_MS);
	let best = Infinity;
	for (let i = 0; i < ROUNDS; i++) best = Math.min(best, await round(ROUND_MS));
	return best;
};

const results: Record<string, number> = {};
for (const { name, run } of cases) {
	if (args.case && !name.includes(args.case)) continue;
	if (args.html) {
		const html = Buffer.concat(await run()).toString();
		console.log(`\n=== ${name}\n${html}`);
		continue;
	}
	results[name] = await time(run);
	if (!args.json) {
		console.log(
			`${name.padEnd(32)}${results[name].toFixed(1).padStart(10)} µs`,
		);
	}
}
if (args.json) console.log(JSON.stringify(results));
