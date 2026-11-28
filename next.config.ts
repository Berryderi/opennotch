import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep the team's AGENTS.md; do not let Next regenerate it.
  agentRules: false,
  // Self-contained server bundle for the Docker image (see Dockerfile).
  output: "standalone",
  // Founders Hub backend (runs separately; see docs/HUB.md). Its SSE stream and actions are proxied so the
  // browser talks to one origin. Our own /api/mcp, /api/rooms, /api/events, /api/health are untouched.
  async rewrites() {
    const hub = (process.env.HUB_BACKEND_URL || "http://localhost:4100").replace(/\/$/, "");
    const paths = ["/events", "/api/company", "/api/pitch/:p*", "/api/interview/:p*", "/api/runway/:p*", "/api/gap", "/api/meeting/:p*", "/api/reset"];
    return paths.map((source) => ({ source, destination: `${hub}${source}` }));
  },
};

export default nextConfig;
