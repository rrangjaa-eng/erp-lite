import type { NextConfig } from "next";
import { EVIDENCE_BODY_LIMIT_MB } from "./src/limits";

const config: NextConfig = {
  // next dev 가 AGENTS.md 를 만들고 되살리지 않게 끈다. 작업 규칙은 CLAUDE.md 하나다.
  agentRules: false,
  // 본문 상한의 기본값은 1MB 라, 증빙 파일 상한(src/limits.ts)에서 계산한다.
  experimental: {
    agentUpgrade: false,
    serverActions: { bodySizeLimit: `${EVIDENCE_BODY_LIMIT_MB}mb` },
  },
};

export default config;
