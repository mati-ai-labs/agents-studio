// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewSkillForm } from "./NewSkillForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setup() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onCreate = vi.fn();
  const onUseAsSource = vi.fn();
  act(() => {
    root.render(<NewSkillForm onCreate={onCreate} isPending={false} onCancel={vi.fn()} onUseAsSource={onUseAsSource} />);
  });
  const input = container.querySelector("input") as HTMLInputElement;
  function type(value: string) {
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const createButton = () =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Create skill") as HTMLButtonElement;
  return { container, type, createButton, onUseAsSource };
}

describe("NewSkillForm URL guard", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("blocks creation and shows hint for a generic URL", () => {
    const { container, type, createButton, onUseAsSource } = setup();
    type("https://example.com/foo");
    expect(container.textContent).toContain("This looks like a link. Paste it in the import box above instead.");
    expect(createButton().disabled).toBe(true);
    expect(onUseAsSource).not.toHaveBeenCalled();
  });

  it("moves an o11 kit URL into the source box", () => {
    const { type, onUseAsSource } = setup();
    type("https://go.o11.ai/kits/gtm");
    expect(onUseAsSource).toHaveBeenCalledWith("https://go.o11.ai/kits/gtm");
  });

  it("allows a normal name", () => {
    const { container, type, createButton } = setup();
    type("My skill");
    expect(container.textContent).not.toContain("looks like a link");
    expect(createButton().disabled).toBe(false);
  });
});
