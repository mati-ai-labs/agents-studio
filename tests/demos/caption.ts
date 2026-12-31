import type { Page } from "@playwright/test";

/**
 * Show an on-screen caption for the current demo step. The label is injected
 * into the DOM (fixed, top of the viewport) so it is burned into the recorded
 * video. Calling it again replaces the text; it survives client-side navigation
 * but is re-added after a full page load.
 */
export async function caption(page: Page, text: string, holdMs = 1500): Promise<void> {
  await page.evaluate((label) => {
    let el = document.getElementById("__demo-caption");
    if (!el) {
      el = document.createElement("div");
      el.id = "__demo-caption";
      el.setAttribute(
        "style",
        [
          "position:fixed", "top:12px", "left:50%", "transform:translateX(-50%)",
          "z-index:2147483647", "padding:8px 18px", "border-radius:8px",
          "background:rgba(17,24,39,0.92)", "color:#fff",
          "font:600 18px/1.3 system-ui,sans-serif", "pointer-events:none",
          "box-shadow:0 4px 16px rgba(0,0,0,0.35)",
        ].join(";"),
      );
      document.body.appendChild(el);
    }
    el.textContent = label;
  }, text);
  await page.waitForTimeout(holdMs);
}
