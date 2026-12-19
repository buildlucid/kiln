import {
	isMainThread,
	parentPort,
	Worker,
	workerData,
} from "node:worker_threads";
import { parse } from "@lucidkiln/core/syntax";
import * as fc from "fast-check";
import { parserInput } from "./generators.ts";
import { checkParse } from "./parser.ts";

const numRuns = 100_000;

if (isMainThread) {
	const seed = Number(process.argv[2] ?? Date.now());
	if (!Number.isSafeInteger(seed)) throw new Error("Pass an integer seed");
	console.log(`Fuzzing ${numRuns} templates with seed ${seed}`);
	const worker = new Worker(import.meta.filename, { workerData: seed });

	// A timer inside the worker can't interrupt a synchronous parser loop.
	let current;
	const timer = setTimeout(() => {
		process.exitCode = 1;
		console.error(
			"No progress for 5 seconds. Last input",
			JSON.stringify(current),
		);
		void worker.terminate();
	}, 5000);
	worker.on("message", (source) => {
		current = source;
		timer.refresh();
	});
	worker.on("exit", (code) => {
		clearTimeout(timer);
		if (code !== 0) process.exitCode = code;
	});
} else {
	await fc.assert(
		fc.property(parserInput, (source) => {
			parentPort.postMessage(source);
			checkParse(source, parse(source, { isTest: () => false }));
		}),
		{ numRuns, seed: workerData },
	);
	console.log(`Passed ${numRuns} parser cases`);
}
