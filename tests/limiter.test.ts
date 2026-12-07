import { describe, expect, it } from "vitest";
import { Limiter } from "../src/git/limiter";
import { GitRunner } from "../src/git/runner";
import { CommandLog } from "../src/git/log";
import { isolatedEnv } from "./fixtures";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("Limiter", () => {
  it("never runs more than the limit at once, and starts waiting tasks in order", async () => {
    const limiter = new Limiter(3);
    let now = 0, peak = 0;
    const started: number[] = [];
    await Promise.all(Array.from({ length: 12 }, (_, i) => limiter.run(async () => {
      started.push(i);
      peak = Math.max(peak, ++now);
      await tick();
      now--;
    })));
    expect(peak).toBe(3);
    expect(started).toEqual([...started].sort((a, b) => a - b));
    expect(limiter.active).toBe(0);
  });

  it("never starts a waiting task whose signal aborted", async () => {
    const limiter = new Limiter(1);
    const ac = new AbortController();
    let ran = false;
    const first = limiter.run(() => tick(30));
    const second = limiter.run(async () => { ran = true; }, ac.signal);
    ac.abort();
    await expect(second).rejects.toThrow();
    await first;
    expect(ran).toBe(false);
    await limiter.run(async () => undefined);
  });

  it("starts waiting tasks when the limit is raised", async () => {
    const limiter = new Limiter(1);
    let now = 0, peak = 0;
    const jobs = Array.from({ length: 4 }, () => limiter.run(async () => { peak = Math.max(peak, ++now); await tick(20); now--; }));
    limiter.setMax(4);
    await Promise.all(jobs);
    expect(peak).toBeGreaterThan(1);
  });
});

describe("GitRunner limit", () => {
  it("keeps running Git commands under the limit and cancels a waiting one", async () => {
    const runner = new GitRunner({ gitPath: "git", log: new CommandLog(), baseEnv: isolatedEnv, maxParallel: 2 });
    let peak = 0;
    const timer = setInterval(() => { peak = Math.max(peak, runner.activeCount); }, 1);
    const target = "other" as const;
    const many = Array.from({ length: 10 }, () => runner.run({ cwd: process.cwd(), args: ["--version"], target }));
    const ac = new AbortController();
    const waiting = runner.run({ cwd: process.cwd(), args: ["--version"], target, signal: ac.signal });
    ac.abort();
    await expect(waiting).rejects.toMatchObject({ kind: "Cancelled" });
    await Promise.all(many);
    clearInterval(timer);
    expect(peak).toBeLessThanOrEqual(2);
  });
});
