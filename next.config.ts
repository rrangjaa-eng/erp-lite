import type { NextConfig } from "next";

const config: NextConfig = {
  // next dev 가 AGENTS.md 를 만들고 되살리지 않게 끈다. 작업 규칙은 CLAUDE.md 하나다.
  agentRules: false,
  // 증빙 파일 10MB(src/limits.ts)에 multipart 덧붙임을 더한 크기. 기본값은 1MB 다.
  experimental: { agentUpgrade: false, serverActions: { bodySizeLimit: "11mb" } },
};

export default config;
