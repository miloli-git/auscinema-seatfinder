/**
 * Checks that a tag may be released and prints its section of CHANGELOG.md, which becomes the notes.
 *
 *   node scripts/release-notes.mjs v1.1.0
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Returns the notes, or throws with the reason this tag must not be released. */
export function releaseNotes(tag, packageVersion, changelog) {
  if (!/^v\d+\.\d+\.\d+(-rc\.\d+)?$/.test(tag)) {
    throw new Error(`"${tag}" is not a release tag. Use v1.2.3 or v1.2.3-rc.1`);
  }
  const version = tag.slice(1);
  if (version !== packageVersion) {
    throw new Error(`tag ${tag} does not match package.json, which says ${packageVersion}`);
  }
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const rest = lines.slice(start + 1);
  // The section ends at the next version, or at the link list that closes the file.
  const end = rest.findIndex((line) => line.startsWith("## ") || /^\[[^\]]+\]: /.test(line));
  const notes = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
  if (!notes) throw new Error(`the CHANGELOG.md section for ${version} is empty`);
  return notes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  try {
    console.log(releaseNotes(process.argv[2] ?? "", JSON.parse(read("package.json")).version, read("CHANGELOG.md")));
  } catch (err) {
    console.error(`release: ${err.message}`);
    process.exitCode = 1;
  }
}
