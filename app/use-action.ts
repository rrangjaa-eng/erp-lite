"use client";

/** 서버 행동 하나를 누르는 공통 순서: 잠그기 → 결과 → 오류 문구 → 화면 새로 읽기. */
import { useRouter } from "next/navigation";
import { useState } from "react";
import { failText } from "./expenses/view";

export function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function run<T extends { ok: boolean; code?: string }>(
    action: () => Promise<T>,
    after: (done: Extract<T, { ok: true }>) => void,
  ) {
    setBusy(true);
    setMessage("");
    try {
      const done = await action();
      if (done.ok) after(done as Extract<T, { ok: true }>);
      else setMessage(failText({ code: done.code! }));
      router.refresh();
    } catch {
      setMessage("연결이 끊겼어요. 다시 눌러 주세요.");
    } finally {
      setBusy(false);
    }
  }

  return { busy, message, setMessage, run };
}
