import type { ChildProcess } from "node:child_process";
import { GitError, classifyStderr, explain } from "./errors";
import { CommandLog, type CommandTarget } from "./log";

/** Options for a single Git invocation. */
export interface RunOptions {
  /** Working directory (`-C` semantics). */
  cwd: string;
  /** Arguments after `git`, never a shell string (REQ-1.0.1). */
  args: readonly string[];
  /** Which repository this acts on, for auditing. */
  target: CommandTarget;
  /** Data written to standard input (for example a NUL-separated pathspec list). */
  stdin?: string | Buffer;
  /** Aborts the process and its children. */
  signal?: AbortSignal;
  /** Milliseconds before the process is killed; null disables the timeout. Default 60000. */
  timeoutMs?: number | null;
  /** Read-only calls take no optional locks (REQ-9.0.6). */
  readOnly?: boolean;
  /** Return non-zero exits instead of throwing (the caller inspects `code`). */
  allowFailure?: boolean;
  /** Extra environment variables for this call. */
  env?: Record<string, string>;
}

/** Result of a finished invocation. */
export interface RunResult {
  stdout: string;
  stderr: string;
  /** Exit code (0 on success). */
  code: number;
}

/** Configuration shared by every invocation. */
export interface RunnerConfig {
  /** Path or name of the git executable. */
  gitPath: string;
  log: CommandLog;
  /** Base environment, defaulting to `process.env`. Tests inject isolation here. */
  baseEnv?: NodeJS.ProcessEnv;
}

const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Runs the system `git` executable. All Git access in the plugin funnels
 * through this class so that environment hygiene, cancellation, logging and
 * error classification are uniform.
 */
export class GitRunner {
  /** @param config Shared executable path, log and base environment. */
  constructor(private config: RunnerConfig) {}

  /** Updates the executable path after the user changes the setting. */
  setGitPath(gitPath: string): void {
    this.config = { ...this.config, gitPath };
  }

  /** The shared command log. */
  get log(): CommandLog {
    return this.config.log;
  }

  /**
   * Runs git and resolves with its output.
   * @throws GitError on a non-zero exit (unless `allowFailure`), timeout, cancellation or spawn failure.
   */
  async run(options: RunOptions): Promise<RunResult> {
    // Loaded lazily so a mobile load of the bundle cannot crash (REQ-1.0.8).
    const { spawn } = await import("node:child_process");
    const started = Date.now();
    const args = [
      ...(options.readOnly ? ["--no-optional-locks"] : []),
      "-c",
      "core.quotepath=false",
      ...options.args,
    ];
    const env: NodeJS.ProcessEnv = {
      ...(this.config.baseEnv ?? process.env),
      // Never block on a credential prompt (REQ-11.0.3); fail and explain instead.
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
      // English stderr, so error classification is locale independent.
      LC_ALL: "C",
      ...(options.readOnly ? { GIT_OPTIONAL_LOCKS: "0" } : {}),
      ...options.env,
    };

    if (options.signal?.aborted) {
      throw new GitError("Cancelled", explain("Cancelled"), "", options.args);
    }

    return await new Promise<RunResult>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(this.config.gitPath, args, {
          cwd: options.cwd,
          env,
          windowsHide: true,
          // A process group on POSIX lets us kill git's children (subtree is a shell script).
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
      } catch (e) {
        reject(new GitError("NotFound", explain("NotFound"), String(e), options.args));
        return;
      }

      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let size = 0;
      let settled = false;
      let abortKind: "Timeout" | "Cancelled" | "Overflow" | null = null;

      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const onAbort = (): void => {
        abortKind = "Cancelled";
        void killTree(child);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const timeoutMs = options.timeoutMs === undefined ? 60000 : options.timeoutMs;
      const timer =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              abortKind = "Timeout";
              void killTree(child);
            }, timeoutMs);

      const collect = (bucket: Buffer[]) => (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BUFFER) {
          abortKind = "Overflow";
          void killTree(child);
          return;
        }
        bucket.push(chunk);
      };
      child.stdout?.on("data", collect(out));
      child.stderr?.on("data", collect(err));

      child.on("error", (e: NodeJS.ErrnoException) => {
        finish(() => {
          const kind = e.code === "ENOENT" ? "NotFound" : "Unknown";
          this.record(options, args, null, started);
          reject(new GitError(kind, explain(kind), String(e.message), options.args));
        });
      });

      child.on("close", (code) => {
        finish(() => {
          const stdout = Buffer.concat(out).toString("utf8");
          const stderr = Buffer.concat(err).toString("utf8");
          this.record(options, args, code, started);
          if (abortKind === "Timeout" || abortKind === "Cancelled") {
            reject(new GitError(abortKind, explain(abortKind), stderr, options.args, code));
          } else if (abortKind === "Overflow") {
            reject(new GitError("Unknown", "Git produced more output than the plugin can handle.", "", options.args, code));
          } else if (code === 0 || options.allowFailure) {
            resolve({ stdout, stderr, code: code ?? -1 });
          } else {
            const kind = classifyStderr(stderr + stdout);
            reject(new GitError(kind, explain(kind), stderr || stdout, options.args, code));
          }
        });
      });

      // EPIPE is expected when git exits before reading all of stdin.
      child.stdin?.on("error", () => undefined);
      if (options.stdin !== undefined) child.stdin?.write(options.stdin);
      child.stdin?.end();
    });
  }

  /** Records the invocation in the shared log. */
  private record(
    options: RunOptions,
    args: readonly string[],
    code: number | null,
    started: number,
  ): void {
    this.config.log.add({
      time: started,
      target: options.target,
      args,
      code,
      ms: Date.now() - started,
    });
  }
}

/**
 * Kills a process and everything it started. A plain `kill` would leave the
 * grandchildren of `git subtree` (a shell script) running.
 */
async function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    const { spawn } = await import("node:child_process");
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}
