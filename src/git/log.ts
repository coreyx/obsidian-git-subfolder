/**
 * Command log and redaction. Every Git invocation is recorded here so that
 * tests can assert which commands ran against the parent repository, and so
 * that diagnostics can be copied without leaking secrets or local paths.
 */

/** Which repository a command acted on; used to audit parent-repository safety. */
export type CommandTarget = "parent" | "nested" | "tool" | "other";

/** One recorded invocation. `args` are redacted before storage. */
export interface LogEntry {
  time: number;
  target: CommandTarget;
  args: string[];
  code: number | null;
  ms: number;
}

/** Strings to replace in any text shown to the user or copied as diagnostics. */
export interface RedactionContext {
  /** Absolute vault path, replaced with `<vault>`. */
  vaultPath?: string;
  /** Home directory, replaced with `~`. */
  homePath?: string;
}

/**
 * Removes credentials from URLs and local absolute paths from text.
 * @param text Arbitrary text (stderr, arguments, diagnostics).
 * @param ctx Local paths to mask.
 */
export function redact(text: string, ctx: RedactionContext = {}): string {
  // userinfo in URLs: scheme://user:token@host -> scheme://host
  let out = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1");
  // Normalise both slash styles before replacing, since Git prints forward slashes on Windows.
  for (const [value, label] of [
    [ctx.vaultPath, "<vault>"],
    [ctx.homePath, "~"],
  ] as const) {
    if (!value) continue;
    const forward = value.replace(/\\/g, "/");
    out = out.split(value).join(label).split(forward).join(label);
  }
  return out;
}

/** Bounded in-memory log of recent Git commands. */
export class CommandLog {
  private entries: LogEntry[] = [];

  /** @param capacity Maximum number of retained entries. */
  constructor(
    private readonly capacity = 500,
    private readonly ctx: RedactionContext = {},
  ) {}

  /** Appends an entry, dropping the oldest when full. */
  add(entry: Omit<LogEntry, "args"> & { args: readonly string[] }): void {
    this.entries.push({ ...entry, args: entry.args.map((a) => redact(a, this.ctx)) });
    if (this.entries.length > this.capacity) this.entries.shift();
  }

  /** Returns a copy of the recorded entries, oldest first. */
  all(): LogEntry[] {
    return [...this.entries];
  }

  /** Entries for one target, for audits such as "nothing forbidden ran on the parent". */
  forTarget(target: CommandTarget): LogEntry[] {
    return this.entries.filter((e) => e.target === target);
  }

  /** Clears the log (tests, and the user's "clear" action). */
  clear(): void {
    this.entries = [];
  }
}
