import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  // Few build workers: on a many-core machine Next starts one per core, and inside
  // Docker Desktop's VM that can exhaust memory and kill the engine mid-build.
  experimental: { cpus: 2 },
  // The console moved under /dashboard when the landing page became the homepage; keep old links working.
  async redirects() {
    return [
      { source: "/welcome", destination: "/", permanent: false },
      ...["messages", "analytics", "send", "load-test"].map((p) => ({
        source: `/${p}/:rest*`, destination: `/dashboard/${p}/:rest*`, permanent: false,
      })),
    ];
  },
};
export default config;
