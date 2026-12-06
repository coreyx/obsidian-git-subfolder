import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { GitRunner } from "../git/runner";

/**
 * Exclude-file editing for independent mode (design D4). Keeping a nested
 * repository out of the vault repository takes exactly one line in
 * `.git/info/exclude` (local to this machine) or `.gitignore` (shared). This
 * module adds and removes that one line and never disturbs any other byte.
 */

/** Which file holds the line. */
export type ExcludeFile = "info-exclude" | "gitignore";

/**
 * The exclude pattern for a repo-relative folder: anchored to the repository
 * root and to directories, with glob characters escaped so a folder called
 * `Notes [draft]*` matches only itself.
 */
export function excludePattern(repoPath: string): string {
  const escaped = repoPath.replace(/\\/g, "\\\\").replace(/[*?[\]]/g, (c) => `\\${c}`);
  return `/${escaped}/`;
}

/**
 * Absolute path of the exclude file. `info/exclude` is located by Git itself
 * (`rev-parse --git-path`), which stays correct for linked worktrees and a
 * relocated git directory.
 */
export async function excludeFilePath(runner: GitRunner, repoRoot: string, which: ExcludeFile): Promise<string> {
  if (which === "gitignore") return join(repoRoot, ".gitignore");
  const { stdout } = await runner.run({ cwd: repoRoot, args: ["rev-parse", "--git-path", "info/exclude"], target: "other", readOnly: true });
  return resolve(repoRoot, stdout.trim());
}

/** The change that would be made, for the confirmation screen (REQ-9.0.11). */
export interface ExcludeChange {
  file: string;
  line: string;
  /** False when the exact line is already present. */
  willChange: boolean;
}

/** Reads a file, treating a missing one as empty. */
async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
}

/** Index where `line` starts as a whole line, searching from the end; -1 if absent. */
function lastLineIndex(text: string, line: string): number {
  let from = text.length;
  for (;;) {
    const i = text.lastIndexOf(line, from);
    if (i < 0) return -1;
    const before = i === 0 || text[i - 1] === "\n";
    const afterIdx = i + line.length;
    const after = afterIdx === text.length || text[afterIdx] === "\n" || (text[afterIdx] === "\r" && text[afterIdx + 1] === "\n");
    if (before && after) return i;
    if (i === 0) return -1;
    from = i - 1;
  }
}

/** Shows what adding `line` would do, without writing. */
export async function previewAdd(file: string, line: string): Promise<ExcludeChange> {
  const text = await readText(file);
  return { file, line, willChange: lastLineIndex(text, line) < 0 };
}

/**
 * Appends `line` unless the exact line is already present. Existing content
 * is kept byte for byte: the file's line-ending style is reused, and a file
 * that had no final newline still has none afterwards.
 * @returns whether the file changed.
 */
export async function addLine(file: string, line: string): Promise<boolean> {
  const text = await readText(file);
  if (lastLineIndex(text, line) >= 0) return false;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const next = text === "" ? `${line}${eol}` : text.endsWith("\n") ? `${text}${line}${eol}` : `${text}${eol}${line}`;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, next, "utf8");
  return true;
}

/**
 * Removes exactly one occurrence of `line` (the last, which is the one this
 * plugin appended), together with its line break, and nothing else.
 * @returns whether the file changed.
 */
export async function removeLine(file: string, line: string): Promise<boolean> {
  const text = await readText(file);
  const i = lastLineIndex(text, line);
  if (i < 0) return false;
  const end = i + line.length;
  let next: string;
  if (text.startsWith("\r\n", end)) next = text.slice(0, i) + text.slice(end + 2);
  else if (text[end] === "\n") next = text.slice(0, i) + text.slice(end + 1);
  else {
    // The line was last with no final newline: drop the break that preceded it instead.
    let start = i;
    if (text.endsWith("\r\n", i)) start = i - 2;
    else if (text[i - 1] === "\n") start = i - 1;
    next = text.slice(0, start) + text.slice(end);
  }
  await writeFile(file, next, "utf8");
  return true;
}
