import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { companySkillsApi } from "../api/companySkills";
import { agentsApi } from "../api/agents";
import { useToastActions } from "../context/ToastContext";
import { queryKeys } from "../lib/queryKeys";
import { createKitRoutines, isO11KitUrl, isPermissiveLicense, kitNeedsAgent } from "../lib/o11Kit";

export function pluralize(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "3 skills and 2 paused routines added" (routines part only when some were created). */
export function describeInstall(skillCount: number, routineCount: number) {
  const skills = pluralize(skillCount, "skill");
  return routineCount > 0
    ? `${skills} and ${pluralize(routineCount, "paused routine")} added`
    : `${skills} added`;
}

/**
 * Shared state + install mutation for adding a skill source (path, GitHub, skills.sh or o11 kit URL).
 * Used by the paste box under "Filter skills" and by the "Add skill" panel opened with +.
 */
export function useKitInstall(
  companyId: string | null,
  source: string,
  onInstalled: (firstSkillId: string | null) => void,
) {
  const queryClient = useQueryClient();
  const { pushToast } = useToastActions();
  const trimmedSource = source.trim();
  const isKitSource = isO11KitUrl(trimmedSource);
  const [allowLicense, setAllowLicense] = useState(false);
  const [workflowIds, setWorkflowIds] = useState<string[]>([]);
  const [agentId, setAgentId] = useState<string | null>(null);

  const previewQuery = useQuery({
    queryKey: queryKeys.companySkills.kitPreview(companyId ?? "", trimmedSource),
    queryFn: () => companySkillsApi.kitPreview(companyId!, trimmedSource),
    enabled: Boolean(companyId) && isKitSource,
    retry: false,
  });
  const agentsQuery = useQuery({
    queryKey: queryKeys.agents.list(companyId ?? ""),
    queryFn: () => agentsApi.list(companyId!),
    enabled: Boolean(companyId) && isKitSource,
  });
  const kit = isKitSource ? previewQuery.data ?? null : null;
  const licenseGated = Boolean(kit && !isPermissiveLicense(kit.license));

  const preselectedFor = useRef("");
  useEffect(() => {
    setAllowLicense(false);
    setWorkflowIds([]);
    setAgentId(null);
    preselectedFor.current = "";
  }, [trimmedSource]);
  useEffect(() => {
    if (kit && preselectedFor.current !== trimmedSource) {
      preselectedFor.current = trimmedSource;
      setWorkflowIds(kit.workflows.map((w) => w.id));
    }
  }, [kit, trimmedSource]);
  const blockedNoAgent = Boolean(kit) && kitNeedsAgent(workflowIds, agentId);

  const importSkill = useMutation({
    mutationFn: async (importSource: string) => {
      const result = await companySkillsApi.importFromSource(companyId!, importSource, {
        allowProprietary: allowLicense,
      });
      const workflows = (result.kit ?? kit)?.workflows.filter((w) => workflowIds.includes(w.id)) ?? [];
      const routines =
        agentId && workflows.length > 0
          ? await createKitRoutines(
              companyId!,
              workflows,
              agentId,
              Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
            )
          : null;
      return { result, routines, workflows };
    },
    onSuccess: async ({ result, routines, workflows }) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.companySkills.list(companyId!) });
      if (routines) {
        await queryClient.invalidateQueries({ queryKey: ["routines", companyId] });
      }
      pushToast({
        tone: "success",
        title: "Skills installed",
        body: describeInstall(result.imported.length, routines?.created.length ?? 0),
      });
      if (workflows.length > 0 && !routines) {
        pushToast({
          tone: "warn",
          title: "No routines created",
          body: "Workflows were selected but no agent was chosen, so no routines were created.",
        });
      }
      for (const failure of routines?.failures ?? []) {
        pushToast({
          tone: "error",
          title: `Routine "${failure.workflowId}" was not created`,
          body: failure.message,
        });
      }
      if (result.warnings[0]) {
        pushToast({ tone: "warn", title: "Import warnings", body: result.warnings[0] });
      }
      onInstalled(result.imported[0]?.id ?? null);
    },
    onError: (error) => {
      pushToast({
        tone: "error",
        title: "Skill import failed",
        body: error instanceof Error ? error.message : "Failed to import skill source.",
      });
    },
  });

  return {
    trimmedSource,
    isKitSource,
    previewQuery,
    kit,
    agents: (agentsQuery.data ?? []).map((a) => ({ id: a.id, name: a.name })),
    allowLicense,
    setAllowLicense,
    workflowIds,
    toggleWorkflow: (id: string, checked: boolean) =>
      setWorkflowIds((prev) => (checked ? [...prev.filter((x) => x !== id), id] : prev.filter((x) => x !== id))),
    agentId,
    setAgentId,
    licenseGated,
    blockedNoAgent,
    /** Install is allowed: source present, license consented and (kit) an agent is picked for ticked workflows. */
    canInstall: trimmedSource.length > 0 && !(licenseGated && !allowLicense) && !blockedNoAgent && !importSkill.isPending,
    install: () => importSkill.mutate(trimmedSource),
    isPending: importSkill.isPending,
  };
}

export type KitInstall = ReturnType<typeof useKitInstall>;
