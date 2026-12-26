import { describe, expect, it } from "vitest";
import {
  DUMMY_HASH,
  hashPassword,
  loginIdInput,
  passwordInput,
  verifyPassword,
} from "../../../src/flow/password";

describe("비밀번호 해시", () => {
  it("scrypt 상수와 솔트가 담기고, 같은 비밀번호도 해시가 다르다", async () => {
    const [a, b] = [await hashPassword("열두글자 비밀번호"), await hashPassword("열두글자 비밀번호")];
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    expect(a).not.toBe(b);
  });

  it("맞으면 true, 틀리면 false. 앞뒤 공백·한글·이모지를 그대로 본다", async () => {
    const plain = " 가나다🙂 라마바 ";
    const stored = await hashPassword(plain);
    expect(await verifyPassword(plain, stored)).toBe(true);
    expect(await verifyPassword(plain.trim(), stored)).toBe(false);
    expect(await verifyPassword("", stored)).toBe(false);
    expect(await verifyPassword("가".repeat(100_000), stored)).toBe(false);
  });

  it.each([
    "",
    "plain",
    "scrypt$32768$8$1$abc",
    "scrypt$0$8$1$c2FsdA$aGFzaA",
    "scrypt$32767$8$1$c2FsdA$aGFzaA",
    "scrypt$1073741824$8$1$c2FsdA$aGFzaA",
    "scrypt$32768$8$1$c2FsdA$",
    "bcrypt$32768$8$1$c2FsdA$aGFzaA",
  ])("형식이 깨진 저장값(%s)은 던지지 않고 false", async (stored) => {
    expect(await verifyPassword("아무거나12", stored)).toBe(false);
  });

  it("없는 아이디용 가짜 해시는 같은 상수이고 아무것과도 안 맞는다", async () => {
    expect(DUMMY_HASH).toMatch(/^scrypt\$32768\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    expect(await verifyPassword("아무거나12", DUMMY_HASH)).toBe(false);
  });

  it("비밀번호는 8~128자, 자르거나 다듬지 않는다", () => {
    for (const bad of ["", "1234567", "a".repeat(129)]) {
      expect(passwordInput.safeParse(bad).success).toBe(false);
    }
    for (const good of ["12345678", "a".repeat(128), " 가나다라마바사아 "]) {
      expect(passwordInput.parse(good)).toBe(good);
    }
  });

  it("아이디는 소문자로 바꾼 3~32자", () => {
    expect(loginIdInput.parse(" Kim.A ")).toBe("kim.a");
    expect(loginIdInput.parse("a_-".repeat(10))).toHaveLength(30);
    for (const bad of ["ab", "a".repeat(33), "김대표", "a b c", "a@b.com"]) {
      expect(loginIdInput.safeParse(bad).success).toBe(false);
    }
  });
});
