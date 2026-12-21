/** Data and host functions for the CMS site benchmark, `site.ts`: the documents a CMS returns, made once. */
import type { RenderInfo } from "@lucidkiln/core";

/** The package, or another build of it to compare. Markup from one build means nothing to another. */
export type Core = typeof import("@lucidkiln/core");

const WORDS =
	"kiln template render layout block async data fast safe component slot macro filter escape markup page site post".split(
		" ",
	);
const text = (seed: number, count: number) => {
	const words = Array.from(
		{ length: count },
		(_, index) => WORDS[(seed * 7 + index * 13) % WORDS.length],
	).join(" ");
	return `${words[0]?.toUpperCase()}${words.slice(1)}`;
};
const times = <T>(count: number, make: (index: number) => T): T[] =>
	Array.from({ length: count }, (_, index) => make(index));

const media = (index: number) => ({
	type: "image",
	key: `image-${index}.jpg`,
	url: `/media/image-${index}.jpg?w=800&q=80`,
	src: `/media/image-${index}.jpg?w=800&q=80`,
	alt: `A "kiln" & its door, ${index}`,
	title: index % 2 ? text(index, 4) : null,
	width: 1600,
	height: 900,
	dark: index % 3 ? null : { status: "ready", url: `/media/dark-${index}.jpg` },
});

const paragraph = (index: number) => ({
	type: "paragraph",
	html: `<p>${text(index, 40)} <strong>${text(index + 1, 4)}</strong>.</p>`,
});

const richText = (length: number) => ({
	type: "doc",
	content: times(length, (index) => {
		if (index % 10 === 4) {
			return { type: "media", attrs: { media: media(index) } };
		}
		if (index % 10 === 7) {
			const fields = {
				heading: text(index, 3),
				body: text(index, 20),
				emphasized: index % 20 === 7,
			};
			return {
				type: "embeddedBrick",
				attrs: { brick: { key: "callout", id: index, fields } },
			};
		}
		if (index % 10 === 9) {
			const document = {
				route: { path: `/en/blog/post-${index}` },
				fields: { title: text(index, 5) },
			};
			return { type: "document", attrs: { document } };
		}
		return paragraph(index);
	}),
});

const post = (index: number) => ({
	id: index,
	collection: "blog",
	route: {
		path: `/en/blog/post-${index}`,
		label: `Post ${index}`,
		alternates: {
			en: `/en/blog/post-${index}`,
			fr: `/fr/blog/post-${index}`,
			de: null,
		},
	},
	meta: { createdAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString() },
	fields: {
		title: `${text(index, 5)} & more`,
		excerpt: index % 4 ? text(index, 24) : null,
		author: [
			{ firstName: "Seán", lastName: "O'Brien", username: "sean-obrien" },
		],
		content: null as ReturnType<typeof richText> | null,
	},
});

const posts = times(60, post);
const article = { ...post(3), fields: { ...post(3).fields } };
article.fields.content = richText(80);

const action = (index: number) => ({
	title: `Action ${index}`,
	link: {
		url: `/action-${index}?a=1&b=2`,
		label: index % 2 ? `Read more ${index}` : "",
		target: index % 2 ? "_blank" : null,
	},
});

const brick = (index: number) => {
	const key = (["banner", "intro", "gallery"] as const)[index % 3];
	return {
		id: index,
		key,
		fields:
			key === "gallery"
				? {
						title: text(index, 4),
						media: times(8, media),
						related: posts.slice(0, 6),
						users: times(4, (user) => ({ username: `user-${user}` })),
					}
				: {
						title: text(index, 6),
						fullWidth: index % 2 === 0,
						intro: richText(6),
						actions: times(3, action),
						audio: [],
					},
	};
};

const page = {
	id: 1,
	route: { path: "/en", alternates: { en: "/en", fr: "/fr" } },
	fields: { title: "Fired by hand" },
	bricks: times(12, brick),
};

const options = times(5, (index) => ({
	value: `option-${index}`,
	label: `Option ${index}`,
}));

const form = {
	key: "contact",
	action: "/lucid/forms/contact",
	submitLabel: "Send",
	confirmation: { type: "message", message: "Thanks. We’ll be in touch." },
	fields: [
		["name", "text"],
		["email", "email"],
		["phone", "tel"],
		["budget", "number"],
		["subject", "select"],
		["contact", "radio"],
		["topics", "checkboxes"],
		["message", "textarea"],
		["website", "url"],
		["company", "text"],
	].map(([key, control], index) => ({
		key,
		control,
		label: text(index, 2),
		description: index % 3 ? null : text(index, 8),
		required: index % 2 === 0,
		placeholder: index % 2 ? "Type here" : null,
		default: null,
		rows: null,
		step: null,
		options: ["select", "radio", "checkboxes"].includes(control ?? "")
			? options
			: [],
	})),
};

const menu = {
	fields: {
		items: times(8, (index) => ({
			label: text(index, 2),
			available: index !== 5,
			linkType: index % 2 ? "document" : "link",
			document: [posts[index]],
			link: { url: `/en/section-${index}` },
		})),
	},
};

const settings = {
	fields: {
		siteTitle: "The Kiln’s Field Notes",
		logo: [{ url: "/media/logo.svg" }],
	},
};

const documents: Record<string, unknown> = {
	settings,
	page,
	blog: article,
	form,
};
const lists: Record<string, unknown[]> = { menu: [menu], blog: posts };
const translations: Record<string, string> = {
	"blog.title": "Blog",
	"blog.back": "Back to the blog",
	"blog.intro": "Notes & essays — new each month",
};
const locales = [
	{ code: "en", label: "English" },
	{ code: "fr", label: "Français" },
	{ code: "de", label: "Deutsch" },
];

type Render = RenderInfo<SiteState>;

/** The state a host passes to each render: whether an editor is previewing, and the request's query string. */
export type SiteState = { preview: boolean; query: URLSearchParams };

/**
 * A CMS's functions. Reads resolve at once, so the benchmark times Kiln rather than a database, and most take
 * `RenderInfo`, as functions that depend on the request do.
 */
export const createFunctions = ({ safe, withRender }: Core) => ({
	document: withRender<(render: Render, name: string) => Promise<unknown>>(
		async (_render, name) => documents[name] ?? null,
	),
	documentList: withRender<(render: Render, name: string) => Promise<unknown>>(
		async (_render, name) => ({ items: lists[name] ?? [] }),
	),
	documentPaths: () => [],
	editable: withRender((render: Render, _source: unknown, field?: string) =>
		render.state.preview ? safe(`data-field="${field ?? ""}"`) : "",
	),
	isPreview: withRender((render: Render) => render.state.preview),
	query: withRender((render: Render, name: string) =>
		render.state.query.get(name),
	),
	head: withRender(() => safe("")),
	footer: withRender(() => safe("")),
	translate: withRender(
		(_render: unknown, key: string) => translations[key] ?? key,
	),
	locales: withRender(() => locales),
	richText: (node: { html: string }) => safe(node.html),
	assets: (...names: string[]) =>
		safe(names.map((name) => `<link href="/build/${name}">`).join("\n")),
	asset: (name: string) => `/build/${name}`,
	notFound: () => {
		throw new Error("Not found");
	},
});

const isRecord = (value: unknown) =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export const types = { Brick: isRecord, RichText: isRecord };
