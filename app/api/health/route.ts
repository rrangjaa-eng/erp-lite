import { healthResponse } from "../../../src/flow/health";

// 빌드 때 미리 만들지 않는다(빌드에는 DB 가 없다).
export const dynamic = "force-dynamic";

export const GET = () => healthResponse();
