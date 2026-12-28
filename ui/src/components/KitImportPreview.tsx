import type { O11KitSummary } from "@paperclipai/shared";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "../lib/utils";
import { isPermissiveLicense, isWarningEffect, kitNeedsAgent } from "../lib/o11Kit";
import { describeSchedule } from "./ScheduleEditor";

const NO_AGENT = "__none__";

export interface KitImportPreviewProps {
  kit: O11KitSummary & { fileCount?: number };
  agents: { id: string; name: string }[];
  allowLicense: boolean;
  onAllowLicenseChange: (value: boolean) => void;
  selectedWorkflowIds: string[];
  onToggleWorkflow: (workflowId: string, checked: boolean) => void;
  agentId: string | null;
  onAgentChange: (agentId: string | null) => void;
}

// describeSchedule only understands a single fixed time; lists/ranges in the hour or minute fields
// (e.g. "7,37 6-23 * * 1-5") would render as nonsense, so show those as raw cron.
function describeOne(cron: string): string {
  const [minute, hour] = cron.trim().split(/\s+/);
  return /^\d+$/.test(minute ?? "") && /^\d+$/.test(hour ?? "") ? describeSchedule(cron) : cron;
}

export function describeKitCron(cron: string[]): string {
  return cron.length === 0 ? "No schedule" : cron.map(describeOne).join(" · ");
}

export function KitImportPreview({
  kit,
  agents,
  allowLicense,
  onAllowLicenseChange,
  selectedWorkflowIds,
  onToggleWorkflow,
  agentId,
  onAgentChange,
}: KitImportPreviewProps) {
  const needsLicenseConsent = !isPermissiveLicense(kit.license);
  return (
    <div className="mt-3 space-y-3 rounded-md border border-border p-3 text-xs" data-testid="kit-preview">
      <div>
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{kit.title}</span>
          {kit.release && <Badge variant="outline">{kit.release}</Badge>}
        </div>
        <p className="mt-1 text-muted-foreground">
          {kit.skills.length} skill{kit.skills.length === 1 ? "" : "s"}
          {kit.fileCount != null ? ` · ${kit.fileCount} files` : ""}
        </p>
      </div>

      <div data-testid="kit-license">
        <span className="text-muted-foreground">License: </span>
        <span className={cn(needsLicenseConsent && "font-medium text-amber-600 dark:text-amber-400")}>
          {kit.license ?? "Not specified"}
        </span>
        {needsLicenseConsent && (
          <label className="mt-2 flex items-center gap-2">
            <Checkbox
              checked={allowLicense}
              onCheckedChange={(value) => onAllowLicenseChange(value === true)}
              aria-label="Allow this license"
            />
            <span>Allow this license</span>
          </label>
        )}
      </div>

      {kit.skills.length > 0 && (
        <ul className="space-y-0.5" aria-label="Kit skills">
          {kit.skills.map((skill) => (
            <li key={skill} className="font-mono">{skill}</li>
          ))}
        </ul>
      )}

      {kit.effects.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="Kit effects">
          {kit.effects.map((effect) => (
            <Badge
              key={effect}
              data-effect={effect}
              variant={isWarningEffect(effect) ? "destructive" : "secondary"}
            >
              {effect}
            </Badge>
          ))}
        </div>
      )}

      {kit.workflows.length > 0 && (
        <div className="space-y-2">
          <p className="font-medium">Workflows (optional paused routines)</p>
          {kit.workflows.map((workflow) => {
            const checked = selectedWorkflowIds.includes(workflow.id);
            return (
              <label key={workflow.id} className="flex items-start gap-2">
                <Checkbox
                  checked={checked}
                  onCheckedChange={(value) => onToggleWorkflow(workflow.id, value === true)}
                  aria-label={`Create routine for ${workflow.id}`}
                />
                <span>
                  <span className="font-medium">{workflow.id}</span>
                  {workflow.summary ? <span className="text-muted-foreground"> — {workflow.summary}</span> : null}
                  <span className="block text-muted-foreground">{describeKitCron(workflow.cron)}</span>
                </span>
              </label>
            );
          })}
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">Agent</span>
            <Select
              value={agentId ?? NO_AGENT}
              onValueChange={(value) => onAgentChange(value === NO_AGENT ? null : value)}
            >
              <SelectTrigger size="sm" aria-label="Routine agent">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_AGENT}>None</SelectItem>
                {agents.map((agent) => (
                  <SelectItem key={agent.id} value={agent.id}>{agent.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {kitNeedsAgent(selectedWorkflowIds, agentId) && (
            <p className="text-amber-600 dark:text-amber-400" role="alert">
              Pick an agent for the routines, or untick them.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
