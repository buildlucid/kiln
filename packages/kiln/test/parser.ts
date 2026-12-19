import assert from "node:assert/strict";
import type { ParseResult, Span } from "../src/syntax.js";

const within = (range: Span, parent: Span) => {
	assert(
		parent.start <= range.start &&
			range.start <= range.end &&
			range.end <= parent.end,
		`Range [${range.start}, ${range.end}) outside [${parent.start}, ${parent.end})`,
	);
};

/** Check recovered trees too. Long operator chains can be deeper than the JS call stack. */
export const checkParse = (source: string, { ast, problems }: ParseResult) => {
	assert.deepEqual(ast.span, { start: 0, end: source.length });
	for (const problem of problems) {
		assert.match(problem.code, /^[a-z]+(?:-[a-z]+)*$/);
		assert(problem.message.trim());
		within(problem.span, ast.span);
	}

	const pending: [object, Span][] = [[ast, ast.span]];
	for (const [node, parent] of pending) {
		const { span = parent, nameSpan } = node as {
			span?: Span;
			nameSpan?: Span;
		};
		within(span, parent);
		if (nameSpan) within(nameSpan, span);
		for (const [key, child] of Object.entries(node)) {
			if (key === "span" || key === "nameSpan") continue;
			if (typeof child === "object" && child !== null)
				pending.push([child, span]);
		}
	}
};
