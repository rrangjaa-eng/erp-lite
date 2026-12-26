import { cookies } from "next/headers";
import type { Db } from "../../db/client";
import { loadActor } from "./access";
import { AppError } from "./errors";
import type { Actor } from "./permissions";

// 개발용 로그인. 실제 인증을 붙일 때 이 파일을 바꾼다.
const COOKIE = "dev_user_id";

/** 운영 빌드에서는 설정이 잘못 켜져 있어도 쓰지 않는다. */
function requireDevLogin() {
  if (process.env.DEV_LOGIN !== "1" || process.env.NODE_ENV === "production") {
    throw new AppError("UNAUTHENTICATED");
  }
}

export async function currentActor(db: Db): Promise<Actor> {
  requireDevLogin();
  const value = (await cookies()).get(COOKIE)?.value;
  if (!value || !/^[1-9]\d{0,8}$/.test(value)) throw new AppError("UNAUTHENTICATED");
  return loadActor(db, Number(value));
}

export async function setDevUser(db: Db, userId: number) {
  requireDevLogin();
  const user = await loadActor(db, userId);
  (await cookies()).set(COOKIE, String(user.id), { httpOnly: true, sameSite: "lax", path: "/" });
}
