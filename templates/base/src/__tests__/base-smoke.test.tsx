import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import HomePage from "../app/page";
import { cn } from "../lib/utils";

/**
 * Base canvas smoke: the `cn()` helper composes classes deterministically
 * and the minimal page renders its canvas marker. This keeps `pnpm test`
 * meaningful on the untouched template.
 */
describe("templates/base smoke", () => {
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
