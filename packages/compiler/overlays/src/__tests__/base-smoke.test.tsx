// Machine-managed by Orion — `orion build` regenerates this file for the
// compiled workspace (Remove this marker line to own the file by hand).
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import HomePage from "../app/page";
import { cn } from "../lib/utils";

/**
 * Base canvas smoke: the `cn()` helper composes classes deterministically
 * and the placeholder page renders its canvas marker. `orion build` swaps
 * this file for the generated workspace smoke (same machine marker).
 */
describe("base canvas smoke", () => {
  it("merges tailwind classes deterministically", () => {
    const hidden = false;
    expect(cn("px-2", hidden && "hidden", "py-3", "px-4")).toBe("py-3 px-4");
    expect(cn("text-sm", "text-sm")).toBe("text-sm");
  });

  it("renders the clean canvas", () => {
    render(<HomePage />);
    expect(screen.getByText("Orion Base Ready")).toBeTruthy();
  });
});
