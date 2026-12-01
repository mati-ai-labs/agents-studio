import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProviderQuotaCard } from "./ProviderQuotaCard";

const baseProps = {
  rows: [],
  budgetMonthlyCents: 0,
  totalCompanySpendCents: 0,
  weekSpendCents: 0,
  windowRows: [],
  showDeficitNotch: false,
};

describe("ProviderQuotaCard subscription limits", () => {
  it("shows the viewer's personal Codex limits even with no OpenAI runs in range", () => {
    const html = renderToStaticMarkup(
      <ProviderQuotaCard
        {...baseProps}
        provider="openai"
        personalQuotas={[
          {
            accountLabel: "aditya@matilabs.com",
            error: null,
            windows: [
              { label: "5h limit", usedPercent: 0, resetsAt: null, valueLabel: null, detail: null },
              { label: "Weekly limit", usedPercent: 16, resetsAt: null, valueLabel: null, detail: null },
            ],
          },
        ]}
      />,
    );
    expect(html).toContain("Subscription limits");
    expect(html).toContain("Your personal subscription");
    expect(html).toContain("aditya@matilabs.com");
    expect(html).toContain("16% used");
  });

  it("labels the Studio default panel and lists personal subscriptions under it", () => {
    const html = renderToStaticMarkup(
      <ProviderQuotaCard
        {...baseProps}
        provider="anthropic"
        quotaSource="anthropic-oauth"
        quotaWindows={[{ label: "Current session", usedPercent: 15, resetsAt: null, valueLabel: null, detail: null }]}
        personalQuotas={[{ accountLabel: null, error: "anthropic usage api returned 401", windows: [] }]}
      />,
    );
    expect(html.indexOf("Studio default")).toBeGreaterThan(-1);
    expect(html.indexOf("Studio default")).toBeLessThan(html.indexOf("Your personal subscription"));
    expect(html).toContain("15% used");
    expect(html).toContain("anthropic usage api returned 401");
  });

  it("explains that an API-key Studio default has no plan limits instead of showing an error", () => {
    const html = renderToStaticMarkup(
      <ProviderQuotaCard {...baseProps} provider="openai" quotaSource="openai-api-key" quotaWindows={[]} />,
    );
    expect(html).toContain("Studio default");
    expect(html).toContain("no 5-hour or weekly plan limits");
    expect(html).not.toContain("no local codex auth token");
  });
});
