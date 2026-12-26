import type { NextConfig } from "next";
import { EVIDENCE_BODY_LIMIT_MB } from "./src/limits";

const config: NextConfig = {
  // next dev 가 AGENTS.md 를 만들고 되살리지 않게 끈다. 작업 규칙은 CLAUDE.md 하나다.
  agentRules: false,
  // 개발 도구 표시(role="status")가 화면의 알림 영역과 겹쳐 E2E 가 둘을 헷갈린다. 화면 판정은 앱 요소만으로 한다.
  devIndicators: false,
  // 개발 서버가 서버 행동의 인자(로그인·비밀번호 정하기)를 터미널에 찍지 않게 끈다.
  logging: { serverFunctions: false },
  // 본문 상한의 기본값은 1MB 라, 증빙 파일 상한(src/limits.ts)에서 계산한다.
  experimental: {
    agentUpgrade: false,
    serverActions: { bodySizeLimit: `${EVIDENCE_BODY_LIMIT_MB}mb` },
  },
};

export default config;
