import type { Span } from "../source.js";
import { atFront, branchOutput, isRoot, joinOutput } from "./ahead.js";
import {
	ISLAND_SCRIPT,
	type IslandEntry,
	type JsonValue,
	recordIsland,
} from "./islands.js";
import { type Addition, additionsIn, recordAddition } from "./outlets.js";
import { after, fail, locating, write } from "./render.js";
import { sectionScope } from "./scope.js";
import {
	type Behind,
	type Out,
	type Run,
	type Scope,
	type Section,
	type Stmt,
	endCapture,
	startCapture,
} from "./types.js";
import { isPlainObject } from "./values.js";

/*
 * The value the `cache` tag gives a store to save. It is Kiln's own string, so what a saved copy holds can change
 * without stores changing: the HTML, what the section added to outlets, the islands it deferred, and whether it holds
 * the `<kiln-island>` script. A value from another version of the format reads as missing, so the section renders
 * again and the copy is replaced.
 */

const VERSION = 4;

/** A deferred island a saved copy holds. Its locale and time zone are the render's, which the copy's key includes. */
type SavedIsland = Pick<IslandEntry, "template" | "props">;

export type Saved = {
	html: string;
	additions: Addition[];
	islands: SavedIsland[];
	/** Offset of the script Kiln inserted, if this section supplied it. */
	islandScript: number | null;
	/** The section's tags, which a section around it gets when it uses this copy. */
	tags: string[];
};

/** Makes the value a store saves. */
export const packSaved = ({
	html,
	additions,
	islands,
	islandScript,
	tags,
}: Saved): string =>
	JSON.stringify({
		v: VERSION,
		html,
		add: additions.map((addition) => [
			addition.outlet,
			addition.html,
			addition.once,
		]),
		isl: islands.map((island) => [island.template, island.props]),
		scr: islandScript,
		tag: tags,
	});

/** Reads a value a store returned, or returns null when it isn't one `packSaved` made. */
export const unpackSaved = (value: string): Saved | null => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const { v, html, add, isl, scr, tag } = parsed as Record<string, unknown>;
	if (
		v !== VERSION ||
		typeof html !== "string" ||
		!Array.isArray(add) ||
		!Array.isArray(isl) ||
		(scr !== null &&
			(typeof scr !== "number" ||
				!Number.isInteger(scr) ||
				scr < 0 ||
				!html.startsWith(ISLAND_SCRIPT, scr))) ||
		!Array.isArray(tag) ||
		tag.some((item) => typeof item !== "string")
	) {
		return null;
	}
	const additions: Addition[] = [];
	for (const item of add) {
		if (!Array.isArray(item)) return null;
		const [outlet, text, once] = item as unknown[];
		if (
			typeof outlet !== "string" ||
			typeof text !== "string" ||
			(once !== null && typeof once !== "string")
		) {
			return null;
		}
		additions.push({ outlet, html: text, once });
	}
	const islands: SavedIsland[] = [];
	for (const item of isl) {
		if (!Array.isArray(item)) return null;
		const [template, props] = item as unknown[];
		if (typeof template !== "string" || !isPlainObject(props)) return null;
		// Parsed JSON holds only JSON values.
		islands.push({ template, props: props as Record<string, JsonValue> });
	}
	return {
		html,
		additions,
		islands,
		islandScript: scr,
		tags: tag as string[],
	};
};

/** A copy being read or built. A private section resolves to null and its output is never shared. */
export type PendingCopies = Map<
	string,
	{
		behind: Behind | null;
		result: Promise<Saved | null>;
	}
>;

/**
 * A section running ahead may have to wait for everything before it, for example at an `add to once`.
 * Only join work whose predecessors are also ours, or the two sections could wait for each other.
 */
const canJoin = (behind: Behind | null, other: Behind | null): boolean => {
	if (!other) return true;
	for (let at = behind; at; at = at.previous) {
		if (at === other) return true;
	}
	return false;
};

const checkAbort = (run: Run, span: Span): void => {
	if (run.state.signal?.aborted)
		throw fail(run, span, "aborted", "Render was aborted");
};

/** Replays each copy in its own place, including its dependencies and additions. */
const replay = (
	run: Run,
	out: Out,
	span: Span,
	saved: Saved,
): void | Promise<void> => {
	const state = run.state;
	const around = run.capture?.section;
	if (around) for (const tag of saved.tags) around.tags.add(tag);
	const emit = (front: boolean) => {
		checkAbort(run, span);
		const islands = state.islands;
		let html = saved.html;
		if (islands?.mode === "defer" && saved.islands.length > 0) {
			const offset = saved.islandScript;
			if (offset !== null && state.islandScript) {
				html =
					html.slice(0, offset) + html.slice(offset + ISLAND_SCRIPT.length);
			} else if (islands.script && !state.islandScript && isRoot(state, out)) {
				state.islandScript = { out, offset: out.s.length + (offset ?? 0) };
				if (offset === null) write(run, out, ISLAND_SCRIPT, span);
			}
			for (const island of saved.islands) {
				recordIsland(run, span, islands, island.template, island.props);
			}
		}
		write(run, out, html, span);
		for (const addition of saved.additions)
			recordAddition(run, span, addition, front);
	};
	if (
		run.capture?.behind &&
		saved.additions.some(
			(addition) =>
				addition.once !== null && !(around ?? state).once?.has(addition.once),
		)
	) {
		return atFront(run, () => emit(true));
	}
	emit(false);
};

/** Renders a miss into its own buffer so saving it never needs to flatten the page so far. */
const fresh = (
	run: Run,
	scope: Scope,
	out: Out,
	span: Span,
	key: string,
	seconds: number | null,
	body: Stmt,
): Saved | null | Promise<Saved | null> => {
	const state = run.state;
	const store = state.env.cache;
	const section: Section = {
		scope: sectionScope(scope),
		deferred: [],
		tags: new Set(),
		once: null,
		pendingCopies: null,
		noStore: false,
	};
	const capture = startCapture(run, section);
	const part = store ? branchOutput(out) : out;
	if (store) state.stream?.enter(out, part);
	return after(body(run.within(capture), section.scope, part), () => {
		endCapture(run, capture);
		if (!store) return null;
		state.stream?.leave(part);
		checkAbort(run, span);
		const script = state.islandScript;
		const islandScript = script?.out === part ? script.offset : null;
		joinOutput(run, out, part, span);
		if (section.noStore) return null;
		const manifest =
			state.islands?.mode === "defer" ? state.islands.manifest : null;
		const saved: Saved = {
			html: part.s,
			additions: additionsIn(capture.additions ?? []),
			islands: manifest
				? section.deferred.flatMap((id) => manifest[id] ?? [])
				: [],
			islandScript,
			tags: [...section.tags].sort(),
		};
		const result = locating(
			run,
			span,
			() =>
				store.set({
					key,
					value: packSaved(saved),
					seconds,
					tags: saved.tags,
					state: state.userState,
				}),
			"The cache store",
		);
		return after(result, () => saved);
	});
};

const done = (): void => {};

/** A render and each of its nested sections share concurrent work only with their own siblings. */
export const renderSection = (
	run: Run,
	scope: Scope,
	out: Out,
	span: Span,
	key: string,
	seconds: number | null,
	body: Stmt,
): void | Promise<void> => {
	const state = run.state;
	const store = state.env.cache;
	const miss = () => fresh(run, scope, out, span, key, seconds, body);
	checkAbort(run, span);
	if (!store) return after(miss(), done);

	const owner = run.capture?.section ?? state;
	const behind = run.capture?.behind ?? null;
	const pending = owner.pendingCopies?.get(key);
	if (pending && canJoin(behind, pending.behind)) {
		return pending.result.then((saved) => {
			checkAbort(run, span);
			return saved ? replay(run, out, span, saved) : after(miss(), done);
		});
	}
	const found = locating(
		run,
		span,
		() => store.get({ key, state: state.userState }),
		"The cache store",
	);
	const result = after(found, (value) => {
		checkAbort(run, span);
		const saved = typeof value === "string" ? unpackSaved(value) : null;
		return saved ? after(replay(run, out, span, saved), () => saved) : miss();
	});
	if (!(result instanceof Promise)) return;
	if (pending) return result.then(done);
	const copies = (owner.pendingCopies ??= new Map());
	copies.set(key, { behind, result });
	return result.then(
		() => {
			copies.delete(key);
		},
		(error: unknown) => {
			copies.delete(key);
			throw error;
		},
	);
};
