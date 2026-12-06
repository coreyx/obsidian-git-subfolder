import { setIcon } from "obsidian";
import type { Plan, PlanReport, PreflightResult } from "../core/plan";

/**
 * Shows exactly what will happen: the checks, then every step with its plain
 * effects and an expandable block of the Git commands (REQ-7.0.4, 8.0.3).
 */
export function renderPlan(parent: HTMLElement, plan: Plan, preflight: readonly PreflightResult[]): void {
  parent.createEl("h3", { text: plan.title });
  const checks = parent.createDiv({ cls: "gsf-preflight" });
  checks.createEl("h4", { text: "Checks" });
  const list = checks.createEl("ul");
  for (const p of preflight) {
    const li = list.createEl("li");
    const icon = p.ok ? "check" : p.blocking ? "x-circle" : "alert-triangle";
    setIcon(li.createSpan({ cls: "gsf-btn-icon" }), icon);
    li.createSpan({ cls: "gsf-visually-hidden", text: p.ok ? "Passed: " : p.blocking ? "Blocked: " : "Warning: " });
    li.createSpan({ text: ` ${p.title}${p.message && !p.ok ? ` — ${p.message}` : ""}` });
  }
  parent.createEl("h4", { text: "What will happen" });
  const steps = parent.createEl("ol");
  for (const s of plan.steps) {
    const li = steps.createEl("li", { cls: "gsf-plan-step" });
    li.createEl("strong", { text: s.title });
    for (const e of s.effects) li.createEl("div", { cls: "gsf-dim", text: e });
    if (s.destructive) li.createEl("div", { cls: "gsf-warn-text", text: "This step deletes data. A copy is archived first unless you chose not to." });
    if (s.commands.length > 0) {
      const d = li.createEl("details");
      d.createEl("summary", { text: "Commands" });
      d.createEl("code", { text: s.commands.join("\n") });
    }
  }
}

/** Final report: each step done, failed or not run, plus where any archive went. */
export function renderReport(parent: HTMLElement, report: PlanReport): void {
  const verdict = report.status === "done" ? "All done." : report.status === "cancelled" ? "Cancelled. Nothing was changed." : report.status === "blocked" ? "Blocked before anything changed." : "Stopped part-way. Nothing after the failed step was run.";
  parent.createEl("h3", { cls: report.status === "done" ? "gsf-result-done" : report.status === "failed" ? "gsf-result-failed" : "", text: verdict });
  const list = parent.createEl("ul");
  for (const s of report.steps) {
    const li = list.createEl("li");
    const word = s.status === "done" ? "Done" : s.status === "failed" ? "Failed" : "Not run";
    li.createEl("strong", { text: `${word}: ` });
    li.createSpan({ text: s.title });
    if (s.error) li.createEl("div", { cls: "gsf-result-failed", text: s.error });
  }
  for (const a of report.archives) parent.createEl("p", { text: `A copy was saved to ${a.path}${a.hasRepo ? ", including its Git repository" : ""}.` });
  if (report.status === "blocked") for (const p of report.preflight.filter((x) => !x.ok && x.blocking)) parent.createEl("p", { text: p.message ?? p.title });
}
