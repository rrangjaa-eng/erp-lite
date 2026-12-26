import { defineConfig } from "@playwright/test";

const PORT = 3217;
const DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/erp_e2e";

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  forbidOnly: !!process.env.CI,
  timeout: 90_000,
  use: { baseURL: `http://localhost:${PORT}`, trace: "off" },
  webServer: {
    // 개발 로그인은 운영 빌드에서 막혀 있어(src/flow/session.ts) 개발 서버로 시험한다(D-038).
    command: [
      "node --experimental-transform-types --import ./db/ts-resolve.mjs db/e2e-reset.ts",
      "pnpm db:migrate",
      "pnpm db:seed",
      `pnpm exec next dev -p ${PORT}`,
    ].join(" && "),
    env: {
      DATABASE_URL,
      DEV_LOGIN: "1",
      EVIDENCE_STORE: "local",
      EVIDENCE_DIR: ".data/e2e-evidence",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    port: PORT,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
