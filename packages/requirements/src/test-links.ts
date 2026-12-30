// For tests that Patina never follows a link. Windows lets anyone link to a folder with the kind "junction", which
// other systems ignore, but a link to a file needs extra rights there.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function mayLinkFiles(): boolean {
  // Never skipped on CI or elsewhere, so that these tests can't stop running without anyone noticing.
  if (process.platform !== "win32" || process.env.CI) return true;
  const folder = mkdtempSync(join(tmpdir(), "patina-links-"));
  try {
    writeFileSync(join(folder, "file"), "");
    symlinkSync(join(folder, "file"), join(folder, "link"));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    console.warn(
      "Tests with a link to a file are skipped, because this Windows account may not make one. CI runs them. " +
        "To run them here, turn on Developer Mode in Windows.",
    );
    return false;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** For `test.skipIf(!canLinkFiles)`. */
export const canLinkFiles = mayLinkFiles();
