/** 로그인 판정은 여기 한 곳: 세션 쿠키가 먼저이고, 없을 때만 개발용 로그인. */
import { cookies } from "next/headers";
import { getDb, type Db } from "../../db/client";
import { systemClock } from "../time";
import { loadActor } from "./access";
import { AppError, result } from "./errors";
import { actorFromToken, login, logout } from "./login";
import type { Actor } from "./permissions";

const SESSION_COOKIE = "session";
const DEV_COOKIE = "dev_user_id";

type CookieReader = { get(name: string): { value: string } | undefined };

const cookieOptions = { httpOnly: true, sameSite: "lax", path: "/" } as const;

/** 개발용 로그인은 운영 빌드에서는 설정이 잘못 켜져 있어도 쓰지 않는다. */
function requireDevLogin() {
  if (process.env.DEV_LOGIN !== "1" || process.env.NODE_ENV === "production") {
    throw new AppError("UNAUTHENTICATED");
  }
}

/** 요청이 들고 온 쿠키의 사람. */
async function actorFromCookies(db: Db, jar: CookieReader): Promise<Actor> {
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token !== undefined) return actorFromToken(db, token, systemClock);
  requireDevLogin();
  const value = jar.get(DEV_COOKIE)?.value;
  if (!value || !/^[1-9]\d{0,8}$/.test(value)) throw new AppError("UNAUTHENTICATED");
  return loadActor(db, Number(value));
}

export async function currentActor(db: Db): Promise<Actor> {
  return actorFromCookies(db, await cookies());
}

/** 화면을 열어도 되는 요청인가. proxy.ts 가 부른다. */
export async function signedIn(jar: CookieReader) {
  return (await result(() => actorFromCookies(getDb(), jar))).ok;
}

export async function startSession(db: Db, input: { loginId: string; password: string }) {
  const { token, expiresAt } = await login(db, input, systemClock);
  const secure = process.env.NODE_ENV === "production";
  (await cookies()).set(SESSION_COOKIE, token, { ...cookieOptions, secure, expires: expiresAt });
}

export async function endSession(db: Db) {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token !== undefined) await logout(db, token);
  jar.delete(SESSION_COOKIE);
  jar.delete(DEV_COOKIE);
}

export async function setDevUser(db: Db, userId: number) {
  requireDevLogin();
  const user = await loadActor(db, userId);
  (await cookies()).set(DEV_COOKIE, String(user.id), cookieOptions);
}
