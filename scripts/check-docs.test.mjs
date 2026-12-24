import assert from "node:assert/strict";
import { test } from "node:test";
import { findBrokenLinks, findPrivate, headingIds } from "./check-docs.mjs";

// Built from parts so this file does not trip the check it tests.
const join = (...parts) => parts.join("");
const rules = (text, file = "docs/a.md") => findPrivate(file, text).map((h) => h.rule);

test("private shapes fail", () => {
  assert.deepEqual(rules(join("ssh me@192.", "168.7.8")), ["private address"]);
  assert.deepEqual(rules(join("at 10.", "1.2.3:5432")), ["private address"]);
  assert.deepEqual(rules(join("at 172.", "20.0.5, then")), ["private address"]);
  assert.deepEqual(rules(join("at 10.", "1.2.3.")), ["private address"]);
  assert.deepEqual(rules(join("http://box.", "lan:8080")), ["private host name"]);
  assert.deepEqual(rules(join("in `C", ":\\code\\app`")), ["Windows drive path"]);
  assert.deepEqual(rules(join("in C", ":/code/app")), ["Windows drive path"]);
  assert.deepEqual(rules(join("\"C", ":\\\\code\"")), ["Windows drive path"]);
  assert.deepEqual(rules(join("cd /", "mnt/pool/app")), ["server path"]);
  assert.deepEqual(rules(join("host:/", "home/me/app")), ["server path"]);
  assert.deepEqual(rules(join("see [", "[Some Note|alias]]")), ["vault link"]);
  assert.deepEqual(rules(join("a 10.", "1.2.3 b 10.", "1.2.4")), ["private address", "private address"]);
});

test("ordinary text passes", () => {
  assert.deepEqual(rules("http://127.0.0.1:3001 and http://localhost:8080 and 0.0.0.0"), []);
  assert.deepEqual(rules("version 1.10.2.3 and 11.10.1.2.3"), []);
  assert.deepEqual(rules(join("trusted: 10.", "0.0.0/8 192.", "168.0.0/16")), []);
  assert.deepEqual(rules("https://example.org/home/page"), []);
  assert.deepEqual(rules('new Map([["a", 1]])'), []);
  assert.deepEqual(rules("[[ -f x ]] and [[1](a.md)]"), []);
});

test("a host address with a prefix length still fails", () => {
  assert.deepEqual(rules(join("192.", "168.7.8/24")), ["private address"]);
});

test("example addresses are allowed in tests only", () => {
  const text = join("172.", "18.0.5");
  assert.deepEqual(rules(text, "src/a.test.ts"), []);
  assert.deepEqual(rules(text, "src/a.ts"), ["private address"]);
});

const broken = (files) => findBrokenLinks(Object.keys(files), (f) => files[f]).map((b) => b.target);

test("relative links resolve against tracked files, with case", () => {
  const files = {
    "README.md": "[a](docs/a.md) [dir](docs/) [root](/docs/a.md) ![i](docs/i.png) [web](https://x.org/y)",
    "docs/a.md": "[up](../README.md) [gone](b.md) [case](../readme.md) [out](../../x)\n\n[ref]: ./c.md",
    "docs/i.png": "",
  };
  assert.deepEqual(broken(files), ["b.md", "../readme.md", "../../x", "./c.md"]);
});

test("heading links must exist", () => {
  const files = { "a.md": "# One & two\n[ok](#one--two) [ok](b.md#x) [bad](b.md#y)", "b.md": "## `x`" };
  assert.deepEqual(broken(files), ["b.md#y"]);
  assert.deepEqual([...headingIds("# A\n# A\n```\n# not a heading\n```")], ["a", "a-1"]);
});

test("code samples and HTML templates are not links", () => {
  const files = {
    "a.md": "`[x](nope.md)`\n\n```md\n[x](nope.md)\n```\n",
    "p.html": '<a href="${file}"></a><script src="/src/main.tsx"></script><a href="gone.html"></a>',
  };
  assert.deepEqual(broken(files), ["gone.html"]);
});
