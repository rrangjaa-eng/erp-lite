import { expect, it } from "vitest";
import { connect } from "../../db/client";

// Cloud Run 은 Cloud SQL 을 유닉스 소켓으로 붙인다. scripts/gcp-setup.sh 가 만드는 주소 꼴을
// postgres.js 가 소켓 경로로 읽는지 지킨다(연결 이름에 콜론이 있다). 연결은 하지 않는다.
it("?host=/cloudsql/프로젝트:지역:인스턴스 는 소켓 경로가 된다", async () => {
  const { sql } = connect("postgres://erp:abc123@/erp?host=/cloudsql/proj:asia-northeast3:erp-lite-db");
  expect(sql.options.path).toBe("/cloudsql/proj:asia-northeast3:erp-lite-db/.s.PGSQL.5432");
  expect(sql.options.database).toBe("erp");
  expect(sql.options.user).toBe("erp");
  expect(sql.options.pass).toBe("abc123");
  await sql.end();
});
