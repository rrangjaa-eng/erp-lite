import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import type { Db } from "../../db/client";
import { users } from "../../db/schema";
import { AppError } from "./errors";
import type { Actor } from "./permissions";

// 개발용 로그인. 실제 인증을 붙일 때 이 파일을 바꾼다.
const COOKIE = "dev_user_id";

async function findUser(db: Db, userId: number): Promise<Actor> {
  const [user] = await db
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw new AppError("UNAUTHENTICATED");
  return user;
}

function requireDevLogin() {
  if (process.env.DEV_LOGIN !== "1") throw new AppError("UNAUTHENTICATED");
}

export async function currentActor(db: Db): Promise<Actor> {
  requireDevLogin();
  const value = (await cookies()).get(COOKIE)?.value;
  if (!value || !/^[1-9]\d{0,8}$/.test(value)) throw new AppError("UNAUTHENTICATED");
  return findUser(db, Number(value));
}

export async function setDevUser(db: Db, userId: number) {
  requireDevLogin();
  const user = await findUser(db, userId);
  (await cookies()).set(COOKIE, String(user.id), { httpOnly: true, sameSite: "lax", path: "/" });
}
