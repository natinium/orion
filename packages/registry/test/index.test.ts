import { expect, it } from "vitest";
import { ORION_PACKAGE_NAME, ORION_VERSION } from "../src/index";

it("exposes package metadata", () => {
  expect(ORION_PACKAGE_NAME).toBe("@orionstack/registry");
  expect(ORION_VERSION).toBe("0.1.0");
});
