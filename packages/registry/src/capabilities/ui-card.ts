import { OrionUiCardBlueprintSchema } from "@orionstack/core";
import { defineCapability } from "../define-capability";

/**
 * `ui.card` — generate a styled card surface: editorial gradients, media
 * aspects, action slots. Input contract is the kernel `ui.card` blueprint
 * schema.
 */
export const uiCardCapability = defineCapability({
  id: "ui.card",
  command: "ui card",
  category: "ui",
  tags: [
    "card",
    "apple",
    "gradient",
    "editorial",
    "glass",
    "warm",
    "cool",
    "media",
    "actions",
    "bookmark",
    "share",
    "metric",
    "surface",
  ],
  description:
    "Generate a styled card surface (Apple-editorial, Linear-dark, or Vercel-mono preset) with gradient glass, media aspect, and action slots.",
  schema: OrionUiCardBlueprintSchema,
  dryRunStrategy: "vfs-diff",
});
