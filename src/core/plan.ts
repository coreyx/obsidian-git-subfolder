import type { ParentGuard } from "../git/guard";
import type { RepoQueue } from "../git/queue";
import type { GitRunner } from "../git/runner";
import type { PluginSettings } from "../settings";
import type { ArchiveResult } from "./archive";
import type { EnvState } from "./detect";
import type { PathModel } from "./paths";
import type { FolderRegistry } from "./registry";

/**
 * Plans (design D6). Setup and teardown are both described as data first: an
 * ordered list of steps with the exact commands and file effects, shown to the
 * user before anything runs, then executed by one executor that stops at the
 * first failure and reports precisely where it stopped.
 */

/** What a step touches, for the plan screen. */
export type StepTarget = "parent" | "nested" | "fs" | "registry" | "plugin";

/** Everything a step may use. Planners close over what they need beyond this. */
export interface PlanContext {
  runner: GitRunner;
  queue: RepoQueue;
  guard?: ParentGuard;
  env: EnvState;
  model: PathModel;
  settings: PluginSettings;
  registry: FolderRegistry;
  /** Where archives are written (outside the vault). */
  archiveRoot: string;
  signal?: AbortSignal;
  /** Paths already archived in this run; destructive steps require their path here. */
  archived: Set<string>;
  /** Archives made during this run, for the final report. */
  archives: ArchiveResult[];
}

/** One step of a plan. */
export interface PlanStep {
  id: string;
  title: string;
  target: StepTarget;
  /** Commands as they will run (display only; credentials are removed before display). */
  commands: string[];
  /** Plain-language effects on files, the index and settings. */
  effects: string[];
  /** Deletes or overwrites data. Needs an earlier archive of `protects`, or an explicit decline. */
  destructive: boolean;
  /** For destructive steps: the absolute path whose archive must exist first. */
  protects?: string;
  run(ctx: PlanContext): Promise<void>;
}

/** Result of one preflight check. */
export interface PreflightResult {
  id: string;
  title: string;
  ok: boolean;
  /** A failed blocking check stops the plan; a failed non-blocking one is a warning. */
  blocking: boolean;
  message?: string;
}

/** A check run before anything changes (REQ-7.0.3, 8.0.2). */
export interface PreflightCheck {
  id: string;
  title: string;
  blocking: boolean;
  run(ctx: PlanContext): Promise<{ ok: boolean; message?: string }>;
}

/** A complete plan. */
export interface Plan {
  title: string;
  preflight: PreflightCheck[];
  steps: PlanStep[];
  /** The user must type `confirmPhrase` before the plan runs (anything that removes files). */
  requiresTypedConfirm: boolean;
  confirmPhrase?: string;
  /** The user explicitly declined archiving; destructive steps may run without it. */
  archiveDeclined?: boolean;
}

/** Final state of each step. */
export interface StepReport {
  id: string;
  title: string;
  status: "done" | "failed" | "not-run";
  error?: string;
}

/** What happened (REQ-7.0.5, 8.0.7). */
export interface PlanReport {
  status: "done" | "failed" | "cancelled" | "blocked";
  steps: StepReport[];
  preflight: PreflightResult[];
  archives: ArchiveResult[];
}

/** Callbacks from the UI into the executor. */
export interface ExecuteHooks {
  /** Resolves true when the user confirmed the plan screen. */
  confirm(preflight: PreflightResult[]): Promise<boolean>;
  onStep?(step: PlanStep, status: "running" | "done" | "failed"): void;
}

/** Message of an unknown thrown value. */
function messageOf(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  // Git errors carry a friendly message and the raw stderr; show both so a failed step says why.
  const stderr = (e as { stderr?: unknown }).stderr;
  const detail = typeof stderr === "string" ? (stderr.trim().split(String.fromCharCode(10))[0] ?? "").trim() : "";
  return detail && !e.message.includes(detail) ? `${e.message} (${detail})` : e.message;
}

/** Runs the preflight checks, never throwing: a crashing check counts as failed. */
export async function runPreflight(plan: Plan, ctx: PlanContext): Promise<PreflightResult[]> {
  const out: PreflightResult[] = [];
  for (const c of plan.preflight) {
    try {
      const r = await c.run(ctx);
      out.push({ id: c.id, title: c.title, blocking: c.blocking, ok: r.ok, message: r.message });
    } catch (e) {
      out.push({ id: c.id, title: c.title, blocking: c.blocking, ok: false, message: messageOf(e) });
    }
  }
  return out;
}

/**
 * Executes a plan. Order: preflight, then the user's confirmation, then the
 * steps in order. Nothing changes if a blocking check fails or the user
 * cancels. A failing step stops the run; later steps are reported as not run
 * and no later destructive step is attempted (REQ-8.0.7).
 */
export async function executePlan(plan: Plan, ctx: PlanContext, hooks: ExecuteHooks): Promise<PlanReport> {
  const notRun = (): StepReport[] => plan.steps.map((s) => ({ id: s.id, title: s.title, status: "not-run" as const }));
  const preflight = await runPreflight(plan, ctx);
  if (preflight.some((p) => p.blocking && !p.ok)) {
    return { status: "blocked", steps: notRun(), preflight, archives: [] };
  }
  if (!(await hooks.confirm(preflight))) {
    return { status: "cancelled", steps: notRun(), preflight, archives: [] };
  }

  const steps = notRun();
  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i]!;
    hooks.onStep?.(step, "running");
    try {
      if (ctx.signal?.aborted) throw new Error("Cancelled.");
      // Never delete what has not been copied somewhere safe (REQ-8.0.9, design D8).
      if (step.destructive && step.protects && !plan.archiveDeclined && !ctx.archived.has(step.protects)) {
        throw new Error("Refusing to run a destructive step before the folder has been archived.");
      }
      await step.run(ctx);
      steps[i]!.status = "done";
      hooks.onStep?.(step, "done");
    } catch (e) {
      steps[i]!.status = "failed";
      steps[i]!.error = messageOf(e);
      hooks.onStep?.(step, "failed");
      return { status: "failed", steps, preflight, archives: ctx.archives };
    }
  }
  return { status: "done", steps, preflight, archives: ctx.archives };
}
