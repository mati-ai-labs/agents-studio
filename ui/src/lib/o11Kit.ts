import type { O11KitSummary } from "@paperclipai/shared";
import { routinesApi } from "../api/routines";

export type O11KitWorkflow = O11KitSummary["workflows"][number];

const KIT_URL_RE = /^https?:\/\/go\.o11\.ai\/kits\/[A-Za-z0-9][A-Za-z0-9._-]*\/?(?:[?#].*)?$/;
// Must match the server gate in server/src/services/o11-kit.ts.
const PERMISSIVE_LICENSE_RE = /^(MIT|Apache-2\.0|BSD(-[A-Za-z0-9.-]+)?)$/i;
const WARNING_EFFECTS = new Set(["send", "spend"]);

export function isO11KitUrl(source: string): boolean {
  return KIT_URL_RE.test(source.trim());
}

export function looksLikeUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

/** Workflows are ticked but no agent chosen: routines cannot be created. */
export function kitNeedsAgent(selectedWorkflowIds: string[], agentId: string | null): boolean {
  return selectedWorkflowIds.length > 0 && !agentId;
}

/** MIT / Apache-2.0 / BSD (any variant) need no explicit consent. */
export function isPermissiveLicense(license: string | null | undefined): boolean {
  if (!license) return false;
  return PERMISSIVE_LICENSE_RE.test(license.trim());
}

export function isWarningEffect(effect: string): boolean {
  return WARNING_EFFECTS.has(effect.trim().toLowerCase());
}

export function buildKitRoutinePayload(workflow: O11KitWorkflow, agentId: string) {
  return {
    title: `${workflow.skill}${workflow.summary ? ` — ${workflow.summary}` : ""}`.slice(0, 200),
    description: `Run the ${workflow.skill} skill`,
    assigneeAgentId: agentId,
    priority: "medium",
    status: "paused",
    concurrencyPolicy: "coalesce_if_active",
    catchUpPolicy: "skip_missed",
  };
}

export function buildKitTriggerPayload(cronExpression: string, timezone: string) {
  return { kind: "schedule" as const, label: "schedule", enabled: true, cronExpression, timezone };
}

export interface KitRoutineFailure {
  workflowId: string;
  message: string;
}

/** Creates one paused routine per workflow. Never throws: failures are returned so they can be shown. */
export async function createKitRoutines(
  companyId: string,
  workflows: O11KitWorkflow[],
  agentId: string,
  timezone: string,
): Promise<{ created: string[]; failures: KitRoutineFailure[] }> {
  const created: string[] = [];
  const failures: KitRoutineFailure[] = [];
  for (const workflow of workflows) {
    try {
      const routine = await routinesApi.create(companyId, buildKitRoutinePayload(workflow, agentId));
      for (const cron of workflow.cron) {
        await routinesApi.createTrigger(routine.id, buildKitTriggerPayload(cron, timezone));
      }
      created.push(workflow.id);
    } catch (error) {
      failures.push({
        workflowId: workflow.id,
        message: error instanceof Error ? error.message : "Failed to create routine.",
      });
    }
  }
  return { created, failures };
}
