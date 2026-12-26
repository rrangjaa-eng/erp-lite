import { expect, it } from "vitest";
import { e2eDatabaseName } from "../../db/e2e-reset";

it("이름이 _e2e 로 끝나는 DB 만 지운다", () => {
  expect(e2eDatabaseName("postgres://u:p@localhost:5432/erp_e2e")).toBe("erp_e2e");
  for (const url of [
    "postgres://u:p@localhost:5432/erp",
    "postgres://u:p@localhost:5432/erp_e2e_old",
    "postgres://u:p@localhost:5432/",
    'postgres://u:p@localhost:5432/a"b_e2e',
  ]) {
    expect(() => e2eDatabaseName(url)).toThrow("_e2e");
  }
});
