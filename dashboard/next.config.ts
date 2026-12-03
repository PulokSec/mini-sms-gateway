import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  // Few build workers: on a many-core machine Next starts one per core, and inside
  // Docker Desktop's VM that can exhaust memory and kill the engine mid-build.
  experimental: { cpus: 2 },
};
export default config;
