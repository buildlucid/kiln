import { describe, expect, test } from "vite-plus/test";
import { render } from "../helpers.js";

describe("title", () => {
	test("capitalises each word", async () => {
		expect(await render('{{ "the third man"|title }}')).toBe("The Third Man");
	});

	test("treats hyphens as word breaks but not apostrophes", async () => {
		expect(await render(`{{ "jean-luc o'neil"|title|raw }}`)).toBe(
			"Jean-Luc O'neil",
		);
	});

	test("a word in quotes starts with an upper-case letter", async () => {
		expect(await render(`{{ "the 'quick' fox"|title|raw }}`)).toBe(
			"The 'Quick' Fox",
		);
	});
});

describe("edge cases", () => {
	test("a combining mark doesn't start a word", async () => {
		expect(
			await render("{{ text|title }}", {
				context: { text: "e\u0301cole nai\u0308ve" },
			}),
		).toBe("E\u0301cole Nai\u0308ve");
	});

	test("tags in safe markup don't break a word", async () => {
		expect(await render('{{ "<b>hello</b> wor<i>ld</i>"|raw|title }}')).toBe(
			"<b>Hello</b> Wor<i>ld</i>",
		);
	});

	test("block tags and <br> in safe markup end a word", async () => {
		expect(await render('{{ "<p>one</p><p>two</p>x<br>y"|raw|title }}')).toBe(
			"<p>One</p><p>Two</p>X<br>Y",
		);
	});

	test("table cells, list items and options in safe markup end a word", async () => {
		expect(
			await render(
				'{{ "<table><tr><th>a</th><td>one</td><td>two</td></tr></table><ul><li>x</li><li>y</li></ul><select><option>u</option><option>v</option></select>"|raw|title }}',
			),
		).toBe(
			"<table><tr><th>A</th><td>One</td><td>Two</td></tr></table><ul><li>X</li><li>Y</li></ul><select><option>U</option><option>V</option></select>",
		);
	});

	test("inline, unknown and custom elements in safe markup don't end a word", async () => {
		expect(
			await render(
				`{{ "<b>w</b>ord don'<b>t</b> <my-tag>h</my-tag>i <font>s</font>o"|raw|title }}`,
			),
		).toBe(`<b>W</b>ord Don&#39;<b>t</b> <my-tag>H</my-tag>i <font>S</font>o`);
	});
});
