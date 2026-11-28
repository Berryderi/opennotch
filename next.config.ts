import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep the team's AGENTS.md; do not let Next regenerate it.
  agentRules: false,
  // Self-contained server bundle for the Docker image (see Dockerfile).
  output: "standalone",
  // The production server gzips proxied responses, and gzip buffers a Server-Sent Events stream: browsers then sit on
  // "Connecting" while curl (no Accept-Encoding) sees events fine. The hub's /events backend does not send no-transform.
  compress: false,
  // Founders Hub backend (runs separately; see docs/HUB.md). Its SSE stream and actions are proxied so the
  // browser talks to one origin. Access gate + rate limit: src/proxy.ts. Our own /api/mcp, /api/rooms, /api/events, /api/health are untouched.
  async rewrites() {
    const hub = (process.env.HUB_BACKEND_URL || "http://localhost:4100").replace(/\/$/, "");
    const paths = [
      "/events", "/api/company", "/api/gap", "/api/reset",
      "/api/pitch/start", "/api/pitch/say", "/api/pitch/end",
      "/api/interview/start", "/api/interview/ask", "/api/interview/end",
      "/api/runway/whatif", "/api/runway/reset",
      "/api/meeting/heard", "/api/meeting/build", "/api/meeting/clear",
      "/api/remind", "/api/remind/action", "/api/remind/schedule",
    ]; // explicit list: nothing else on the backend is reachable through us
    return paths.map((source) => ({ source, destination: `${hub}${source}` }));
  },
};

export default nextConfig;
