# 서비스·마이그레이션 작업·첫 관리자 작업이 같이 쓰는 이미지.
FROM node:22-slim AS base
ENV COREPACK_HOME=/opt/corepack COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
# pnpm 판(package.json packageManager)을 이미지에 담아 실행 때 내려받지 않는다.
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && corepack install

FROM base AS build
ENV CI=true
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod && rm -rf .next/cache

FROM base
ENV NODE_ENV=production PORT=8080
COPY --from=build /app ./
USER node
EXPOSE 8080
CMD ["pnpm", "start"]
