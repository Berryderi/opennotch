import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep the team's AGENTS.md; do not let Next regenerate it.
  agentRules: false,
  // Self-contained server bundle for the Docker image (see Dockerfile).
  output: "standalone",
};

export default nextConfig;
