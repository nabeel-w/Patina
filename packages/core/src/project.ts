// Reads patina.yaml, the settings file at the top of a project.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_LIMITS, type Limits } from "@patina/protocol";
import { z } from "zod";
import { PatinaError } from "./worker.ts";

// Unknown names inside "limits" are errors, so that a spelling mistake can't silently leave a limit unchanged.
const Settings = z.object({
  limits: z
    .strictObject({
      time_seconds: z
        .number()
        .positive()
        .max(7 * 24 * 60 * 60)
        .optional(),
      memory_mb: z.number().min(256).max(1_048_576).optional(),
    })
    .nullish(),
  /** The voxel size that checks and saves start from, when no other is asked for. Finer ones follow if needed. */
  voxel_mm: z.number().min(0.05).max(5).nullish(),
});

/** The nearest patina.yaml in the model's folder or any folder above it. */
function findSettings(modelPath: string): string | undefined {
  for (let folder = dirname(modelPath); ; folder = dirname(folder)) {
    const path = join(folder, "patina.yaml");
    if (existsSync(path)) return path;
    if (folder === dirname(folder)) return undefined;
  }
}

/** The project's build limits, or the defaults when it doesn't set them. */
export function readLimits(modelPath: string): Limits {
  const { time_seconds, memory_mb } = readSettings(modelPath)?.limits ?? {};
  return {
    timeSeconds: time_seconds ?? DEFAULT_LIMITS.timeSeconds,
    memoryMb: memory_mb ?? DEFAULT_LIMITS.memoryMb,
  };
}

/** The voxel size that a project's checks and saves start from, from its patina.yaml, or 0.5 mm. */
export function readStartVoxel(project: string): number {
  return readSettings(join(project, "patina.yaml"))?.voxel_mm ?? START_VOXEL_MM;
}

/** Where checks and saves start without a patina.yaml that says otherwise. */
export const START_VOXEL_MM = 0.5;

function readSettings(modelPath: string): z.infer<typeof Settings> | undefined {
  const path = findSettings(modelPath);
  if (!path) return undefined;
  let content: unknown;
  try {
    content = Bun.YAML.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new PatinaError({
      message: `${path} is not valid YAML. ${error instanceof Error ? error.message : error} Correct it and build again.`,
    });
  }
  const settings = Settings.safeParse(content ?? {});
  if (!settings.success) {
    const problems = settings.error.issues.map((issue) => `${issue.path.join(".") || "The file"}: ${issue.message}`);
    throw new PatinaError({
      message: `${path} has a mistake. Correct it, or remove what is wrong to use the defaults.\n${problems.join("\n")}`,
    });
  }
  return settings.data;
}
