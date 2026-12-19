# Feature tests

Each tag, filter, function and test has its own file in the matching folder. Name files in kebab case, for example `filters/format-date.test.ts`. Put behaviour shared across features in `runtime`, and tests of the public JavaScript API in `api`.

Run `npm test` from the repository root, or pass a file path to run one feature.

```sh
npm test -- packages/kiln/test/tags/cache.test.ts
```

The suite runs twice. The helpers in `helpers.ts` use template source in the first run and precompiled modules in the second. Use them to exercise both renderers. Unit tests for internal helpers live next to the source file in `../src`.

For rules that should hold across many inputs or promise completion orders, use `fast-check` alongside the examples for that feature. To replay a failure, pass the reported `{ seed, path }` as the second argument to `fc.assert` and rerun the file in the failing project (`--project closures` or `--project precompiled`). Remove the replay options once you've reproduced the problem.

## Parser fuzzing

`npm test` runs 1,000 cases per fuzz property. They cover token positions, recovery, expression nesting and source ranges in trees and diagnostics.

Run `npm run fuzz` for 100,000 more inputs against a fresh build of the parser. It uses the same generator and range checks as `syntax/parser.test.ts`. A worker lets the runner stop a stalled parse after five seconds and print the last input. To repeat a run, pass the printed seed, for example `npm run fuzz -- 9126`.
