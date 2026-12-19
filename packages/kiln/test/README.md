# Feature tests

Each tag, filter, function and test has its own file in the matching folder. Name files in kebab case, for example `filters/format-date.test.ts`. Put behaviour shared across features in `runtime`, and tests of the public JavaScript API in `api`.

Run `npm test` from the repository root, or pass a file path to run one feature.

```sh
npm test -- packages/kiln/test/tags/cache.test.ts
```

The suite runs twice. The helpers in `helpers.ts` use template source in the first run and precompiled modules in the second. Use them to exercise both renderers. Unit tests for internal helpers live next to the source file in `../src`.
