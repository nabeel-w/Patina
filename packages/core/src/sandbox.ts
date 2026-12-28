/** Whether Patina can run a model on this system. Linux has no sandbox yet (#61). The worker decides, and this only explains. */
export const hasSandbox = (platform: NodeJS.Platform = process.platform) =>
  platform === "darwin" || platform === "win32";

export const NO_SANDBOX =
  "Patina can't build models on this system yet, because it has no sandbox for it. It works on macOS and Windows.";
