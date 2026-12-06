import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitRunner } from "../src/git/runner";
import { CommandLog, redact } from "../src/git/log";
import { RepoQueue } from "../src/git/queue";
import { GitError, classifyStderr } from "../src/git/errors";
import { makeRunner } from "./fixtures";

let dir: string;
let runner: GitRunner;
const isolatedEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gsf-runner-"));
  runner = new GitRunner({ gitPath: "git", log: new CommandLog(), baseEnv: isolatedEnv });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("GitRunner", () => {
  it("runs git and returns output", async () => {
    const r = await runner.run({ cwd: dir, args: ["--version"], target: "other" });
    expect(r.stdout).toMatch(/^git version/);
  });

  it("passes arguments with spaces and non-ASCII characters intact", async () => {
    const name = "dir with space é";
    await runner.run({ cwd: dir, args: ["init", "-q", name], target: "other" });
    expect(existsSync(join(dir, name, ".git"))).toBe(true);
  });

  it("does not interpret shell metacharacters in arguments", async () => {
    const name = "a;b&c$(x)";
    await runner.run({ cwd: dir, args: ["init", "-q", name], target: "other" });
    expect(existsSync(join(dir, name, ".git"))).toBe(true);
  });

  it("writes stdin to the process", async () => {
    const r = await runner.run({
      cwd: dir,
      args: ["hash-object", "--stdin"],
      target: "other",
      stdin: "hello\n",
    });
    expect(r.stdout.trim()).toMatch(/^[0-9a-f]{40,64}$/);
  });

  it("throws a classified GitError on failure", async () => {
    const err = await runner.run({ cwd: dir, args: ["status"], target: "other" }).catch((e) => e);
    expect(err).toBeInstanceOf(GitError);
    expect(err.kind).toBe("NotARepo");
  });

  it("returns non-zero exits when allowFailure is set", async () => {
    const r = await runner.run({ cwd: dir, args: ["status"], target: "other", allowFailure: true });
    expect(r.code).not.toBe(0);
  });

  it("reports NotFound for a missing executable", async () => {
    const bad = new GitRunner({ gitPath: "git-does-not-exist", log: new CommandLog() });
    const err = await bad.run({ cwd: dir, args: ["--version"], target: "other" }).catch((e) => e);
    expect(err.kind).toBe("NotFound");
  });

  it("times out and kills a slow command", async () => {
    const err = await runner
      .run({
        cwd: dir,
        args: ["-c", "alias.slow=!sleep 30", "slow"],
        target: "other",
        timeoutMs: 400,
      })
      .catch((e) => e);
    expect(err.kind).toBe("Timeout");
  });

  it("cancels through an AbortSignal, including child processes", async () => {
    const ac = new AbortController();
    const started = Date.now();
    const p = runner
      .run({ cwd: dir, args: ["-c", "alias.slow=!sleep 30", "slow"], target: "other", signal: ac.signal })
      .catch((e) => e);
    setTimeout(() => ac.abort(), 300);
    const err = await p;
    expect(err.kind).toBe("Cancelled");
    expect(Date.now() - started).toBeLessThan(10000);
  });

  it("rejects immediately when the signal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const err = await runner.run({ cwd: dir, args: ["--version"], target: "other", signal: ac.signal }).catch((e) => e);
    expect(err.kind).toBe("Cancelled");
  });

  it("records each call in the log with its target and redacts credentials", async () => {
    await runner.run({ cwd: dir, args: ["init", "-q"], target: "nested" });
    await runner
      .run({ cwd: dir, args: ["ls-remote", "https://user:secret@example.com/r.git"], target: "other", timeoutMs: 2000 })
      .catch(() => undefined);
    const log = runner.log.all();
    expect(log[0]?.target).toBe("nested");
    expect(JSON.stringify(log)).not.toContain("secret");
  });

  it("adds no-optional-locks for read-only calls", async () => {
    await runner.run({ cwd: dir, args: ["init", "-q"], target: "other" });
    await runner.run({ cwd: dir, args: ["status", "--porcelain"], target: "other", readOnly: true });
    expect(runner.log.all().at(-1)?.args).toContain("--no-optional-locks");
  });
});

describe("RepoQueue", () => {
  it("runs tasks for one key strictly in order", async () => {
    const q = new RepoQueue();
    const order: number[] = [];
    const slow = q.enqueue("a", async () => {
      await new Promise((r) => setTimeout(r, 50));
      order.push(1);
    });
    const fast = q.enqueue("a", async () => {
      order.push(2);
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual([1, 2]);
  });

  it("runs different keys concurrently", async () => {
    const q = new RepoQueue();
    const order: string[] = [];
    const a = q.enqueue("a", async () => {
      await new Promise((r) => setTimeout(r, 50));
      order.push("a");
    });
    const b = q.enqueue("b", async () => {
      order.push("b");
    });
    await Promise.all([a, b]);
    expect(order).toEqual(["b", "a"]);
  });

  it("continues after a failed task", async () => {
    const q = new RepoQueue();
    const failed = q.enqueue("a", async () => {
      throw new Error("boom");
    });
    await expect(failed).rejects.toThrow("boom");
    await expect(q.enqueue("a", async () => 7)).resolves.toBe(7);
    expect(q.isBusy("a")).toBe(false);
  });
});

describe("classifyStderr", () => {
  it.each([
    ["fatal: Unable to create '/x/.git/index.lock': File exists.", "Locked"],
    ["fatal: not a git repository (or any parent)", "NotARepo"],
    ["git: 'subtree' is not a git command. See 'git --help'.", "SubtreeMissing"],
    ["fatal: could not read Username for 'https://x': terminal prompts disabled", "Auth"],
    ["! [rejected] main -> main (non-fast-forward)", "NonFastForward"],
    ["CONFLICT (content): Merge conflict in a.md", "MergeConflict"],
    ["fatal: working tree has modifications.  Cannot add.", "DirtyTree"],
    ["fatal: The current branch x has no upstream branch.", "NoUpstream"],
    ["nothing to commit, working tree clean", "NothingToCommit"],
    ["fatal: unable to access 'https://x/': Could not resolve host: x", "RemoteUnreachable"],
    ["something odd", "Unknown"],
  ])("%s -> %s", (text, kind) => {
    expect(classifyStderr(text)).toBe(kind);
  });
});

describe("redact", () => {
  it("removes URL credentials and masks local paths", () => {
    const text = "clone https://me:tok@example.com/x.git into C:\\Users\\someone\\vault\\a and C:/Users/someone/vault/b";
    const out = redact(text, { vaultPath: "C:\\Users\\someone\\vault" });
    expect(out).toBe("clone https://example.com/x.git into <vault>\\a and <vault>/b");
  });

  it("masks the home directory", () => {
    expect(redact("/home/someone/x", { homePath: "/home/someone" })).toBe("~/x");
  });
});

describe("runTool (TASK-8)", () => {
  const node = process.execPath;
  const run = (runner: ReturnType<typeof makeRunner>, script: string, options = {}) => runner.runTool(node, ["-e", script], options);

  it("runs a program with an argument array and returns its output", async () => {
    const r = await run(makeRunner(), "console.log('hello ' + process.argv.length)");
    expect(r).toMatchObject({ code: 0, stdout: expect.stringContaining("hello") });
  });

  it("returns a non-zero exit instead of throwing", async () => {
    const r = await run(makeRunner(), "console.error('nope'); process.exit(3)");
    expect(r.code).toBe(3);
    expect(r.stderr).toContain("nope");
  });

  it("does not use a shell, so metacharacters stay literal arguments", async () => {
    const r = await makeRunner().runTool(node, ["-e", "console.log(process.argv[1])", "a b; echo INJECTED && true"]);
    expect(r.stdout.trim()).toBe("a b; echo INJECTED && true");
  });

  it("can never wait for a prompt or colour its output", async () => {
    const r = await run(makeRunner(), "console.log([process.env.GH_PROMPT_DISABLED, process.env.NO_COLOR, process.env.GIT_TERMINAL_PROMPT].join())");
    expect(r.stdout.trim()).toBe("1,1,0");
  });

  it("reports a missing program as NotFound", async () => {
    await expect(makeRunner().runTool("definitely-not-a-real-program-xyz", [])).rejects.toMatchObject({ name: "ToolError", kind: "NotFound" });
  });

  it("stops a program that runs too long", async () => {
    await expect(run(makeRunner(), "setTimeout(() => {}, 20000)", { timeoutMs: 300 })).rejects.toMatchObject({ kind: "Timeout" });
  });

  it("stops a program when cancelled, and refuses to start if already cancelled", async () => {
    const ac = new AbortController();
    const p = run(makeRunner(), "setTimeout(() => {}, 20000)", { signal: ac.signal });
    setTimeout(() => ac.abort(), 200);
    await expect(p).rejects.toMatchObject({ kind: "Cancelled" });
    await expect(run(makeRunner(), "1", { signal: ac.signal })).rejects.toMatchObject({ kind: "Cancelled" });
  });

  it("stops a program that floods its output", async () => {
    await expect(run(makeRunner(), "process.stdout.write('x'.repeat(10 * 1024 * 1024)); setTimeout(() => {}, 20000)")).rejects.toMatchObject({ kind: "Overflow" });
  });

  it("logs the call as a tool call, with only the arguments the caller allows", async () => {
    const runner = makeRunner();
    await run(runner, "1", { logArgs: ["pr", "list", "--repo", "<repo>"] });
    const entry = runner.log.forTarget("tool").at(-1);
    expect(entry?.args).toEqual(["pr", "list", "--repo", "<repo>"]);
    expect(runner.log.forTarget("nested")).toEqual([]);
  });
});
