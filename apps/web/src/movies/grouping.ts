// One film across chains (#61). Display-side only: every entry keeps its own movieKey, and nothing
// here is fuzzy. Words are never dropped, so "(Hindi)" or "Marathon" keeps a version apart.

import { TITLE_OVERRIDES, type TitleOverride } from "./titleOverrides";
import type { CatalogTitle } from "./types";

/**
 * Case, spaces, apostrophes, hyphens and punctuation removed as differences: "Disney’s Hexed" and
 * "Disney's Hexed" match, as do "Focker-in-Law" and "Focker In-Law". A title made only of symbols
 * keeps them, so it cannot match every other one.
 */
export function normalizeTitle(title: string): string {
  // First, because NFKC turns this accent into a space and a combining mark.
  const plain = title.replace(/´/g, "'").normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  const words = plain
    .replace(/['’‘ʼ`´]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim();
  return words || plain;
}

export interface TitleGroup {
  /** Unique per group. The normalised title, plus the movieKey for a chain's extra entry. */
  key: string;
  /** first entry's title, used for display */
  displayTitle: string;
  entries: CatalogTitle[];
}

interface Bucket {
  entries: CatalogTitle[];
  sameChain: boolean;
}

/** The busiest entry of a chain is its main listing; the movieKey settles ties whatever the order. */
function isMainListing(a: CatalogTitle, b: CatalogTitle): boolean {
  return a.sessionCount !== b.sessionCount ? a.sessionCount > b.sessionCount : a.movieKey < b.movieKey;
}

/**
 * Groups one film's entries across chains. Two entries from the same chain stay separate unless an
 * override allows it: the busiest joins the other chains and the rest become their own groups.
 */
export function groupTitles(
  titles: readonly CatalogTitle[],
  overrides: readonly TitleOverride[] = TITLE_OVERRIDES,
): TitleGroup[] {
  const canonical = new Map<string, { key: string; sameChain: boolean }>();
  for (const o of overrides) {
    const keys = o.titles.map(normalizeTitle);
    for (const k of keys) canonical.set(k, { key: keys[0]!, sameChain: o.sameChain ?? false });
  }

  const buckets = new Map<string, Bucket>();
  for (const t of titles) {
    const normalized = normalizeTitle(t.title);
    const match = canonical.get(normalized);
    // A blank title says nothing about which film it is, so it never matches another blank one.
    const key = normalized === "" ? t.movieKey : (match?.key ?? normalized);
    const bucket = buckets.get(key);
    if (bucket) bucket.entries.push(t);
    else buckets.set(key, { entries: [t], sameChain: match?.sameChain ?? false });
  }

  const groups: TitleGroup[] = [];
  for (const [key, { entries, sameChain }] of buckets) {
    const main = new Map<string, CatalogTitle>();
    for (const e of entries) {
      const current = main.get(e.chain);
      if (!current || isMainListing(e, current)) main.set(e.chain, e);
    }
    const joined = sameChain ? entries : entries.filter((e) => main.get(e.chain) === e);
    groups.push({ key, displayTitle: joined[0]!.title.trim(), entries: joined });
    for (const e of entries) {
      if (!joined.includes(e)) groups.push({ key: `${key}#${e.movieKey}`, displayTitle: e.title.trim(), entries: [e] });
    }
  }
  return groups;
}

/** Matches any chain's spelling of the film, with or without its punctuation (Screen 0 search). */
export function matchesSearch(group: TitleGroup, query: string): boolean {
  const raw = query.trim().toLowerCase();
  if (!raw) return true;
  const normalized = normalizeTitle(query);
  return group.entries.some(
    (e) => e.title.toLowerCase().includes(raw) || normalizeTitle(e.title).includes(normalized),
  );
}
