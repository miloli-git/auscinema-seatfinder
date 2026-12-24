// Fails when a tracked file carries a private address or path, or a Markdown or HTML file links to a
// file or heading that does not exist. Rules match shapes only, so no private value is written here.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DOC = /\.(md|html)$/;
const TEST = /\.(test|spec)\.[a-z]+$/;
// The reserved ranges themselves are public facts and appear in proxy settings.
const RESERVED_RANGE = /^(10\.0\.0\.0\/8|172\.16\.0\.0\/12|192\.168\.0\.0\/16|100\.64\.0\.0\/10)$/;

const RULES = [
  {
    name: "private address",
    pattern:
      /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?:\/\d{1,2})?(?![\d.]*\d)/g,
    // Tests need example addresses to prove proxy handling.
    applies: (file) => !TEST.test(file),
    allow: RESERVED_RANGE,
  },
  { name: "private host name", pattern: /https?:\/\/[\w.-]+\.(?:local|lan|home\.arpa)\b/g },
  { name: "Windows drive path", pattern: /(?<![A-Za-z0-9_])[A-Za-z]:(?:\\+|\/(?!\/))[\w.$-]+/g },
  { name: "server path", pattern: /(?<![\w.~-])\/(?:mnt|Volumes|Users|home)\/[\w.$-]+/g },
  { name: "vault link", pattern: /obsidian:\/\/\S*|\.claude\/memory\/\S*/g },
  { name: "vault link", pattern: /\[\[(?=[^\s[\]"'`{(])[^[\]\n]+\]\]/g, applies: (file) => file.endsWith(".md") },
];

// Owned by another change. Each entry excuses one hit; delete it once the text is gone.
const KNOWN = [{ file: "deploy/README.md", rule: "server path" }];

export function findPrivate(file, text) {
  const hits = [];
  text.split("\n").forEach((line, i) => {
    for (const { name, pattern, applies, allow } of RULES) {
      if (applies && !applies(file)) continue;
      for (const [match] of line.matchAll(pattern)) {
        if (!allow?.test(match)) hits.push({ file, line: i + 1, rule: name, match });
      }
    }
  });
  return hits;
}

const blank = (s) => s.replace(/[^\n]/g, " ");
const withoutFences = (text) => text.replace(/^ {0,3}(```+|~~~+)[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, blank);

// GitHub's heading ids: lower case, punctuation dropped, spaces to hyphens, repeats numbered.
export function headingIds(text) {
  const ids = new Set();
  const seen = new Map();
  for (const [, raw] of withoutFences(text).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = raw
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
      .replace(/\s/g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    ids.add(n ? `${base}-${n}` : base);
  }
  for (const [, id] of text.matchAll(/\b(?:id|name)="([^"]+)"/g)) ids.add(id);
  return ids;
}

function linksIn(file, text) {
  const links = [];
  const collect = (source, pattern) => {
    for (const m of source.matchAll(pattern)) {
      links.push({ line: source.slice(0, m.index).split("\n").length, target: m[1] ?? m[2] });
    }
  };
  if (file.endsWith(".md")) {
    const prose = withoutFences(text).replace(/(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, blank);
    collect(prose, /\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g);
    collect(prose, /^ {0,3}\[[^\]]+\]:\s+(?:<([^>\n]+)>|(\S+))/gm);
    collect(prose, /\b(?:href|src)="([^"]+)"/g);
  } else {
    collect(text, /\b(?:href|src)="([^"]+)"/g);
  }
  return links;
}

/** `files` is the full list of tracked paths, `read` returns one file's text. */
export function findBrokenLinks(files, read) {
  // Compared with git's list, not the disk: a Windows disk ignores case, GitHub does not.
  const known = new Set(files);
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) known.add(dir);
  }
  known.add(".");

  const broken = [];
  for (const file of files.filter((f) => DOC.test(f))) {
    for (const { line, target } of linksIn(file, read(file))) {
      if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(target) || target.includes("${")) continue;
      // A leading slash is the repo root in Markdown on GitHub, but the site root in HTML.
      if (target.startsWith("/") && file.endsWith(".html")) continue;
      const [, rawPath, hash] = /^([^#?]*)(?:\?[^#]*)?(?:#(.*))?$/.exec(target);
      let filePath, id;
      try {
        filePath = decodeURIComponent(rawPath);
        id = hash && decodeURIComponent(hash);
      } catch {
        broken.push({ file, line, target });
        continue;
      }
      const resolved = !filePath
        ? file
        : filePath.startsWith("/")
          ? path.posix.normalize(filePath.slice(1) || ".")
          : path.posix.join(path.posix.dirname(file), filePath);
      const clean = resolved.replace(/(.)\/$/, "$1");
      const missing = !known.has(clean);
      const badHeading = !missing && id && clean.endsWith(".md") && !headingIds(read(clean)).has(id);
      if (missing || badHeading) broken.push({ file, line, target });
    }
  }
  return broken;
}

function main() {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const cache = new Map();
  const read = (file) => {
    if (!cache.has(file)) cache.set(file, readFileSync(path.join(root, file), "utf8"));
    return cache.get(file);
  };

  const excuses = [...KNOWN];
  const hits = files
    .filter((file) => !read(file).includes("\0"))
    .flatMap((file) => findPrivate(file, read(file)))
    .filter((hit) => {
      const i = excuses.findIndex((k) => k.file === hit.file && k.rule === hit.rule);
      if (i >= 0) excuses.splice(i, 1);
      return i < 0;
    });
  const broken = findBrokenLinks(files, read);

  // The matched text stays out of the log: CI logs are public too.
  for (const { file, line, rule } of hits) console.error(`${file}:${line} ${rule}`);
  for (const { file, line, target } of broken) console.error(`${file}:${line} broken link: ${target}`);
  for (const { file, rule } of excuses) console.log(`note: the known "${rule}" exception for ${file} can be removed`);
  if (hits.length || broken.length) process.exit(1);
  console.log(`docs:check passed over ${files.length} tracked files`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
