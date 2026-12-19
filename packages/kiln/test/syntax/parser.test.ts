import * as fc from "fast-check";
import { test } from "vite-plus/test";
import { parse } from "../../src/syntax.js";
import { parserInput } from "../generators.js";
import { precompiling } from "../helpers.js";
import { checkParse } from "../parser.js";

test.skipIf(precompiling)(
	"keeps nodes and diagnostics in bounds on incomplete and malformed input",
	async () => {
		await fc.assert(
			fc.property(parserInput, (source) => {
				checkParse(source, parse(source, { isTest: () => false }));
			}),
			{ numRuns: 1000 },
		);
	},
);
