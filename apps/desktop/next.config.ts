import type { NextConfig } from "next";

// A static export: the window loads these files from the app itself. There are no API routes or server actions,
// because Tauri can't run them, and no server, so nothing listens on a port.
const config: NextConfig = {
  output: "export",
  images: { unoptimized: true },
  poweredByHeader: false,
  reactStrictMode: true,
  // "bun run check" runs the repository's own TypeScript on this app. Next's check needs the older TypeScript.
  typescript: { ignoreBuildErrors: true },
  transpilePackages: ["@patina/app-protocol"],
};

export default config;
