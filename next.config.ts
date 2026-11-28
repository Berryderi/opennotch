import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  output: "standalone",
  // Long-polls and media must not be buffered by gzip in production.
  compress: false,
};

export default nextConfig;
