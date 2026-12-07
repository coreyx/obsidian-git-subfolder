import { spawn, type ChildProcess } from "node:child_process";
import { GitError, classifyStderr, explain } from "./errors";
import { Limiter } from "./limiter";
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

/** Options for running a program other than Git, such as the GitHub CLI. */
export interface ToolOptions {
  cwd?: string;
  /** Aborts the process and its children. */
  signal?: AbortSignal;
  /** Milliseconds before the process is killed. Default 30000. */
  timeoutMs?: number;
  /** What to record in the command log instead of `args`, so a repository name or token never reaches it. */
  logArgs?: readonly string[];
  /** Extra environment variables for this call. */
  env?: Record<string, string>;
}

/** Why a tool could not give an answer. A non-zero exit is not one of these; the caller reads `code`. */
export class ToolError extends Error {
  /** @param kind `NotFound` when the program is missing, else `Timeout`, `Cancelled`, `Overflow` or `Unknown`. */
  constructor(readonly kind: "NotFound" | "Timeout" | "Cancelled" | "Overflow" | "Unknown", message: string) {
    super(message);
    this.name = "ToolError";
  }
}

/** Largest output a tool may produce before it is stopped (8 MiB). */
const TOOL_MAX_BUFFER = 8 * 1024 * 1024;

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
  /** Most Git processes running at once across every folder. Default 6. */
  maxParallel?: number;
}

const MAX_BUFFER = 64 * 1024 * 1024;

/**
 * Runs the system `git` executable. All Git access in the plugin funnels
 * through this class so that environment hygiene, cancellation, logging and
 * error classification are uniform.
 */
export class GitRunner {
  private readonly limiter: Limiter;

  /** @param config Shared executable path, log and base environment. */
  constructor(private config: RunnerConfig) {
    this.limiter = new Limiter(config.maxParallel ?? 6);
  }

  /** Changes how many Git processes may run at once. */
  setMaxParallel(max: number): void {
    this.limiter.setMax(max);
  }

  /** How many Git processes are running now; used by tests and the benchmark. */
  get activeCount(): number {
    return this.limiter.active;
  }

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
    // Waiting for a slot does not count against the command's own timeout, which starts at spawn.
    try {
      return await this.limiter.run(() => this.execute(options), options.signal);
    } catch (e) {
      if (!(e instanceof GitError) && options.signal?.aborted) throw new GitError("Cancelled", explain("Cancelled"), "", options.args);
      throw e;
    }
  }

  private async execute(options: RunOptions): Promise<RunResult> {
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

  /**
   * Runs a program other than Git, with the same discipline as Git calls: an
   * argument array and no shell, a timeout, cancellation that kills the whole
   * process tree, and an environment that can never wait for a prompt.
   * @returns the output and exit code. A non-zero exit is returned, not thrown.
   * @throws ToolError when the program is missing, times out, is cancelled or floods its output.
   */
  async runTool(exe: string, args: readonly string[], options: ToolOptions = {}): Promise<RunResult> {
    const started = Date.now();
    if (options.signal?.aborted) throw new ToolError("Cancelled", "Cancelled.");
    const env: NodeJS.ProcessEnv = {
      ...(this.config.baseEnv ?? process.env),
      // Tools such as gh must fail and explain rather than ask a question nobody can answer.
      GH_PROMPT_DISABLED: "1",
      GIT_TERMINAL_PROMPT: "0",
      NO_COLOR: "1",
      LC_ALL: "C",
      ...options.env,
    };
    const record = (code: number | null): void =>
      this.config.log.add({ time: started, target: "tool", args: options.logArgs ?? args, code, ms: Date.now() - started });

    return await new Promise<RunResult>((resolve, reject) => {
      let child: ChildProcess;
      try {
        child = spawn(exe, [...args], { cwd: options.cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
      } catch (e) {
        reject(new ToolError("NotFound", String(e)));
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
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const onAbort = (): void => {
        abortKind = "Cancelled";
        void killTree(child);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        abortKind = "Timeout";
        void killTree(child);
      }, options.timeoutMs ?? 30000);
      const collect = (bucket: Buffer[]) => (chunk: Buffer) => {
        size += chunk.length;
        if (size > TOOL_MAX_BUFFER) {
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
          record(null);
          reject(new ToolError(e.code === "ENOENT" ? "NotFound" : "Unknown", e.code === "ENOENT" ? "The program was not found." : e.message));
        });
      });
      child.on("close", (code) => {
        finish(() => {
          record(code);
          if (abortKind) reject(new ToolError(abortKind, abortKind === "Overflow" ? "The program produced more output than the plugin can handle." : abortKind === "Timeout" ? "The program took too long." : "Cancelled."));
          else resolve({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), code: code ?? -1 });
        });
      });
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
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}
