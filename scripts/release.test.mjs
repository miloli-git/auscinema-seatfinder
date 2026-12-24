import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { releaseNotes } from "./release-notes.mjs";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

const CHANGELOG = `# Changelog

## [Unreleased]

- Not out yet

## [1.1.0] - 2026-01-02

### Added
- A thing

## [1.0.0] - 2026-01-01

- First

[1.0.0]: https://example.test/1.0.0
`;

test("the notes are exactly the section for that version", () => {
  assert.equal(releaseNotes("v1.1.0", "1.1.0", CHANGELOG), "### Added\n- A thing");
  assert.equal(releaseNotes("v1.0.0", "1.0.0", CHANGELOG.replaceAll("\n", "\r\n")), "- First");
});

test("a tag that must not be released is refused", () => {
  assert.throws(() => releaseNotes("v1.1.0", "1.0.0", CHANGELOG), /does not match package\.json/);
  assert.throws(() => releaseNotes("v1.2.0", "1.2.0", CHANGELOG), /no section for 1\.2\.0/);
  assert.throws(() => releaseNotes("v1.1.0-rc.1", "1.1.0-rc.1", CHANGELOG), /no section/);
  assert.throws(() => releaseNotes("v1.1.0-dev", "1.1.0-dev", CHANGELOG), /not a release tag/);
  assert.throws(() => releaseNotes("v1.1.0", "1.1.0", "## [1.1.0]\n\n## [1.0.0]\n- First"), /is empty/);
});

test("the version in the lockfile is the one in package.json", () => {
  const { version } = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  assert.deepEqual([lock.version, lock.packages[""].version], [version, version]);
});

test("the Dockerfiles use the Node version in package.json", () => {
  const major = JSON.parse(read("package.json")).engines.node.replace(".x", "");
  for (const file of ["deploy/api.Dockerfile", "deploy/web.Dockerfile"]) {
    for (const [, used] of read(file).matchAll(/^FROM node:(\S+)/gm)) assert.equal(used, `${major}-alpine`, file);
  }
});

test("the deploy script and compose file name the same images", () => {
  const image = read("scripts/deploy.sh").match(/^IMAGE=(\S+)$/m)[1];
  const compose = read("deploy/docker-compose.yml");
  for (const service of ["api", "web"]) assert.ok(compose.includes(`"${image}-${service}:\${SEATFINDER_VERSION:-local-\${COMPOSE_PROJECT_NAME}}"`));
});
