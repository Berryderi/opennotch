import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep the team's AGENTS.md; do not let Next regenerate it.
  agentRules: false,
};

export default nextConfig;
