import type { NextConfig } from "next";
import path from "path";

// next.config.ts lives at the project root; resolve it without depending on
// the process cwd (the dev server / standalone server may be started from
// elsewhere). Falls back to cwd when __dirname is unavailable (ESM loading).
const projectRoot =
  typeof __dirname === "string" && __dirname ? __dirname : process.cwd();

const nextConfig: NextConfig = {
  output: "standalone",
  // Pin the workspace root explicitly: the analysis venv (.venv, whose bin/
  // symlinks point into the platform python outside the project) otherwise
  // makes Turbopack infer a wrong root and crash with "We couldn't find the
  // Next.js package from the project directory".
  turbopack: {
    root: projectRoot,
  },
  outputFileTracingRoot: projectRoot,
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;
