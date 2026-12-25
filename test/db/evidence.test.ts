import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { evidenceFiles } from "../../db/schema";
import { attachEvidence, commit, readEvidence } from "../../src/flow/evidence";
import type { Actor } from "../../src/flow/permissions";
import { getExpense } from "../../src/flow/queries";
import { transition } from "../../src/flow/transition";
import { fixedClock } from "../helpers/clock";
import { openTestDb, DATABASE_URL } from "../helpers/db";
import { samples } from "../helpers/files";
import { draft } from "../helpers/flow";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

const clock = fixedClock("2026-12-24T03:00:00Z");
const pdf = samples.allowed["application/pdf"];

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;
let dir: string;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL);
  t = await openTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.sql.end();
});
beforeEach(async () => {
  u = await t.reset();
  jar.clear();
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = await mkdtemp(join(tmpdir(), "erp-evidence-"));
  vi.stubEnv("DEV_LOGIN", "1");
  vi.stubEnv("EVIDENCE_STORE", "local");
  vi.stubEnv("EVIDENCE_DIR", dir);
});

type Draft = Awaited<ReturnType<typeof draft>>;
const make = () => draft(t.db, u.member, clock);
const stored = () => readdir(dir);
const detail = (id: number, actor: Actor = u.admin) =>
  t.db.transaction((tx) => getExpense(tx, actor, id));
const file = (bytes: Uint8Array = pdf, name = "계약서.pdf") =>
  new File([bytes as BlobPart], name, { type: "text/plain" });
const attach = (e: Draft, actor: Actor = u.member, f = file(), version = e.version) =>
  attachEvidence(t.db, actor, clock, { expenseId: e.id, version, file: f });
const login = (actor: Actor) => jar.set("dev_user_id", String(actor.id));

describe("올리기", () => {
  it("내용으로 형식을 정해 저장하고 상세에 보인다(저장 키는 안 나간다)", async () => {
    const e = await make();
    const done = await attach(e);
    expect(done).toEqual({ id: e.id, version: e.version + 1 });
    const [row] = await t.db.select().from(evidenceFiles);
    expect(row).toMatchObject({
      fileName: "계약서.pdf",
      mime: "application/pdf",
      sizeBytes: pdf.length,
      uploadedBy: u.member.id,
    });
    expect(row!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await stored()).toEqual([row!.storageKey]);
    const seen = await detail(e.id, u.member);
    expect(seen.evidence).toMatchObject([{ id: row!.id, fileName: "계약서.pdf" }]);
    expect(JSON.stringify(seen)).not.toContain(row!.storageKey);
    expect(seen.actions).toEqual(expect.arrayContaining(["attach", "detach"]));
  });

  it.each([
    ["이름만 pdf 인 html", file(samples.rejected.html, "a.pdf")],
    ["실행 파일", file(samples.rejected.exe, "a.exe")],
    ["빈 파일", file(new Uint8Array(0))],
    ["10MB 초과", file(Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]))],
    ["경로가 든 이름", file(pdf, "../a.pdf")],
    ["너무 긴 이름", file(pdf, `${"가".repeat(200)}.pdf`)],
  ])("%s 거부", async (_name, f) => {
    const e = await make();
    await expect(attach(e, u.member, f)).rejects.toMatchObject({
      code: "INVALID_INPUT",
      field: "file",
    });
    expect(await stored()).toEqual([]);
  });

  it("정확히 10MB 는 통과", async () => {
    const e = await make();
    const big = Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024 - pdf.length)]);
    await attach(e, u.member, file(big));
    expect((await detail(e.id)).evidence[0]?.sizeBytes).toBe(10 * 1024 * 1024);
  });

  it("11번째 파일은 거부하고 남기지 않는다", async () => {
    const e = await make();
    let { version } = e;
    for (let i = 0; i < 10; i++) {
      ({ version } = await attach(e, u.member, file(), version));
    }
    await expect(attach(e, u.member, file(), version)).rejects.toMatchObject({ field: "file" });
    expect(await stored()).toHaveLength(10);
    expect((await detail(e.id)).evidence).toHaveLength(10);
  });

  it("작성자가 아니면, 옛 version 이면 거부하고 저장한 파일을 지운다", async () => {
    const e = await make();
    await expect(attach(e, u.admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(attach(e, u.member, file(), e.version + 1)).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(await stored()).toEqual([]);
    expect(await t.db.select().from(evidenceFiles)).toEqual([]);
  });
});

describe("빼기·지우기", () => {
  async function withFile() {
    const e = await make();
    const { version } = await attach(e);
    const [row] = await t.db.select().from(evidenceFiles);
    const run = (actor: Actor, action: "detach" | "delete" | "submit", v = version) =>
      commit(t.db, (tx) =>
        transition(tx, e.id, action, actor, clock, { version: v, fileId: row!.id }),
      );
    return { id: e.id, fileId: row!.id, run };
  }

  it("작성자는 초안에서 뺄 수 있고 파일도 지워진다", async () => {
    const e = await withFile();
    await expect(e.run(u.admin, "detach")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await stored()).toHaveLength(1);
    expect(await e.run(u.member, "detach")).not.toHaveProperty("removedKeys");
    expect(await stored()).toEqual([]);
    expect((await detail(e.id)).evidence).toEqual([]);
  });

  it("제출 뒤에는 올리지도 빼지도 못한다", async () => {
    const e = await withFile();
    const { version } = await e.run(u.member, "submit");
    await expect(e.run(u.member, "detach", version)).rejects.toMatchObject({
      code: "INVALID_STATE",
    });
    await expect(
      attachEvidence(t.db, u.member, clock, { expenseId: e.id, version, file: file() }),
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(await stored()).toHaveLength(1);
  });

  it("남의 지출결의 파일 id 로는 뺄 수 없다", async () => {
    const e = await withFile();
    const mine = await make();
    await expect(
      commit(t.db, (tx) =>
        transition(tx, mine.id, "detach", u.member, clock, {
          version: mine.version,
          fileId: e.fileId,
        }),
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await stored()).toHaveLength(1);
  });

  it("초안을 지우면 파일 줄과 저장물도 지워진다", async () => {
    const e = await withFile();
    await e.run(u.member, "delete");
    expect(await stored()).toEqual([]);
    expect(await t.db.select().from(evidenceFiles)).toEqual([]);
  });
});

describe("내려받기", () => {
  it("지출결의를 볼 수 있는 사람만", async () => {
    const e = await make();
    await attach(e);
    const [row] = await t.db.select().from(evidenceFiles);
    for (const actor of [u.member, u.admin]) {
      const got = await readEvidence(t.db, actor, row!.id);
      expect(Buffer.from(got.bytes).equals(Buffer.from(pdf))).toBe(true);
    }
    // 아직 안 낸 초안이라 view_all 에게도 안 보인다.
    for (const actor of [u.other, u.lead, u.officer]) {
      await expect(readEvidence(t.db, actor, row!.id)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
    }
    await expect(readEvidence(t.db, u.admin, 9999)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("서버 행동으로 올리고 빼며, 내려받기 주소는 첨부·nosniff 로 보낸다", async () => {
    const a = await import("../../src/flow/action");
    const { GET } = await import("../../app/api/evidence/[id]/route");
    const get = (id: number | string) =>
      GET(new Request("http://x/"), { params: Promise.resolve({ id: String(id) }) });
    const e = await make();

    expect((await get(1)).status).toBe(401);
    login(u.member);
    const form = new FormData();
    form.set("expenseId", String(e.id));
    form.set("version", String(e.version));
    form.set("file", file(pdf, "영수증 (1)'.pdf"));
    const up = await a.attachEvidenceAction(form);
    expect(up).toEqual({ ok: true, data: { id: e.id, version: e.version + 1 } });
    expect(await a.attachEvidenceAction({})).toMatchObject({ code: "INVALID_INPUT" });
    const [row] = await t.db.select().from(evidenceFiles);

    const res = await get(row!.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent("영수증 ")}%281%29%27.pdf`,
    );
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(pdf))).toBe(true);
    expect((await get("abc")).status).toBe(400);
    login(u.other);
    expect((await get(row!.id)).status).toBe(404);

    login(u.member);
    const down = await a.detachEvidenceAction({
      expenseId: e.id,
      version: e.version + 1,
      fileId: row!.id,
    });
    expect(down).toEqual({ ok: true, data: { id: e.id, version: e.version + 2 } });
    expect(await stored()).toEqual([]);
  });
});
