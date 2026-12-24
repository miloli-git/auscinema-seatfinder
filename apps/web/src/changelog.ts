/** One released version, for "What's new". */
export interface Release {
  version: string;
  /** YYYY-MM-DD */
  date: string;
  /** The section's opening paragraph, or the first sentence of its first three entries. */
  summary: string[];
}

const HEADING = /^## \[(\d+\.\d+\.\d+)\]\D+(\d{4}-\d{2}-\d{2})\s*$/;
const ENTRIES_SHOWN = 3;

const plain = (markdown: string): string =>
  markdown
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s*\(#\d[^)]*\)/g, "")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

const firstSentence = (text: string): string => /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;

function summarise(lines: readonly string[]): string[] {
  const body = lines.join("\n").trim();
  const intro = body.split(/\n\s*\n|\n(?=#|- )/)[0]!;
  if (intro && !/^(#|- )/.test(intro)) return [plain(intro)];
  return body
    .split(/\n(?=- |#|\s*\n)/)
    .map((block) => block.trim())
    .filter((block) => block.startsWith("- "))
    .slice(0, ENTRIES_SHOWN)
    .map((entry) => firstSentence(plain(entry.slice(2))));
}

/** The newest releases in CHANGELOG.md. Unreleased work and release candidates are left out. */
export function newestReleases(changelog: string, count: number): Release[] {
  const lines = changelog.split(/\r?\n/);
  const releases: Release[] = [];
  for (let i = 0; i < lines.length && releases.length < count; i++) {
    const [, version, date] = HEADING.exec(lines[i]!) ?? [];
    if (!version || !date) continue;
    const rest = lines.slice(i + 1);
    const end = rest.findIndex((line) => line.startsWith("## ") || /^\[[^\]]+\]: /.test(line));
    const summary = summarise(end === -1 ? rest : rest.slice(0, end));
    if (summary.length === 0) throw new Error(`CHANGELOG.md says nothing about ${version}`);
    releases.push({ version, date, summary });
  }
  if (releases.length === 0) throw new Error("CHANGELOG.md has no released version");
  return releases;
}
