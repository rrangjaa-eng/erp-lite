/**
 * 로그인하지 않은 화면 요청을 /login 으로 보내는 한 곳. 판정은 src/flow/session.ts 가 한다.
 * 서버 행동과 /api 는 각자 판정해 UNAUTHENTICATED 로 답하므로 여기를 지나지 않는다.
 * 지나게 하면 Next 가 본문을 10MB 까지만 넘겨 증빙 올리기(src/limits.ts)가 잘린다.
 */
import { NextResponse, type NextRequest } from "next/server";
import { signedIn } from "./src/flow/session";

export async function proxy(request: NextRequest) {
  if (await signedIn(request.cookies)) return NextResponse.next();
  return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: [
    {
      source: "/((?!login$|api/|_next/|fonts/|favicon\\.ico$).*)",
      missing: [{ type: "header", key: "next-action" }],
    },
  ],
};
