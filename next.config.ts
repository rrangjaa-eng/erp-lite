import type { NextConfig } from "next";

const config: NextConfig = {
  // 증빙 파일 10MB(src/limits.ts)에 multipart 덧붙임을 더한 크기. 기본값은 1MB 다.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
};

export default config;
