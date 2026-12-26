/** 비밀번호 해시와 아이디·비밀번호의 모양. 저장값은 `scrypt$N$r$p$솔트$해시`(base64url). */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";

const N = 32_768;
const R = 8;
const P = 1;
const SALT_BYTES = 16;
const KEY_BYTES = 32;
/** N=32768·r=8 은 32MiB 라 기본 상한(32MiB)으로는 모자란다. */
const MAX_MEMORY = 64 * 1024 * 1024;

export const PASSWORD_MAX = 128;
export const passwordInput = z
  .string()
  .min(8, "비밀번호는 8자부터예요.")
  .max(PASSWORD_MAX, `비밀번호는 ${PASSWORD_MAX}자까지예요.`);

/** 아이디는 대소문자를 가리지 않는다. 저장과 로그인이 같은 모양을 쓴다. */
export const loginIdInput = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.string().regex(/^[a-z0-9._-]{3,32}$/, "아이디는 영문·숫자·._- 3~32자예요."));

const derive = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt);
const key = (plain: string, salt: Buffer, n: number, r: number, p: number) =>
  derive(plain, salt, KEY_BYTES, { N: n, r, p, maxmem: MAX_MEMORY });

const format = (salt: Buffer, hash: Buffer) =>
  ["scrypt", N, R, P, salt.toString("base64url"), hash.toString("base64url")].join("$");

export async function hashPassword(plain: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  return format(salt, await key(plain, salt, N, R, P));
}

/** 저장값이 깨졌거나 감당 못 할 상수면 틀린 것으로 본다. */
export async function verifyPassword(plain: string, stored: string): Promise<boolean> {
  const found = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([\w-]+)\$([\w-]+)$/.exec(stored);
  if (!found) return false;
  const [, n, r, p, salt, hash] = found;
  const expected = Buffer.from(hash!, "base64url");
  if (expected.length !== KEY_BYTES) return false;
  try {
    const actual = await key(plain, Buffer.from(salt!, "base64url"), Number(n), Number(r), Number(p));
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** 없는 아이디에도 같은 시간을 쓰려고 대신 맞대 보는 값. 어떤 비밀번호와도 안 맞는다. */
export const DUMMY_HASH = format(randomBytes(SALT_BYTES), randomBytes(KEY_BYTES));
