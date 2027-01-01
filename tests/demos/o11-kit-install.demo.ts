import { test, expect } from "@playwright/test";
import { caption } from "./caption";

/**
 * Demo: installing an o11 kit from the Skills page.
 * Skills → + → paste kit URL → kit preview → pick agent → Add.
 *
 * The kit lives on go.o11.ai, which CI must not depend on, so the kit-preview
 * and import endpoints are stubbed. Company + agent are seeded for real, and the
 * "Paused routines created" step runs against the real routines API.
 */

const KIT_URL = "https://go.o11.ai/kits/demo-kit";
const KIT = {
  slug: "demo-kit",
  title: "Demo Ops Kit",
  release: "v1.2.0",
  license: "MIT",
  effects: ["read"],
  skills: ["daily-digest", "weekly-report"],
  workflows: [
    { id: "morning-digest", skill: "daily-digest", summary: "Morning summary", cron: ["0 8 * * 1-5"] },
  ],
};

test("o11 kit install", async ({ page, request }) => {
  const companyRes = await request.post("/api/companies", { data: { name: `Demo Co ${Date.now()}` } });
  expect(companyRes.ok(), await companyRes.text()).toBe(true);
  const company = await companyRes.json();
  const agentRes = await request.post(`/api/companies/${company.id}/agent-hires`, {
    data: {
      name: "Ops Agent",
      role: "engineer",
      title: "Operations",
      adapterType: "process",
      adapterConfig: { command: process.execPath, args: ["-e", "process.stdout.write('ok')"] },
    },
  });
  expect(agentRes.ok(), await agentRes.text()).toBe(true);

  await page.route("**/skills/kit-preview*", (route) =>
    route.fulfill({ json: { ...KIT, fileCount: 7 } }),
  );
  await page.route("**/skills/import", (route) =>
    route.fulfill({ json: { imported: [], warnings: [], kit: KIT } }),
  );

  await page.addInitScript((id) => localStorage.setItem("paperclip.selectedCompanyId", id), company.id);
  await page.goto(`/${company.issuePrefix}/skills`);
  await expect(page.locator("#main-content").getByRole("heading", { name: "Skills" })).toBeVisible({ timeout: 30_000 });
  await caption(page, "Skills page: add a skill");

  await page.locator("#main-content aside button:has(svg.lucide-plus)").click();
  await caption(page, "Click + to start a new skill", 800);

  await page.getByPlaceholder("Skill name").pressSequentially(KIT_URL, { delay: 15 });
  await caption(page, "Paste an o11 kit URL");

  await expect(page.getByTestId("kit-preview")).toBeVisible({ timeout: 20_000 });
  await caption(page, "Kit preview: license, skills and workflows");

  await page.getByRole("combobox", { name: "Routine agent" }).click();
  await page.getByRole("option", { name: "Ops Agent" }).click();
  await caption(page, "Pick the agent that will own the routines");

  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Skills imported")).toBeVisible({ timeout: 20_000 });
  await caption(page, "Installed: skills added, routines created paused", 2500);
});
