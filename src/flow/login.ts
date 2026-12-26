/** 아이디·비밀번호 로그인과 세션. 쿠키는 session.ts 가 다루고, 여기는 DB 만 본다. */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import type { Db } from "../../db/client";
import { sessions, users } from "../../db/schema";
import { addMs, type Clock } from "../time";
import { loadActor } from "./access";
import { AppError } from "./errors";
import { DUMMY_HASH, loginIdInput, PASSWORD_MAX, verifyPassword } from "./password";
import type { Actor } from "./permissions";

export const SESSION_MS = 14 * 24 * 60 * 60 * 1000;
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60 * 1000;
/** 32바이트 난수의 base64url. */
const TOKEN = /^[\w-]{43}$/;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * 실패는 까닭을 가리지 않고 LOGIN_FAILED 하나다. 어느 길이든 해시를 한 번 맞대 같은 시간이 든다.
 * 그 사람 줄을 잠가 동시에 틀려도 빠짐없이 세고, 센 것은 확정한 뒤에 거절한다.
 */
export async function login(
  db: Db,
  input: { loginId: string; password: string },
  clock: Clock,
): Promise<{ token: string; expiresAt: Date }> {
  const id = loginIdInput.safeParse(input.loginId);
  const password = input.password.length <= PASSWORD_MAX ? input.password : "";
  const session = await db.transaction(async (tx) => {
    const [user] = id.success
      ? await tx.select().from(users).where(eq(users.loginId, id.data)).for("update")
      : [];
    const right = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user?.active) return null;
    const now = clock.now();
    const { lockedUntil } = user;
    if (lockedUntil && lockedUntil > now) return null;
    const counter = eq(users.id, user.id);
    if (!right) {
      // 잠금이 풀린 뒤에는 처음부터 다시 센다.
      const failedLogins = (lockedUntil ? 0 : user.failedLogins) + 1;
      await tx
        .update(users)
        .set({ failedLogins, lockedUntil: failedLogins >= LOCK_AFTER ? addMs(now, LOCK_MS) : null })
        .where(counter);
      return null;
    }
    await tx.update(users).set({ failedLogins: 0, lockedUntil: null }).where(counter);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = addMs(now, SESSION_MS);
    await tx
      .insert(sessions)
      .values({ tokenHash: tokenHash(token), userId: user.id, createdAt: now, expiresAt });
    return { token, expiresAt };
  });
  if (!session) throw new AppError("LOGIN_FAILED");
  return session;
}

export async function logout(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash(token)));
}

/** 만료 전 세션의 사람. 활성 확인은 loadActor 가 한다. */
export async function actorFromToken(db: Db, token: string, clock: Clock): Promise<Actor> {
  if (!TOKEN.test(token)) throw new AppError("UNAUTHENTICATED");
  const [row] = await db
    .select({ userId: sessions.userId })
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash(token)), gt(sessions.expiresAt, clock.now())));
  if (!row) throw new AppError("UNAUTHENTICATED");
  return loadActor(db, row.userId);
}
