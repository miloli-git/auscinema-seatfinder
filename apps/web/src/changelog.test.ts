import { newestReleases } from "./changelog";

const CHANGELOG = `# Changelog

## [Unreleased]

### Added
- Not out yet.

## [2.1.0-rc.1] - 2026-12-20

- A candidate.

## [2.0.0] - 2026-12-24

**Pick a film and see it
everywhere.** On a phone, use \`Book\` ([docs](https://example.test)).

### Added
- Not in the summary.

## [1.1.0] - 2026-11-02

### Added
- **Book on a phone.** The button stays
  at the bottom.
- Posters, with sorting (#12, #13)

### Fixed
- Times were wrong. They could be hours out.
- A fourth entry.

## [1.0.0] — 2026-07-06
- First
## [0.9.0] - 2026-01-01
- Old

[2.0.0]: https://example.test/2.0.0
`;

it("takes the newest released versions, with a short summary of each", () => {
  const expected = [
    {
      version: "2.0.0",
      date: "2026-12-24",
      summary: ["Pick a film and see it everywhere. On a phone, use Book (docs)."],
    },
    {
      version: "1.1.0",
      date: "2026-11-02",
      summary: ["Book on a phone.", "Posters, with sorting", "Times were wrong."],
    },
    { version: "1.0.0", date: "2026-07-06", summary: ["First"] },
  ];
  expect(newestReleases(CHANGELOG, 3)).toEqual(expected);
  expect(newestReleases(CHANGELOG.replaceAll("\n", "\r\n"), 3)).toEqual(expected);
});

it("stops the build when there is nothing to show", () => {
  expect(() => newestReleases("# Changelog\n\n## [Unreleased]\n", 3)).toThrow(/no released version/);
  expect(() => newestReleases("## [1.0.0] - 2026-07-06\n\n## [0.9.0] - 2026-01-01\n- Old\n", 3)).toThrow(/1\.0\.0/);
});

it("reads the real changelog", () => {
  expect(__RELEASES__).toHaveLength(3);
  for (const release of __RELEASES__) expect(release.summary.join("")).not.toMatch(/[*`#]/);
});
