/**
 * The project's `AGENTS.md` and `CLAUDE.md`, as text the reviewer is handed
 * after the charter.
 *
 * Squiz reads them itself, and every adapter turns its CLI's own discovery
 * off, so both reviewers get the same files and the same bytes of each. Only
 * these two names are read, only from the snapshot's top directory, and only
 * where the file's real path is inside the snapshot.
 *
 * Nothing here throws. A file that cannot be handed is named, with why, in
 * place of its text, so a reviewer is never left thinking the project has none.
 */

import { closeSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";

const NAMES = ["AGENTS.md", "CLAUDE.md"] as const;

/** How much of each file is handed. The reviewer can read the rest with its reading tools. */
export const INSTRUCTION_BOUND_BYTES = 64 * 1024;

/**
 * The instruction files in `snapshot`, ready to follow the charter. Empty where
 * the snapshot holds neither.
 *
 * A file that is a link to the other is handed once, under the name read first.
 */
export function instructionsOf(snapshot: string): string {
  let root: string;
  try {
    root = realpathSync(snapshot);
  } catch {
    return "";
  }
  const handed = new Set<string>();
  const parts: string[] = [];
  for (const name of NAMES) {
    const part = partFor(root, name, handed);
    if (part !== undefined) parts.push(part);
  }
  if (parts.length === 0) return "";
  return `${[
    "# The project's instructions",
    "The project's own instruction files, as the commit under review holds them.",
    ...parts,
  ].join("\n\n")}\n`;
}

/** One file's part, or `undefined` where the file is absent or already handed under the other name. */
function partFor(root: string, name: string, handed: Set<string>): string | undefined {
  const path = join(root, name);
  try {
    lstatSync(path);
  } catch (cause) {
    if (codeOf(cause) === "ENOENT") return undefined;
    return unreadable(name, cause);
  }
  let real: string;
  try {
    real = realpathSync(path);
  } catch (cause) {
    return unreadable(name, cause);
  }
  if (!real.startsWith(`${root}${sep}`)) {
    return `\`${name}\` links outside the commit under review, and is not given here.`;
  }
  if (handed.has(real)) return undefined;
  handed.add(real);

  let read: { readonly bytes: Buffer; readonly cut: boolean };
  try {
    // Checked before opening: opening anything but a file can block.
    if (!statSync(real).isFile()) return `\`${name}\` is not a file, and is not given here.`;
    read = headOf(real);
  } catch (cause) {
    return unreadable(name, cause);
  }
  // Only the part that would be handed is checked, so a huge file is never read to its end.
  if (read.bytes.includes(0)) return `\`${name}\` is not text, and is not given here.`;
  // Streaming holds back a character the bound cut through, rather than
  // decoding its first bytes as a replacement character.
  const text = new TextDecoder("utf-8").decode(read.bytes, { stream: read.cut }).replace(/\n+$/u, "");
  const cut = read.cut
    ? `\n\n\`${name}\` is cut here, at ${INSTRUCTION_BOUND_BYTES / 1024} KiB. Read the file for the rest.`
    : "";
  return `<project_instructions path="${name}">\n${text}${cut}\n</project_instructions>`;
}

/** The file's first `INSTRUCTION_BOUND_BYTES`, and whether there was more. */
function headOf(file: string): { readonly bytes: Buffer; readonly cut: boolean } {
  const buffer = Buffer.alloc(INSTRUCTION_BOUND_BYTES + 1);
  const descriptor = openSync(file, "r");
  try {
    let filled = 0;
    while (filled < buffer.length) {
      const got = readSync(descriptor, buffer, filled, buffer.length - filled, null);
      if (got === 0) break;
      filled += got;
    }
    const cut = filled > INSTRUCTION_BOUND_BYTES;
    return { bytes: buffer.subarray(0, Math.min(filled, INSTRUCTION_BOUND_BYTES)), cut };
  } finally {
    closeSync(descriptor);
  }
}

function unreadable(name: string, cause: unknown): string {
  return `\`${name}\` could not be read, and is not given here: ${cause instanceof Error ? cause.message : String(cause)}`;
}

function codeOf(cause: unknown): unknown {
  return typeof cause === "object" && cause !== null ? (cause as { code?: unknown }).code : undefined;
}
