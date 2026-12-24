import { describe, expect, it } from "vitest";
import { sniffEvidenceType } from "../../../src/flow/evidence";
import { createEvidenceStore } from "../../../src/flow/evidence-store";
import { samples } from "../../helpers/files";

describe("증빙 형식 판정(앞부분 바이트)", () => {
  it.each(Object.entries(samples.allowed))("%s 허용", (mime, bytes) => {
    expect(sniffEvidenceType(bytes)).toBe(mime);
  });

  it.each(Object.entries(samples.rejected))("%s 거부", (_name, bytes) => {
    expect(sniffEvidenceType(bytes)).toBeNull();
  });
});

describe("증빙 저장소", () => {
  it.each([undefined, "", "s3"])("EVIDENCE_STORE=%j 는 설정 오류", (kind) => {
    expect(() => createEvidenceStore({ EVIDENCE_STORE: kind })).toThrow("SETTING_INVALID");
  });

  it("난수 키가 아니면(경로 벗어나기) 거부", async () => {
    const store = createEvidenceStore({ EVIDENCE_STORE: "local", EVIDENCE_DIR: "/tmp/never" });
    await expect(store.get("../etc/passwd")).rejects.toThrow("NOT_FOUND");
    await expect(store.put("a/b", new Uint8Array(1))).rejects.toThrow("NOT_FOUND");
    await expect(store.delete("..")).rejects.toThrow("NOT_FOUND");
  });
});
