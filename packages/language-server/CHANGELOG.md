# Changelog

## 1.5.1

- Uses `@lucidkiln/core` 1.11.0, including its fixes for formatting a colon after a conditional without an else and for where errors in unfinished expressions point. ([f08bf98](https://github.com/buildlucid/kiln/commit/f08bf98978f8f3d064bea17cafe74f4eec49cf65)) ([8f614a2](https://github.com/buildlucid/kiln/commit/8f614a2f3c7907f1deacecf629f7b86a5447b78a))

## 1.5.0

- Added support for projects using TypeScript 7.1. Type information, completions and go to definition still work with TypeScript 6 and 7.0. ([0db5de9](https://github.com/buildlucid/kiln/commit/0db5de945dc2dc24e0de3e6de58f40f00fd849b1))
- Updated `vscode-languageserver` to 11.0.2 and `vscode-languageserver-textdocument` to 1.0.16. ([0db5de9](https://github.com/buildlucid/kiln/commit/0db5de945dc2dc24e0de3e6de58f40f00fd849b1))
- Uses `@lucidkiln/core` 1.10.0, including its fixes for standalone blocks and cached sections. ([cfbdb85](https://github.com/buildlucid/kiln/commit/cfbdb854237b9d31fe4c41f2bd18c983aea2c900)) ([67126da](https://github.com/buildlucid/kiln/commit/67126da436af4a62ef214bb1656a4593b0eeb034))

## 1.4.2

- Uses `@lucidkiln/core` 1.8.0, so errors as you type include its new `check` diagnostics, and hover shows the updated docs for `sort`, `stripTags` and `title`. ([254eac3](https://github.com/buildlucid/kiln/commit/254eac3e753257157e3a498452a4fedf5548a442)) ([6096ce6](https://github.com/buildlucid/kiln/commit/6096ce6657632336eb4fcdfbce18ff1234293761))

## 1.4.1

- Supports Node 26 as well as Node 24. ([de608f3](https://github.com/buildlucid/kiln/commit/de608f35b8e5a022eb28e03e8083e8c64f4e3d15))

## 1.4.0

- Host components listed in `components` in `kiln.json` complete by name, with their props when you give a `props` type, and aren't checked as templates. ([8d43019](https://github.com/buildlucid/kiln/commit/8d43019e8a0278449232b518d9e0a0f22547d83e))

## 1.3.0

- Completion and hover docs for the new `export` tag. ([1e5cff7](https://github.com/buildlucid/kiln/commit/1e5cff72e7416abbc4695334e405bd38e5986f01))

## 1.2.0

- Updated `outlet` hover docs. ([46e6cae](https://github.com/buildlucid/kiln/commit/46e6cae3afbbc88ded8a19dcd9018f8559d4e7ce))
- Calls to generic functions now get their type from the arguments. ([08f192c](https://github.com/buildlucid/kiln/commit/08f192cd0fcf7913039bd065d9ced29d5453a73a))
- A literal's type is now its exact value, so `"page"` is `"page"` rather than `string`. ([08f192c](https://github.com/buildlucid/kiln/commit/08f192cd0fcf7913039bd065d9ced29d5453a73a))

## 1.1.0

- Go to definition no longer sends you to the wrong file when a project has no `kiln.json`. Without one, it only finds macros in the same template. ([0541b63](https://github.com/buildlucid/kiln/commit/0541b63f3454db32100fd09de95f9de40f8ded3f))
- Go to definition now underlines the whole template name, such as `layouts/base`, instead of one word of it. ([0541b63](https://github.com/buildlucid/kiln/commit/0541b63f3454db32100fd09de95f9de40f8ded3f))
- Go to definition now works for variables. It goes to the prop, `set`, `for`, macro argument or import that brings the variable into scope. ([d55ef63](https://github.com/buildlucid/kiln/commit/d55ef63677df3b34ea247f3b9f25562b201a18b0))
- Completions for variables now follow Kiln's scope rules, so a loop's variables stop at `endfor`. ([d55ef63](https://github.com/buildlucid/kiln/commit/d55ef63677df3b34ea247f3b9f25562b201a18b0))
- With TypeScript 6 or later, the editor reads the types of your functions, filters, tests, globals and prop types. It completes properties after a dot, shows types and doc comments on hover, and goes to the TypeScript source. See [Types from TypeScript](https://kilnlang.com/docs/tooling/editors/#types-from-typescript). ([d55ef63](https://github.com/buildlucid/kiln/commit/d55ef63677df3b34ea247f3b9f25562b201a18b0))
- Signature help for functions and filters shows their parameters as you type the arguments, with the one you're on highlighted. ([4826410](https://github.com/buildlucid/kiln/commit/482641011fa4da3e127a582dc0ac47df869516b8))
- With TypeScript, the editor completes named arguments such as `limit:` with their types, and warns when an argument doesn't fit its parameter or isn't one the function takes. ([4826410](https://github.com/buildlucid/kiln/commit/482641011fa4da3e127a582dc0ac47df869516b8))

## 1.0.0

- The first release. Read the [editor docs](https://kilnlang.com/docs/tooling/editors/) to get started.
