/**
 * 처음 설치·잠김 복구. 비밀값은 인자가 아니라 입력으로 받는다(셸 기록에 남지 않게).
 *   pnpm admin:install --company <회사> --team <팀> --admin <이름>
 *   pnpm admin:recover <사람 id>
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { install, recover } from "../src/flow/admin-setup";
import { systemClock } from "../src/time";
import { connect } from "./client";

/** 터미널이면 글자를 보이지 않게 받고, 아니면 표준 입력을 그대로 읽는다. */
async function readSecret(): Promise<string> {
  if (!process.stdin.isTTY) return (await text(process.stdin)).trim();
  process.stderr.write("INSTALL_SECRET: ");
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true });
  const line = await new Promise<string>((resolve) => input.question("", resolve));
  input.close();
  process.stderr.write("\n");
  return line;
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    company: { type: "string" },
    team: { type: "string" },
    admin: { type: "string" },
  },
});
const [command, target] = positionals;
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL 이 없습니다");
if (command !== "install" && command !== "recover") throw new Error("install 또는 recover");

const { db, sql } = connect(url);
try {
  const secret = await readSecret();
  if (command === "install") {
    const { company: companyName = "", team: teamName = "", admin: adminName = "" } = values;
    const input = { secret, companyName, teamName, adminName };
    const { adminId } = await install(db, input, process.env, systemClock);
    console.log(`설치했어요. 관리자 id: ${adminId}`);
  } else {
    await recover(db, { secret, userId: Number(target) }, process.env, systemClock);
    console.log("복구했어요.");
  }
} finally {
  await sql.end();
}
