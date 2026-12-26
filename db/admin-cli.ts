/**
 * 처음 설치·잠김 복구. 비밀값·비밀번호는 인자가 아니라 입력으로 받는다(셸 기록에 남지 않게).
 *   pnpm admin:install --company <회사> --team <팀> --admin <이름> --login <아이디> [--trial]
 *     표준 입력 1줄째 INSTALL_SECRET, 2줄째 첫 비밀번호
 *   pnpm admin:recover <사람 id> [--login <아이디>]   (아이디가 없는 사람만 --login)
 *     표준 입력 1줄째 INSTALL_SECRET, 2줄째 새 비밀번호
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { install, recover } from "../src/flow/admin-setup";
import { systemClock } from "../src/time";
import { connect } from "./client";

/** 터미널이면 글자를 보이지 않게 하나씩 받고, 아니면 표준 입력의 줄을 차례로 읽는다. */
async function readHidden(...labels: string[]): Promise<string[]> {
  if (!process.stdin.isTTY) {
    const lines = (await text(process.stdin)).split(/\r?\n/);
    return labels.map((_label, i) => lines[i] ?? "");
  }
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: muted, terminal: true });
  const answers: string[] = [];
  for (const label of labels) {
    process.stderr.write(`${label}: `);
    answers.push(await new Promise<string>((resolve) => input.question("", resolve)));
    process.stderr.write("\n");
  }
  input.close();
  return answers;
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    company: { type: "string" },
    team: { type: "string" },
    admin: { type: "string" },
    login: { type: "string" },
    trial: { type: "boolean" },
  },
});
const [command, target] = positionals;
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL 이 없습니다");
if (command !== "install" && command !== "recover") throw new Error("install 또는 recover");

const { db, sql } = connect(url);
try {
  if (command === "install") {
    // 비밀번호는 앞뒤 공백까지 그대로다.
    const [secret = "", adminPassword = ""] = await readHidden("INSTALL_SECRET", "첫 비밀번호");
    const { company: companyName = "", team: teamName = "", admin: adminName = "" } = values;
    const { login: adminLogin = "", trial } = values;
    const person = { adminName, adminLogin, adminPassword, trial };
    const input = { secret: secret.trim(), companyName, teamName, ...person };
    const { adminId } = await install(db, input, process.env, systemClock);
    console.log(`설치했어요. 관리자 id: ${adminId}`);
  } else {
    const [secret = "", password = ""] = await readHidden("INSTALL_SECRET", "새 비밀번호");
    const person = { userId: Number(target), password, loginId: values.login };
    const input = { secret: secret.trim(), ...person };
    const { loginId } = await recover(db, input, process.env, systemClock);
    console.log(`복구했어요. 아이디: ${loginId}`);
  }
} finally {
  await sql.end();
}
