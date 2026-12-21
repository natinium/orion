import { expect, it } from "vitest";
import { ORION_PACKAGE_NAME, ORION_VERSION, ORION_MANIFEST_VERSION_SCHEMA } from "../src/index";

it("exposes package metadata", () => {
  expect(ORION_PACKAGE_NAME).toBe("@orionstack/core");
  expect(ORION_VERSION).toBe("0.1.0");
});

it("seeds the manifest version contract", () => {
  expect(ORION_MANIFEST_VERSION_SCHEMA.values).toContain(1);
});
