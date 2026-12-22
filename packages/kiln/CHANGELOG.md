# Changelog

## 1.11.0

- Fixed `kiln format` adding a space before the colon in `name: value` after a conditional without an else, such as `a ? b`. ([f08bf98](https://github.com/buildlucid/kiln/commit/f08bf98978f8f3d064bea17cafe74f4eec49cf65))
- Fixed `renderStream` resolving on blank lines alone. A page without a layout can now load content after a blank line and still fail before any of it is sent. ([f08bf98](https://github.com/buildlucid/kiln/commit/f08bf98978f8f3d064bea17cafe74f4eec49cf65))
- Fixed syntax errors in unfinished expressions pointing past the end of the template or into the next tag. Kiln now marks where the expression ends. ([8f614a2](https://github.com/buildlucid/kiln/commit/8f614a2f3c7907f1deacecf629f7b86a5447b78a))
- Fixed the source range of the first text part in an interpolated string. It now starts after the opening quote. ([8457d9f](https://github.com/buildlucid/kiln/commit/8457d9f442b7589bc4d3cd3f68eec1099a8b872b))
- Faster streamed pages. `renderStream` joins and encodes a page in pieces, so one character such as a curly quote no longer slows down the whole page. ([e2ac444](https://github.com/buildlucid/kiln/commit/e2ac444bf99da99477f1d37d58f95561c8358a38))
- Faster pages from templates with a curly quote or similar character anywhere in the file. ([e2ac444](https://github.com/buildlucid/kiln/commit/e2ac444bf99da99477f1d37d58f95561c8358a38))
- Faster rendering without precompiling, mostly for includes, components, hashes, props and calls to your functions. Functions wrapped in `withRender` now usually share one render info object between their calls from a template. ([e2ac444](https://github.com/buildlucid/kiln/commit/e2ac444bf99da99477f1d37d58f95561c8358a38))
- Faster `json`, `dump` and `attrs`. ([e2ac444](https://github.com/buildlucid/kiln/commit/e2ac444bf99da99477f1d37d58f95561c8358a38))
- Faster precompiled pages with many blocks. Placing them no longer takes time that grows with the square of their number. ([e2ac444](https://github.com/buildlucid/kiln/commit/e2ac444bf99da99477f1d37d58f95561c8358a38))

## 1.10.0

- Added `render.noStore()` for functions wrapped in `withRender`. Call it when a result is private to stop Kiln saving the current cached section and any section around it. ([005d444](https://github.com/buildlucid/kiln/commit/005d444ccf01d996a0271d3a423cc5b945ad9169))
- Fixed a cached section saving private `once` content from an earlier part of the page. Each section now saves its own additions. Kiln ignores copies saved by earlier versions and rebuilds them on first use. ([67126da](https://github.com/buildlucid/kiln/commit/67126da436af4a62ef214bb1656a4593b0eeb034))
- Cache keys now distinguish dates from ISO strings, safe markup from plain text and `-0` from `0`. Numbers in a key must be finite. ([67126da](https://github.com/buildlucid/kiln/commit/67126da436af4a62ef214bb1656a4593b0eeb034))
- Faster renders with many cache misses. Kiln buffers each section separately and can share concurrent reads and writes for the same key within one render. ([0a18549](https://github.com/buildlucid/kiln/commit/0a185495bcd96688f5bf1d5f2e9dbb44187e1527))
- Aborting a render while a cache lookup or section is pending stops Kiln starting a later write. Aborting `evaluate()` also stops it waiting for imports. ([0a18549](https://github.com/buildlucid/kiln/commit/0a185495bcd96688f5bf1d5f2e9dbb44187e1527)) ([cfbdb85](https://github.com/buildlucid/kiln/commit/cfbdb854237b9d31fe4c41f2bd18c983aea2c900))
- Fixed missing or duplicate island scripts when reusing cached sections, including sections that capture markup with `set`. ([a31c650](https://github.com/buildlucid/kiln/commit/a31c6509fe4251f2b0518977fb5833fea6ea9403))
- Fixed `addTo()` calls in one expression adding content out of template order when functions or their arguments waited for different times. ([67126da](https://github.com/buildlucid/kiln/commit/67126da436af4a62ef214bb1656a4593b0eeb034))
- Fixed `renderBlock()` skipping top-level `set` tags on pages without a layout, including tags that capture markup. ([cfbdb85](https://github.com/buildlucid/kiln/commit/cfbdb854237b9d31fe4c41f2bd18c983aea2c900))
- A getter that throws when Kiln copies or filters data now gives a `host-error` with the original error as its `cause`. This includes loop items, island props and cache keys. ([7faaff9](https://github.com/buildlucid/kiln/commit/7faaff94f3203858352563a8b9e4acc372218e6b)) ([7cac727](https://github.com/buildlucid/kiln/commit/7cac7271f7ff54a3dc958dbbf388ea6f173e6975))
- The `length` filter and `empty` test no longer copy all the keys and values of a `Map`. ([8f51f5f](https://github.com/buildlucid/kiln/commit/8f51f5f486e7a95c080bdffedf3922a4843d6890))
- Updated the build tools to Vite+ 1.11.1 and TypeScript 7.1.2. Kiln still has no runtime dependencies. ([0db5de9](https://github.com/buildlucid/kiln/commit/0db5de945dc2dc24e0de3e6de58f40f00fd849b1))

## 1.9.0

- Added `cached` to the render info that `withRender` functions get. It says whether the call runs inside a cached section, so a function can leave out data that changes between requests, such as the query string. ([00b1fbf](https://github.com/buildlucid/kiln/commit/00b1fbfc5b52c3464e92ee4d8bbb191dbf97c4f4))
- Added `query` to `deferIslands`, so each deferred island's request carries the page's query string. The `<kiln-island>` script has changed, so update any Content Security Policy hash you keep for it. ([00b1fbf](https://github.com/buildlucid/kiln/commit/00b1fbfc5b52c3464e92ee4d8bbb191dbf97c4f4))

## 1.8.0

- Regenerate precompiled templates after upgrading, as with every release. Modules from earlier versions are refused. ([3c0a5fb](https://github.com/buildlucid/kiln/commit/3c0a5fb24751d289dbd685b57e6d2db5004d2970))
- Fixed precompiled templates failing or printing the wrong value when a loop that waits inside a slot's fallback read a variable the fallback set. ([f838138](https://github.com/buildlucid/kiln/commit/f83813803389319d65d6160b203c4e52dab230bc))
- Fixed precompiled templates printing an old value of a variable after a loop whose component fills changed it. ([f838138](https://github.com/buildlucid/kiln/commit/f83813803389319d65d6160b203c4e52dab230bc))
- Fixed precompiled templates counting too few steps towards `maxSteps` when a loop's passes ran ahead. ([f838138](https://github.com/buildlucid/kiln/commit/f83813803389319d65d6160b203c4e52dab230bc))
- Precompiled templates now run the passes of a range loop such as `1..5` at the same time when they wait, and report step and output limits at the same place as other templates when output runs ahead. ([f838138](https://github.com/buildlucid/kiln/commit/f83813803389319d65d6160b203c4e52dab230bc)) ([3c0a5fb](https://github.com/buildlucid/kiln/commit/3c0a5fb24751d289dbd685b57e6d2db5004d2970))
- Fixed `precompile` failing on templates with more than about 120,000 statements in a row. ([f838138](https://github.com/buildlucid/kiln/commit/f83813803389319d65d6160b203c4e52dab230bc))
- Precompiling very long templates is much faster. ([f838138](https://github.com/buildlucid/kiln/commit/f83813803389319d65d6160b203c4e52dab230bc))
- Fixed renders getting slower for the rest of the process after a streamed island. Streamed islands still count towards the page's `maxSteps`. ([3c0a5fb](https://github.com/buildlucid/kiln/commit/3c0a5fb24751d289dbd685b57e6d2db5004d2970))
- Fixed a streamed island adding to the page's outlets instead of its own when the page was waiting. ([7f0d65e](https://github.com/buildlucid/kiln/commit/7f0d65e05a0a8669a581b308125a86382c973b7b))
- Fixed `flush` getting slower with every `add to` in a page once part of the page had waited. ([7f0d65e](https://github.com/buildlucid/kiln/commit/7f0d65e05a0a8669a581b308125a86382c973b7b))
- Fixed `add to` content from macro calls in one expression arriving out of template order when their arguments waited for different times. ([7f0d65e](https://github.com/buildlucid/kiln/commit/7f0d65e05a0a8669a581b308125a86382c973b7b))
- Fixed slow error messages when a template reads a very long, unknown name or key. ([7f0d65e](https://github.com/buildlucid/kiln/commit/7f0d65e05a0a8669a581b308125a86382c973b7b))
- An error thrown by an iterable in your data now stops the render with a located `host-error`, instead of escaping as a raw error. ([7f0d65e](https://github.com/buildlucid/kiln/commit/7f0d65e05a0a8669a581b308125a86382c973b7b))
- Fixed island props nested more than 1,000 levels deep crashing the render. They now give a `too-deep` error, as `json` does. ([7f0d65e](https://github.com/buildlucid/kiln/commit/7f0d65e05a0a8669a581b308125a86382c973b7b))
- Fixed an error on `if`, `for` or `component` bodies with more than about 130,000 statements. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- Error messages show only the part of a very long line around the problem. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- Nesting limits now count each level once: tags up to 200 deep, and expressions in brackets up to 100. Everything that parsed before still parses. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- Faster lexing and parsing of text-heavy templates and templates with `<pre>` or `<textarea>`. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- Fixed string filters such as `upper` and `trim` escaping the content of `<script>` and `<style>` elements in safe markup. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- Fixed `stripTags` on safe markup leaving a tag or comment that never closes live in the page. A leftover `<` is now printed as `&lt;`. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- Fixed `json` with a NaN indent skipping the output length check. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- Building a new number, date or plural formatter now counts 100 steps, so a template can't use slow formatting to get round `maxSteps`. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- Fixed `map`, `filter` and `merge` losing the order of a sorted or reversed hash with keys that look like numbers. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- Fixed `title` skipping words in quotes, and words after block tags or `<br>` in safe markup. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- `title` now starts a new word at table cells, rows, options and other block tags in safe markup. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- A promise in your data that an arrow function returns in `map`, `filter`, `sort`, `reduce` or `find` is no longer waited for, unless the arrow itself calls something that waits. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- Filters that build hashes, query strings or attributes from a `Map` now skip keys that are objects, instead of calling their methods. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442))
- `check` reports template names that rendering rejects, such as `""` or `"../x"`. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- `check` no longer warns about variables inside `with data`. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- Fixed `analyze` crashing on a very long chain before `??`. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- HTML checks are much faster on deeply nested HTML, which could take seconds. ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))
- `kiln format` no longer changes the spacing between words when a trim marker or loop joins lines. ([d9cd556](https://github.com/buildlucid/kiln/commit/d9cd55687c063a8488c6453a80849e310ea263ac))
- `kiln format` no longer adds or removes the space before a captured `set` or macro value, or before the line after an include, when that text renders mid-line. ([d9cd556](https://github.com/buildlucid/kiln/commit/d9cd55687c063a8488c6453a80849e310ea263ac))
- Fixed `kiln format` needing a second run when a tag starts on the closing line of another. ([d9cd556](https://github.com/buildlucid/kiln/commit/d9cd55687c063a8488c6453a80849e310ea263ac))
- Fixed `kiln format` leaving a final `\r\n`, and failing on `1 . 5`. ([d9cd556](https://github.com/buildlucid/kiln/commit/d9cd55687c063a8488c6453a80849e310ea263ac))
- `kiln format` is much faster on lines with long runs of spaces and on long files with trailing spaces. ([d9cd556](https://github.com/buildlucid/kiln/commit/d9cd55687c063a8488c6453a80849e310ea263ac))

## 1.7.1

- Supports Node 26 as well as Node 24. ([de608f3](https://github.com/buildlucid/kiln/commit/de608f35b8e5a022eb28e03e8083e8c64f4e3d15))

## 1.7.0

- Cache stores now receive the render's `state` in `get` and `set`, so a store can keep something per request, such as the connection it reads with. See [Cache stores](https://kilnlang.com/docs/tags/cache/#cache-stores). ([2fa3f0a](https://github.com/buildlucid/kiln/commit/2fa3f0a37d8f9b1e5dd51c1ece78e5938998f72e))

## 1.6.0

- New host components. A loader can return a component written in JavaScript with `hostComponent`, such as one made with React or Svelte. ([8d43019](https://github.com/buildlucid/kiln/commit/8d43019e8a0278449232b518d9e0a0f22547d83e))
- `withRender` functions and host components can add HTML to an outlet with `render.addTo`. ([8d43019](https://github.com/buildlucid/kiln/commit/8d43019e8a0278449232b518d9e0a0f22547d83e))
- `generateManifest` takes a `components` list of the files your loader returns as host components. ([8d43019](https://github.com/buildlucid/kiln/commit/8d43019e8a0278449232b518d9e0a0f22547d83e))

## 1.5.0

- New `globals` render option, which adds globals for one render on top of the environment's. ([8560145](https://github.com/buildlucid/kiln/commit/8560145ff40508c0fff2390677bfb75d0d51e306))
- Deferred island manifest entries now record the render's `locale` and `timeZone`, and both are part of the island's id, so ids from earlier versions change. ([8560145](https://github.com/buildlucid/kiln/commit/8560145ff40508c0fff2390677bfb75d0d51e306))

## 1.4.0

- New `builtins` export, which lists Kiln's own function, filter and test names. ([8d99639](https://github.com/buildlucid/kiln/commit/8d99639916ce3dfb920d567ed4de9069ec739cd7))
- New `export` tag. A template can give your code a value without rendering, which `evaluate` works out and `analyze` lists in `exports`. ([1e5cff7](https://github.com/buildlucid/kiln/commit/1e5cff72e7416abbc4695334e405bd38e5986f01))

## 1.3.0

- `analyze` now reports each function call and its arguments in `calls`, with the value of every literal argument. ([72780ec](https://github.com/buildlucid/kiln/commit/72780ec6a827a8d416141b0e8921efa22bcd5a65))

## 1.2.0

- Inserted content is no longer re-indented to line up with its tag. ([46e6cae](https://github.com/buildlucid/kiln/commit/46e6cae3afbbc88ded8a19dcd9018f8559d4e7ce))
- `withRender` now keeps your function's type parameters, and `RenderAware` takes the whole function type. ([08f192c](https://github.com/buildlucid/kiln/commit/08f192cd0fcf7913039bd065d9ced29d5453a73a))

## 1.1.0

- New `KilnFunctions`, `KilnFilters`, `KilnTests` and `KilnGlobals` interfaces. Add your own to them so your editor can show their types. See [Types from TypeScript](https://kilnlang.com/docs/tooling/editors/#types-from-typescript). ([d55ef63](https://github.com/buildlucid/kiln/commit/d55ef63677df3b34ea247f3b9f25562b201a18b0))
- `withRender` now keeps the types of your function's arguments and result. ([d55ef63](https://github.com/buildlucid/kiln/commit/d55ef63677df3b34ea247f3b9f25562b201a18b0))
- Cache tags. A function wrapped in `withRender` can call `render.tagCache("collection:pages")` to tag the `cache` section it runs in. The store's `set` now receives the section's `tags`, so it can clear copies when that data changes. See [Tags](https://kilnlang.com/docs/tags/cache/#tags). ([6a9b26f](https://github.com/buildlucid/kiln/commit/6a9b26f4d8beadc6d04f358e617a11b237a1487e))
- `memoryCache` has a `clear` method, which removes every copy, or those with any of the tags you pass. ([6a9b26f](https://github.com/buildlucid/kiln/commit/6a9b26f4d8beadc6d04f358e617a11b237a1487e))
- Copies saved by an earlier version of Kiln are treated as missing, so each section renders once more and is saved again. ([6a9b26f](https://github.com/buildlucid/kiln/commit/6a9b26f4d8beadc6d04f358e617a11b237a1487e))
- New `@lucidkiln/core/syntax` entry point with Kiln's parser, for editor tools. Its shapes can change in any minor release. ([d55ef63](https://github.com/buildlucid/kiln/commit/d55ef63677df3b34ea247f3b9f25562b201a18b0))

## 1.0.0

- The first stable release. Read the [documentation](https://kilnlang.com/docs/) to get started.
