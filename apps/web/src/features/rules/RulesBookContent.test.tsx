import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import RulesBookContent from "./RulesBookContent.js";
import { FancyFeaturesContext } from "../effects/FancyFeaturesContext.js";

const preparation = vi.hoisted(() => ({ prepare: vi.fn(), ready: false }));
vi.mock("./rules-book-loading.js", () => ({
  prepareRulesBook: preparation.prepare,
  isRulesBookReady: () => preparation.ready,
}));
afterEach(() => {
  vi.restoreAllMocks();
  preparation.prepare.mockReset();
  preparation.ready = false;
});

describe("shared reader presentation readiness", () => {
  it("reveals only the requested guide sentence without changing ordinary references", async () => {
    preparation.ready = true;
    preparation.prepare.mockResolvedValue(undefined);
    const bounds = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.matches(".rs-body")) return new DOMRect(0, 0, 300, 240);
      if (this.matches("mark")) return new DOMRect(0, 480, 200, 80);
      return bounds.call(this);
    });
    const view = (fancy: boolean, sentence?: number) => (
      <FancyFeaturesContext.Provider value={fancy}>
        <RulesBookContent
          open
          locale="en"
          rule={sentence === undefined ? "6.2.1" : undefined}
          passage={sentence === undefined ? undefined : { chapter: "ties", item: 2, sentence }}
          onClose={vi.fn()}
        />
      </FancyFeaturesContext.Provider>
    );
    const { rerender } = render(view(false, 1));
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector(".rs-spread mark")).toHaveTextContent(
      /^A repeated five-way tie on round zero proceeds to night\.$/,
    );
    expect(dialog).toHaveAccessibleDescription(
      "A repeated five-way tie on round zero proceeds to night.",
    );
    const body = dialog.querySelector<HTMLElement>('[data-reading-key="ties"]')!;
    await waitFor(() => expect(body.scrollTop).toBeGreaterThan(0));
    rerender(view(true, 0));
    expect(dialog).toHaveAttribute("data-presentation", "enhanced");
    expect(dialog.querySelectorAll("mark")).toHaveLength(1);
    expect(dialog.querySelector("mark")).toHaveTextContent(
      /^With nine active and three repeatedly tied, a lift needs completed game night three AND two actual Sheriff checks\.$/,
    );
    rerender(view(false));
    expect(dialog.querySelector('[data-reading-key="rule-6.2.1"]')).toBeVisible();
    expect(dialog.querySelector("mark")).toBeNull();
    expect(dialog).not.toHaveAttribute("aria-describedby");
  });

  it("opens both entrances flat without optional work and preserves the dialog/reference/form through a late readiness change", async () => {
    let resolve!: () => void;
    preparation.prepare.mockReturnValue(
      new Promise<void>((yes) => {
        resolve = yes;
      }),
    );
    const Harness = ({ fancy }: { fancy: boolean }) => {
      const [rule, setRule] = useState<"6.3.5" | undefined>();
      return (
        <FancyFeaturesContext.Provider value={fancy}>
          <input aria-label="Unfinished penalty reason" defaultValue="Keep this draft" />
          <button onClick={() => setRule("6.3.5")}>Exact penalty reference</button>
          <RulesBookContent open locale="ru" rule={rule} onClose={vi.fn()} />
        </FancyFeaturesContext.Provider>
      );
    };
    const { rerender } = render(<Harness fancy={false} />);
    expect(preparation.prepare).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveAttribute("data-presentation", "flat");
    expect(document.querySelector(".rs-plate-art, .rs-binding, .rs-curl")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Exact penalty reference" }));
    const modal = screen.getByRole("dialog");
    const body = document.querySelector<HTMLElement>('[data-reading-key="rule-6.3.5"]')!;
    body.scrollTop = 137;
    fireEvent.scroll(body);
    rerender(<Harness fancy />);
    expect(preparation.prepare).toHaveBeenCalledTimes(1);
    expect(modal).toHaveAttribute("data-presentation", "flat");
    rerender(<Harness fancy={false} />);
    await act(async () => {
      preparation.ready = true;
      resolve();
    });
    expect(modal).toHaveAttribute("data-presentation", "flat");
    expect(document.querySelector(".rs-book")).toHaveAttribute("data-chapter", "rule-6.3.5");
    expect(screen.getByLabelText("Unfinished penalty reason")).toHaveValue("Keep this draft");
    rerender(<Harness fancy />);
    await waitFor(() => expect(modal).toHaveAttribute("data-presentation", "enhanced"));
    expect(screen.getByRole("dialog")).toBe(modal);
    expect(document.querySelector(".rs-book")).toHaveAttribute("data-chapter", "rule-6.3.5");
    expect(document.querySelector('[data-reading-key="rule-6.3.5"]')).toHaveProperty(
      "scrollTop",
      137,
    );
    expect(screen.getByLabelText("Unfinished penalty reason")).toHaveValue("Keep this draft");
  });
});
