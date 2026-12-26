import { describe, expect, it } from "vitest";
import { maskAccount } from "../../../src/flow/queries";

describe("계좌 가림", () => {
  it.each([
    ["123456", "***3456"],
    ["12345678904821", "***4821"],
    ["00000000000000000001", "***0001"],
  ])("%s → %s", (payeeAccountNo, masked) => {
    const row = { payeeBank: "국민은행", payeeAccountNo };
    expect(maskAccount(row)).toEqual({ payeeBank: "국민은행", payeeAccountNo: masked });
    expect(row.payeeAccountNo).toBe(payeeAccountNo); // 원본은 그대로
  });
});
