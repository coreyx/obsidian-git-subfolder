import type { ManagedFolder } from "../../settings";
import type { ExcludeFile } from "../exclude";
import type { Plan, PlanContext } from "../plan";
import { gatherSetupFacts, planSetup } from "./setup";

/** Options for {@link planRepair}. */
export interface RepairOptions {
  /** Vault-relative path of the exposed or broken folder. */
  path: string;
  /** The folder's registry entry, when the user already listed it. */
  existing?: ManagedFolder;
  /** Which file receives the exclusion line. */
  excludeFile?: ExcludeFile;
}

/**
 * The one-click fix for an exposed nested repository or a gitlink left in the
 * vault repository without a `.gitmodules` entry (REQ-9.0.10).
 *
 * Both problems have the same cure as setting up independent mode on an
 * existing repository: keep the vault repository away from the folder and
 * drop any stale index entry. The nested repository and its files are never
 * touched, so this reuses that planner instead of duplicating its steps.
 */
export async function planRepair(ctx: PlanContext, opts: RepairOptions): Promise<Plan> {
  const spec = { mode: "independent" as const, source: "existing" as const, path: opts.path, removeFromIndex: true, excludeFile: opts.excludeFile, existingId: opts.existing?.id };
  const plan = planSetup(spec, await gatherSetupFacts(ctx, spec), ctx);
  return { ...plan, title: "Make this folder independent" };
}
