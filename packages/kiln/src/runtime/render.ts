import {
	issue,
	KilnIssue,
	KilnRenderError,
	KilnSyntaxError,
} from "../errors.js";
import { resolveTemplateName } from "../names.js";
import type { Source, Span } from "../source.js";
import { suggest } from "../suggest.js";
import {
	type Gate,
	gateFor,
	isRoot,
	mayRunAhead,
	runAhead,
	runSequence,
} from "./ahead.js";
import { Markup } from "./markup.js";
import { childScope } from "./scope.js";
import { gather, PIECE } from "./stream.js";
import {
	type BlockDef,
	BlockTable,
	blockScope,
	type CompiledTemplate,
	lengthOf,
	NO_IMPORTS,
	type Out,
	type RenderState,
	Run,
	type Scope,
	type SlotFill,
	type TemplateRef,
} from "./types.js";
import {
	hashKeys,
	isPlainObject,
	mapKeys,
	setOwn,
	typeName,
} from "./values.js";

export const isPromise = (value: unknown): value is Promise<unknown> =>
	value instanceof Promise;

/** A value with a `then` member, carried through a promise by `hold`. */
class Held {
	constructor(readonly value: unknown) {}
}

/**
 * Wraps a value that has a `then` member, so a promise can resolve to it. A promise resolving to such a value would
 * call its `then`, which templates may not call. Whatever waits for the promise takes the value back out with `unhold`.
 *
 * Return a value from a callback that runs after a promise, such as one passed to `then`, through `hold`.
 */
export const hold = (value: unknown): unknown =>
	((typeof value === "object" && value !== null) ||
		typeof value === "function") &&
	"then" in value &&
	!(value instanceof Promise)
		? new Held(value)
		: value;

/**
 * `hold` for a value from your data, which may itself be a promise: a promise in render data is a value like any
 * other, and is never waited for. Return a value from a callback that never waits, after a promise, through it.
 */
export const holdData = (value: unknown): unknown =>
	((typeof value === "object" && value !== null) ||
		typeof value === "function") &&
	"then" in value
		? new Held(value)
		: value;

/**
 * A value from your data, returned by an expression that may wait. Whatever runs the expression waits for any promise
 * it returns, so a promise in the data comes back inside a promise of its own, which resolves to it held.
 */
export const passData = (value: unknown): unknown =>
	value instanceof Promise ? Promise.resolve(new Held(value)) : value;

/** Takes a value back out of `hold`. Use on every value a promise resolves to. */
export const unhold = (value: unknown): unknown =>
	value instanceof Held ? value.value : value;

/** Calls `next` with the value, after waiting for it only if it is a promise. */
export const after = <T, R>(
	value: T | Promise<T>,
	next: (resolved: T) => R | Promise<R>,
): R | Promise<R> =>
	value instanceof Promise
		? (value.then((resolved) =>
				hold(next(unhold(resolved) as T)),
			) as Promise<R>)
		: next(value as T);

/**
 * Waits for every promise in a list. Unlike `Promise.all`, never calls `then` on the other values; see `hold`.
 */
export const all = (values: readonly unknown[]): Promise<unknown[]> =>
	Promise.all(
		values.map((value) => (value instanceof Promise ? value : hold(value))),
	).then((list) => {
		for (let i = 0; i < list.length; i++) list[i] = unhold(list[i]);
		return list;
	});

/** Stops a promise's rejection from being reported as unhandled, when a sibling failed first. */
export const silence = (value: unknown): void => {
	if (value instanceof Promise) value.catch(() => {});
};

/** Creates a located render error for the current template. */
export const fail = (
	run: Run,
	span: Span,
	code: string,
	message: string,
	hint?: string,
): KilnRenderError =>
	new KilnRenderError(code, message, run.template.source, span, { hint });

const errorMessage = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/**
 * Turns any error into a located Kiln error. Kiln errors pass through. Errors from host code keep the original as `cause`.
 */
export const locate = (
	run: Run,
	span: Span,
	error: unknown,
	host?: string,
): unknown => {
	if (error instanceof KilnRenderError || error instanceof KilnSyntaxError) {
		return error;
	}
	if (error instanceof KilnIssue)
		return fail(run, span, error.code, error.message);
	// Built-ins report invalid arguments with KilnIssue. Reading a host value can also throw inside a built-in.
	return new KilnRenderError(
		"host-error",
		`${host ?? "Reading template data"} threw an error: ${errorMessage(error)}`,
		run.template.source,
		span,
		{ cause: error },
	);
};

/** Reads an already checked key when copying host data. A promise here is data, not a call to await. */
export const readEntry = <K extends string | number>(
	value: Readonly<Record<K, unknown>>,
	key: K,
	source: Source | string,
	span?: Span,
): unknown => {
	try {
		return value[key];
	} catch (error) {
		throw new KilnRenderError(
			"host-error",
			`Reading "${key}" threw an error: ${errorMessage(error)}`,
			source,
			span,
			{ cause: error },
		);
	}
};

/** Wraps a value or promise so any error is located at `span`. A promise also tells a streamed render it is waiting. */
export const locating = <T>(
	run: Run,
	span: Span,
	produce: () => T,
	host?: string,
): T => {
	try {
		let value: unknown = produce();
		// Host code may return a thenable, such as a query builder, or a promise from another realm.
		if (
			host !== undefined &&
			!(value instanceof Promise) &&
			typeof value === "object" &&
			value !== null &&
			typeof (value as { then?: unknown }).then === "function"
		) {
			value = Promise.resolve(value);
		}
		if (value instanceof Promise) {
			run.state.stream?.wait();
			return value.catch((error: unknown) => {
				throw locate(run, span, error, host);
			}) as T;
		}
		return value as T;
	} catch (error) {
		throw locate(run, span, error, host);
	}
};

/** One of your functions, filters or tests, as templates call it. */
export type HostCall = {
	call: (...args: unknown[]) => unknown;
	/** Made with `withRender`, so it receives `RenderInfo` first. */
	render: boolean;
	/** Names it in errors. */
	label: string;
};

/**
 * Calls one of your functions, filters or tests. Errors it throws are located here, and the caller locates the
 * rejection of a promise it returns. A thenable, such as a query builder, becomes a promise, and a promise tells a
 * streamed render it is waiting.
 */
export const callHost = (
	run: Run,
	span: Span,
	host: HostCall,
	args: unknown[],
): unknown => {
	let value: unknown;
	try {
		value = host.render ? host.call(run.info, ...args) : host.call(...args);
		if (
			typeof value !== "object" ||
			value === null ||
			(!(value instanceof Promise) &&
				typeof (value as { then?: unknown }).then !== "function")
		) {
			return value;
		}
	} catch (error) {
		throw locate(run, span, error, host.label);
	}
	run.state.stream?.wait();
	return value instanceof Promise ? value : Promise.resolve(value);
};

/*
 * Step leases.
 *
 * A streamed island renders alongside the page with a state of its own, but its steps count against the page's
 * `maxSteps`. Every state keeps `steps` and `maxSteps` as plain numbers, so counting a step stays one add and compare.
 * The page lends each island a lease of steps, counting the whole lease in its own `steps`, and the island's `steps`
 * is set so it passes `maxSteps` when the lease runs out. Only then does `moreSteps` run: an island takes another lease,
 * and a page takes back what its islands haven't used. A render stops only when the page and its islands together
 * have counted more than `maxSteps`.
 *
 * A lease is half the steps the page has left. Leases are taken back whenever the page or an island runs short, so
 * their size never stops a render early, and large ones mean templates rarely reach the limit check's slow path. Once
 * generated code has run that path, its optimised code is slower for every render after.
 */

/** Starts a streamed island's counting, with no lease yet: its first step takes one. */
export const lendSteps = (page: RenderState, island: RenderState): void => {
	island.page = page;
	island.steps = island.maxSteps;
	(page.islandStates ??= []).push(island);
};

/** Takes back the steps an island holds and hasn't counted, so it takes a new lease at its next step. */
const reclaimLease = (page: RenderState, island: RenderState): void => {
	const unused = island.maxSteps - island.steps;
	if (unused > 0) {
		page.steps -= unused;
		island.steps = island.maxSteps;
	}
};

/** Takes back every lease `page`'s islands hold and haven't counted. */
const reclaimLeases = (page: RenderState): void => {
	for (const island of page.islandStates ?? []) reclaimLease(page, island);
};

/** Gives back the steps a finished island hasn't counted. */
export const returnSteps = (island: RenderState): void => {
	const page = island.page;
	const islands = page?.islandStates;
	if (!page || !islands) return;
	reclaimLease(page, island);
	const index = islands.indexOf(island);
	if (index !== -1) islands.splice(index, 1);
};

/**
 * Called once `state.steps` passes `maxSteps`. Takes back leases or takes a new one, and returns whether the render
 * can carry on, with `state.steps` within `maxSteps` again.
 */
export const moreSteps = (state: RenderState): boolean => {
	const page = state.page;
	if (page === null) {
		if (state.islandStates === null) return false;
		reclaimLeases(state);
		return state.steps <= state.maxSteps;
	}
	const needed = state.steps - state.maxSteps;
	if (page.maxSteps - page.steps < needed) reclaimLeases(page);
	const left = page.maxSteps - page.steps;
	if (left < needed) return false;
	const grant = needed + Math.floor((left - needed) / 2);
	page.steps += grant;
	state.steps -= grant;
	return true;
};

/** The `limit-steps` error, located at `span`. */
export const stepError = (run: Run, span: Span): KilnRenderError =>
	fail(
		run,
		span,
		"limit-steps",
		`Render stopped after ${run.state.maxSteps} steps`,
	);

/** Counts one step against `maxSteps`, and checks the abort signal. */
export const step = (run: Run, span: Span): void => {
	const state = run.state;
	if (++state.steps > state.maxSteps && !moreSteps(state)) {
		throw stepError(run, span);
	}
	if (state.signal?.aborted) {
		throw fail(run, span, "aborted", "Render was aborted");
	}
};

/**
 * Charges built-in work in proportion to its size, such as items merged or sorted, so one call cannot do unbounded work.
 *
 * Throws a `KilnIssue`, which the call site locates.
 */
export const consume = (run: Run, amount: number): void => {
	const state = run.state;
	state.steps += amount;
	if (state.steps > state.maxSteps && !moreSteps(state)) {
		issue("limit-steps", `Render stopped after ${state.maxSteps} steps`);
	}
};

/** `consume`, failing at `span`. For work in proportion to a value's size, such as the variables an include passes. */
export const consumeAt = (run: Run, span: Span, amount: number): void => {
	const state = run.state;
	state.steps += amount;
	if (state.steps > state.maxSteps && !moreSteps(state)) {
		throw stepError(run, span);
	}
};

/** Refuses strings longer than `maxOutputLength`, which could never be printed. */
export const checkLength = (run: Run, text: string): string => {
	if (text.length > run.state.maxSize) {
		issue(
			"limit-output",
			`A string of ${text.length} characters is longer than the output limit of ${run.state.maxSize}`,
		);
	}
	return text;
};

/** Appends text to an output buffer, enforcing `maxOutputLength`. */
export const write = (run: Run, out: Out, text: string, span: Span): void => {
	out.s += text;
	if (out.s.length > out.limit) overLimit(run, out, text.length, span);
};

/**
 * What `write` does once a buffer is over its `limit`, after adding `added` characters. Output running ahead counts
 * together with the buffer it joins, as it would if it had waited its turn.
 */
const overLimit = (run: Run, out: Out, added: number, span: Span): void => {
	const state = run.state;
	const ahead = out.ahead;
	if (
		lengthOf(out) > state.maxSize ||
		(ahead !== null &&
			(ahead.size += added) + lengthOf(ahead.base) > state.maxSize)
	) {
		throw fail(
			run,
			span,
			"limit-output",
			`Render stopped after ${state.maxSize} characters of output`,
		);
	}
	if (state.stream !== null && out.s.length > PIECE && isRoot(state, out)) {
		gather(out, state.maxSize);
	}
};

/** Records the caller's location on a render error that passes through an include, component or `extends`. */
export const markCaller = (run: Run, span: Span, error: unknown): unknown => {
	if (error instanceof KilnRenderError) {
		const start = run.template.source.position(span.start);
		(
			error.templateStack as {
				template: string;
				line: number;
				column: number;
			}[]
		).unshift({
			template: run.template.name,
			line: start.line,
			column: start.column,
		});
	}
	return error;
};

/** Runs `work`, recording the caller's location on any render error. See `markCaller`. */
export const withCaller = <T>(
	run: Run,
	span: Span,
	work: () => T | Promise<T>,
): T | Promise<T> => {
	try {
		const result = work();
		if (result instanceof Promise) {
			return result.catch((error: unknown) => {
				throw markCaller(run, span, error);
			});
		}
		return result;
	} catch (error) {
		throw markCaller(run, span, error);
	}
};

/**
 * Loads a template by name, relative to the current template. Markup counts as its text. Returns null for a missing
 * template when `ignoreMissing` is set.
 */
export const loadTemplate = (
	run: Run,
	value: unknown,
	span: Span,
	ignoreMissing = false,
): CompiledTemplate | null | Promise<CompiledTemplate | null> => {
	const name = value instanceof Markup ? value.value : value;
	if (typeof name !== "string") {
		throw fail(
			run,
			span,
			"type-error",
			`Template name must be a string, but got a ${typeName(name)}`,
		);
	}
	const names = run.template.resolved;
	let ref = names.get(name);
	if (ref === undefined) {
		// Names may be built from data, so a new one is checked against the output limit before it is resolved.
		const resolved = locating(run, span, () =>
			resolveTemplateName(checkLength(run, name), run.template.name),
		);
		ref = { resolved, template: null, generation: -1 };
		remember(names, name, ref);
	}
	return loadRef(run, ref, span, ignoreMissing);
};

/** Names may come from data, so the caches of resolved names can't grow without limit. */
const remember = (
	names: Map<string, TemplateRef>,
	name: string,
	ref: TemplateRef,
) => {
	if (names.size >= MAX_NAMES) names.clear();
	names.set(name, ref);
};

const MAX_NAMES = 1000;

/** The template a reference found, while the environment hasn't dropped templates since, or else loads it again. */
const loadRef = (
	run: Run,
	ref: TemplateRef,
	span: Span,
	ignoreMissing: boolean,
): CompiledTemplate | null | Promise<CompiledTemplate | null> => {
	const generation = run.state.env.generation;
	if (ref.template !== null && ref.generation === generation) {
		return ref.template;
	}
	const loaded = loadResolved(run, ref.resolved, span, ignoreMissing);
	if (loaded !== null && !(loaded instanceof Promise)) {
		ref.template = loaded;
		ref.generation = generation;
	}
	return loaded;
};

/** Loads a template by its resolved name. */
const loadResolved = (
	run: Run,
	resolved: string,
	span: Span,
	ignoreMissing: boolean,
): CompiledTemplate | null | Promise<CompiledTemplate | null> => {
	let loaded: ReturnType<RenderState["env"]["load"]>;
	try {
		loaded = run.state.env.load(resolved);
	} catch (error) {
		throw locate(run, span, error, LOADER);
	}
	if (loaded instanceof Promise) {
		run.state.stream?.wait();
		const path = resolved;
		return loaded.then(
			(template) => checkLoaded(run, span, path, template, ignoreMissing),
			(error: unknown) => {
				throw locate(run, span, error, LOADER);
			},
		);
	}
	return checkLoaded(run, span, resolved, loaded, ignoreMissing);
};

const LOADER = "The template loader";

const checkLoaded = (
	run: Run,
	span: Span,
	resolved: string,
	template: CompiledTemplate | null,
	ignoreMissing: boolean,
): CompiledTemplate | null => {
	if (!template) {
		if (ignoreMissing) return null;
		throw fail(
			run,
			span,
			"missing-template",
			`Template "${resolved}" was not found`,
		);
	}
	if (template.hasErrors) throw template.syntaxError();
	return template;
};

/**
 * Renders an include or a component into `out`: loads the template, gives it a scope of its own holding `variables`,
 * and renders it. `slots` holds a component's fills. Waits only when loading or rendering returns a promise.
 */
export const embed = (
	run: Run,
	out: Out,
	span: Span,
	name: unknown,
	variables: unknown,
	slots: Map<string, SlotFill> | null,
	ignoreMissing: boolean,
): void | Promise<void> => {
	const loaded = loadTemplate(run, name, span, ignoreMissing);
	if (loaded instanceof Promise) {
		return loaded.then((template) => {
			if (!template) return;
			const { scope, passed } = isolatedScope(run, variables, span);
			return enter(run, out, span, template, scope, passed, slots);
		});
	}
	if (!loaded) return;
	const { scope, passed } = isolatedScope(run, variables, span);
	return enter(run, out, span, loaded, scope, passed, slots);
};

/**
 * `embed` for a scope the caller made, holding the variables named in `passed`. Precompiled templates make it
 * themselves when `with` is a hash of known keys.
 */
export const embedScope = (
	run: Run,
	out: Out,
	span: Span,
	name: unknown,
	scope: Scope,
	passed: readonly string[],
	slots: Map<string, SlotFill> | null,
	ignoreMissing: boolean,
): void | Promise<void> => {
	return embedLoaded(
		run,
		out,
		span,
		loadTemplate(run, name, span, ignoreMissing),
		scope,
		passed,
		slots,
	);
};

/**
 * `embedScope` for a name made of a known prefix and a string key, such as `"sections/" ~ section.type`. Each key's
 * resolved name is kept on the including template, so the full name isn't built and looked up on every render.
 * `nameSpan` is where the name is joined, for its errors.
 */
export const embedKeyed = (
	run: Run,
	out: Out,
	span: Span,
	prefix: string,
	key: string,
	nameSpan: Span,
	scope: Scope,
	passed: readonly string[],
	slots: Map<string, SlotFill> | null,
	ignoreMissing: boolean,
): void | Promise<void> => {
	const template = run.template;
	template.keyed ??= new Map();
	let names = template.keyed.get(prefix);
	if (!names) {
		names = new Map();
		template.keyed.set(prefix, names);
	}
	let ref = names.get(key);
	if (ref === undefined) {
		const name = locating(run, nameSpan, () => checkLength(run, prefix + key));
		const resolved = locating(run, span, () =>
			resolveTemplateName(name, template.name),
		);
		ref = { resolved, template: null, generation: -1 };
		remember(names, key, ref);
	}
	return embedLoaded(
		run,
		out,
		span,
		loadRef(run, ref, span, ignoreMissing),
		scope,
		passed,
		slots,
	);
};

const embedLoaded = (
	run: Run,
	out: Out,
	span: Span,
	loaded: CompiledTemplate | null | Promise<CompiledTemplate | null>,
	scope: Scope,
	passed: readonly string[],
	slots: Map<string, SlotFill> | null,
): void | Promise<void> => {
	if (loaded instanceof Promise) {
		return loaded.then((template) =>
			template
				? enter(run, out, span, template, scope, passed, slots)
				: undefined,
		);
	}
	if (!loaded) return;
	if (loaded.plain) {
		const state = run.state;
		const depth = run.depth + 1;
		if (depth > state.maxDepth) {
			throw fail(
				run,
				span,
				"limit-depth",
				`Render stopped after nesting ${state.maxDepth} templates, macros or layouts deep`,
			);
		}
		if (slots !== null || loaded.slotNames.length > 0) {
			addSlotFlags(scope, loaded, slots);
		}
		try {
			const result = loaded.body(
				new Run(
					state,
					loaded,
					depth,
					slots,
					passed,
					run.capture,
					run.blockDepth,
				),
				scope,
				out,
			);
			if (result instanceof Promise) {
				return result.catch((error: unknown) => {
					throw markCaller(run, span, error);
				});
			}
			return result;
		} catch (error) {
			throw markCaller(run, span, error);
		}
	}
	return enter(run, out, span, loaded, scope, passed, slots);
};

const enter = (
	run: Run,
	out: Out,
	span: Span,
	template: CompiledTemplate,
	scope: Scope,
	passed: readonly string[],
	slots: Map<string, SlotFill> | null,
): void | Promise<void> => {
	addSlotFlags(scope, template, slots);
	try {
		const result = renderTemplate(
			run.state,
			template,
			scope,
			out,
			run.depth + 1,
			slots,
			passed,
			null,
			run,
			span,
		);
		if (result instanceof Promise) {
			return result.catch((error: unknown) => {
				throw markCaller(run, span, error);
			});
		}
		return result;
	} catch (error) {
		throw markCaller(run, span, error);
	}
};

/** Loads every template a template imports, once per render. */
export const importsFor = (
	run: Run,
	template: CompiledTemplate,
): readonly CompiledTemplate[] | Promise<readonly CompiledTemplate[]> => {
	if (template.imports.length === 0) return NO_IMPORTS;
	const state = run.state;
	const cached = state.importsCache?.get(template);
	if (cached) return cached;

	const loaded: (CompiledTemplate | null | Promise<CompiledTemplate | null>)[] =
		[];
	try {
		for (const { name, span } of template.imports) {
			loaded.push(
				loadTemplate(
					new Run(state, template, run.depth, null, null),
					name,
					span,
				),
			);
		}
	} catch (error) {
		// Earlier imports may still be loading. Stop their rejections being reported as unhandled.
		for (const value of loaded) silence(value);
		throw error;
	}
	const finish = (list: (CompiledTemplate | null)[]) => {
		const imports = list as CompiledTemplate[];
		for (let i = 0; i < imports.length; i++) {
			const imported = imports[i] as CompiledTemplate;
			if (imported.host) {
				const { span } = template.imports[i] as { span: Span };
				throw notTemplate(
					new Run(state, template, run.depth, null, null),
					span,
					imported,
					"imported",
				);
			}
		}
		state.importsCache ??= new Map();
		state.importsCache.set(template, imports);
		return imports;
	};
	// oxlint-disable-next-line typescript/await-thenable -- only some are promises, and `Promise.all` passes the rest through
	if (loaded.some(isPromise)) return Promise.all(loaded).then(finish);
	return finish(loaded as (CompiledTemplate | null)[]);
};

/** A host component has no blocks or macros, so it can only be rendered. */
const notTemplate = (
	run: Run,
	span: Span,
	template: CompiledTemplate,
	use: string,
): KilnRenderError =>
	fail(
		run,
		span,
		"not-a-template",
		`"${template.name}" is a host component, so it can't be ${use}`,
	);

/** Creates an isolated scope holding globals plus the given variables. Each variable passed counts as a step. */
export const isolatedScope = (
	run: Run,
	variables: unknown,
	span: Span,
): { scope: Scope; passed: string[] } => {
	const scope = childScope(run.state.globals);
	const passed: string[] = [];
	if (variables === null || variables === undefined) return { scope, passed };
	if (isPlainObject(variables)) {
		const keys = hashKeys(variables);
		consumeAt(run, span, keys.length);
		for (const key of keys)
			scope[key] = readEntry(variables, key, run.template.source, span) ?? null;
		return { scope, passed: keys };
	}
	if (variables instanceof Map) {
		consumeAt(run, span, variables.size);
		for (const key of mapKeys(variables)) {
			scope[key] = variables.get(key) ?? null;
			passed.push(key);
		}
	} else {
		throw fail(
			run,
			span,
			"type-error",
			`"with" needs a hash, but got a ${typeName(variables)}`,
		);
	}
	return { scope, passed };
};

/**
 * Renders a template into `out`, following `extends` and sharing `scope` along the inheritance chain. `inherited` is
 * the block table of the child templates below it, and `caller` the render that asked for it, for depth errors and the
 * capture it renders in: null for the outermost render. `block`, for `renderBlock`, is the block to render once the top-most template is reached,
 * instead of its content. `gate`, for a layout, holds the page's top-level statements while they wait.
 */
export const renderTemplate = (
	state: RenderState,
	template: CompiledTemplate,
	scope: Scope,
	out: Out,
	depth: number,
	slots: Map<string, SlotFill> | null,
	passed: readonly string[] | null,
	inherited: BlockTable | null,
	caller: Run | null,
	callerSpan: Span,
	block?: string,
	gate: Gate | null = null,
): void | Promise<void> => {
	if (caller && depth > state.maxDepth) {
		throw fail(
			caller,
			callerSpan,
			"limit-depth",
			`Render stopped after nesting ${state.maxDepth} templates, macros or layouts deep`,
		);
	}

	// Only layouts get an inherited block table.
	if (inherited && template.host && caller) {
		throw notTemplate(caller, callerSpan, template, "extended");
	}

	// Which layout a template extends is only known now, so the layout's slots join the `slots` hash here.
	if (inherited && template.slotNames.length > 0) {
		addLayoutSlotFlags(scope, template, slots);
	}

	const run = new Run(
		state,
		template,
		depth,
		slots,
		passed,
		caller?.capture ?? null,
		caller?.blockDepth ?? 0,
	);

	// Every template in an inheritance chain shares one block table, most derived definition first, so `parent()` can find the next one from any level.
	// A page that defines no blocks still needs a table of its own, for its layout's blocks.
	if (inherited || template.blocks.size > 0 || template.parent !== null) {
		const blocks = inherited ?? new BlockTable();
		template.blockList ??= [...template.blocks];
		const defined = template.blockList;
		for (let i = 0; i < defined.length; i++) {
			const [name, def] = defined[i] as readonly [string, BlockDef];
			blocks.add(name, { def, run });
		}
		run.blocks = blocks;
	}

	const imports = importsFor(run, template);
	if (imports instanceof Promise) {
		return imports.then((list) =>
			renderBody(run, scope, out, list, block, gate),
		);
	}
	return renderBody(run, scope, out, imports, block, gate);
};

/**
 * Renders a template's own content once its imports are loaded, then its layout if it extends one. While a page's
 * top-level statements wait, its layout starts, behind a gate for them; see `Gate`.
 */
const renderBody = (
	run: Run,
	scope: Scope,
	out: Out,
	imports: readonly CompiledTemplate[],
	block: string | undefined,
	gate: Gate | null,
): void | Promise<void> => {
	run.imports = imports;
	const { template, state } = run;
	const parent = template.parent;
	if (!parent && block !== undefined) {
		return renderOnlyBlock(run, scope, out, block);
	}
	const top = template.top;
	const result =
		gate === null || top === null
			? template.body(run, scope, out)
			: runSequence(top, 0, top.statements.length - 1, run, scope, out, gate);
	if (!parent) return result;

	const span = template.parentSpan;
	if (
		result !== undefined &&
		!parent.async &&
		block === undefined &&
		mayRunAhead(state)
	) {
		const effects = template.early?.() ?? null;
		if (effects !== null) {
			const next = gateFor(result, effects, gate);
			return runAhead(
				run,
				out,
				result,
				(ahead, aheadOut) =>
					after(loadTemplate(ahead, parent.ev(ahead, scope), span), (layout) =>
						withCaller(ahead, span, () =>
							renderTemplate(
								state,
								layout as CompiledTemplate,
								scope,
								aheadOut,
								run.depth + 1,
								run.slots,
								null,
								run.blocks,
								ahead,
								span,
								undefined,
								next,
							),
						),
					),
				span,
			);
		}
	}
	// Usually nothing waits: the layout is found and rendered without callbacks.
	if (result === undefined && !parent.async) {
		const loaded = loadTemplate(run, parent.ev(run, scope), span);
		if (!(loaded instanceof Promise)) {
			try {
				const layout = renderTemplate(
					state,
					loaded as CompiledTemplate,
					scope,
					out,
					run.depth + 1,
					run.slots,
					// Layouts check required props, but not undeclared ones: the context was meant for the page.
					null,
					run.blocks,
					run,
					span,
					block,
					gate,
				);
				if (layout instanceof Promise) {
					return layout.catch((error: unknown) => {
						throw markCaller(run, span, error);
					});
				}
				return layout;
			} catch (error) {
				throw markCaller(run, span, error);
			}
		}
		return loaded.then((layout) =>
			withCaller(run, span, () =>
				renderTemplate(
					state,
					layout as CompiledTemplate,
					scope,
					out,
					run.depth + 1,
					run.slots,
					null,
					run.blocks,
					run,
					span,
					block,
					gate,
				),
			),
		);
	}
	return after(result, () =>
		after(parent.ev(run, scope), (name) =>
			after(loadTemplate(run, name, span), (parentTemplate) =>
				withCaller(run, span, () =>
					renderTemplate(
						state,
						parentTemplate as CompiledTemplate,
						scope,
						out,
						run.depth + 1,
						run.slots,
						// Layouts check required props, but not undeclared ones: the context was meant for the page.
						null,
						run.blocks,
						run,
						span,
						block,
						gate,
					),
				),
			),
		),
	);
};

/**
 * Standalone pages still run their assignments. A layout only supplies its props.
 */
const renderOnlyBlock = (
	run: Run,
	scope: Scope,
	out: Out,
	name: string,
): void | Promise<void> => {
	const setup = run.depth === 0 ? run.template.blockSetup : run.template.props;
	return after(setup?.(run, scope, out), () => {
		const entry = run.blocks.get(name)?.[0];
		if (!entry) {
			throw new KilnRenderError(
				"unknown-block",
				`Block "${name}" does not exist`,
				run.template.name,
				undefined,
				{ hint: suggest(name, run.blocks.keys()) },
			);
		}
		return entry.def.body(entry.run, blockScope(entry.def, scope), out);
	});
};

/** Gives a component or include scope its `slots` hash, with a key for every slot the template outputs. */
export const addSlotFlags = (
	scope: Scope,
	template: CompiledTemplate,
	slots: Map<string, SlotFill> | null,
): void => {
	if (template.slotNames.length === 0 && !slots) return;
	// A plain object, which V8 keeps fast; templates only read its own properties.
	const flags: Record<string, boolean> = {};
	for (const name of template.slotNames) setOwn(flags, name, false);
	if (slots) for (const name of slots.keys()) setOwn(flags, name, true);
	scope.slots = flags;
};

/** Adds the slots a layout declares to the `slots` hash of the template that extends it. */
const addLayoutSlotFlags = (
	scope: Scope,
	template: CompiledTemplate,
	slots: Map<string, SlotFill> | null,
): void => {
	const current = Object.hasOwn(scope, "slots") ? scope.slots : undefined;
	const flags: Record<string, boolean> = {};
	if (isPlainObject(current)) {
		for (const name of hashKeys(current))
			setOwn(flags, name, current[name] === true);
	}
	for (const name of template.slotNames) {
		if (!Object.hasOwn(flags, name))
			setOwn(flags, name, slots?.has(name) ?? false);
	}
	scope.slots = flags;
};
