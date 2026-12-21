import { z } from "zod";

/**
 * `orion.json` manifest contract (version 1) — the persisted, reproducible
 * record of how an Orion application was generated. `orion sync` and every
 * compiler surface validate against this schema.
 */
export const OrionManifestSchema = z.object({
  createdAt: z.iso.datetime(),
  db: z.enum(["libsql", "postgres"]).default("libsql"),
  deploy: z.enum(["vercel", "docker"]).default("vercel"),
  features: z.array(z.string()).default([]),
  framework: z.enum(["next", "tanstack-start"]).default("next"),
  orionVersion: z.string(),
  plugins: z.array(z.string()).default([]),
  preset: z.string().optional(),
  projectName: z.string().regex(/^[a-z0-9][a-z0-9-_]{0,62}$/, {
    message:
      "projectName must start with a lowercase letter or digit and contain only lowercase alphanumeric characters, dashes, or underscores (max 63 chars).",
  }),
  reproducibleCommand: z.string(),
  updatedAt: z.iso.datetime(),
  version: z.literal("1"),
});

/** Parsed output of {@link OrionManifestSchema}. */
export type OrionManifest = z.output<typeof OrionManifestSchema>;

/** Loose input shape accepted by {@link OrionManifestSchema}. */
export type OrionManifestInput = z.input<typeof OrionManifestSchema>;
