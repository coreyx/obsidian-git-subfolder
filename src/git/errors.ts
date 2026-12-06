/**
 * Error model for Git invocations. Git reports failures as free text on
 * stderr; classifying that text once, here, lets the UI show one clear
 * explanation per kind instead of dumping raw output.
 */

/** The categories the UI distinguishes. `Unknown` always keeps the raw output. */
export type GitErrorKind =
  | "NotFound"
  | "NotARepo"
  | "Auth"
  | "RemoteUnreachable"
  | "NonFastForward"
  | "MergeConflict"
  | "DirtyTree"
  | "Locked"
  | "NoUpstream"
  | "SubtreeMissing"
  | "NothingToCommit"
  | "NoIdentity"
  | "Timeout"
  | "Cancelled"
  | "Blocked"
  | "Unknown";

/** A failed Git invocation, carrying everything needed to explain it. */
export class GitError extends Error {
  /**
   * @param kind Classified category.
   * @param stderr Raw standard error (unredacted; redact before display).
   * @param args The Git arguments that failed (for the command log and diagnostics).
   * @param code Process exit code, or null when the process did not exit normally.
   */
  constructor(
    public readonly kind: GitErrorKind,
    message: string,
    public readonly stderr: string = "",
    public readonly args: readonly string[] = [],
    public readonly code: number | null = null,
  ) {
    super(message);
    this.name = "GitError";
  }
}

/** Ordered rules: the first matching pattern wins, so put specific ones first. */
const RULES: ReadonlyArray<[RegExp, GitErrorKind]> = [
  [/index\.lock|Unable to create '.*\.lock'|another git process/i, "Locked"],
  [/not a git repository/i, "NotARepo"],
  [/is not a git command|'subtree' is not a git command|git: 'subtree'/i, "SubtreeMissing"],
  [/terminal prompts disabled|Authentication failed|could not read Username|could not read Password|Permission denied \(publickey|invalid credentials|HTTP Basic: Access denied|403|401/i, "Auth"],
  [/not possible to fast-forward|Diverging branches|non-fast-forward|\[rejected\]|fetch first|tip of your current branch is behind|Updates were rejected/i, "NonFastForward"],
  [/CONFLICT|Automatic merge failed|unmerged files|Merge conflict/i, "MergeConflict"],
  [/working tree has modifications|would be overwritten|Please commit your changes or stash|local changes/i, "DirtyTree"],
  [/no upstream|has no upstream branch|no tracking information|no such ref was fetched/i, "NoUpstream"],
  [/nothing to commit|no changes added to commit|nothing added to commit/i, "NothingToCommit"],
  [/Could not resolve host|unable to access|Connection (refused|timed out|reset)|Could not read from remote|does not appear to be a git repository|Repository not found|not found\b.*repository|Network is unreachable/i, "RemoteUnreachable"],
];

/**
 * Maps Git's stderr to an error kind.
 * @param stderr Raw standard error text (locale is forced to C by the runner).
 */
export function classifyStderr(stderr: string): GitErrorKind {
  for (const [pattern, kind] of RULES) {
    if (pattern.test(stderr)) return kind;
  }
  return "Unknown";
}

/** One-line, user-facing explanation per kind. Raw output stays behind a disclosure. */
export function explain(kind: GitErrorKind): string {
  switch (kind) {
    case "NotFound":
      return "Git was not found. Set its location in the plugin settings.";
    case "NotARepo":
      return "This folder is not a Git repository.";
    case "Auth":
      return "Git could not authenticate. Set up your credential helper or SSH agent, then try again.";
    case "RemoteUnreachable":
      return "The remote could not be reached. Check the address and your network.";
    case "NonFastForward":
      return "The remote has newer commits. Pull first, then push again.";
    case "MergeConflict":
      return "The merge has conflicts. Resolve the listed files, or abort the merge.";
    case "DirtyTree":
      return "Uncommitted changes are in the way. Commit or discard them first.";
    case "Locked":
      return "Another Git process is using this repository. Wait for it to finish and try again.";
    case "NoUpstream":
      return "This branch has no upstream branch yet.";
    case "SubtreeMissing":
      return "This Git installation does not include the subtree command.";
    case "NothingToCommit":
      return "There is nothing to commit.";
    case "NoIdentity":
      return "Git needs your name and email before it can commit. Set user.name and user.email in your Git configuration (for example: git config --global user.name \"Your Name\").";
    case "Timeout":
      return "Git took too long and was stopped.";
    case "Cancelled":
      return "The operation was cancelled.";
    case "Blocked":
      return "This command was blocked to protect your vault repository.";
    default:
      return "Git reported an error.";
  }
}

/** A problem with what the user asked for (not a Git failure), such as an empty commit message. */
export class UserError extends Error {
  /** @param message Text safe to show directly to the user. */
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}
