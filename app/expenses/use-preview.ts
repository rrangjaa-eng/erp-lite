/** 적는 동안의 서버 미리보기. 금액이 읽히기 전에는 묻지 않고, 늦게 온 옛 답은 버린다. */
import { useEffect, useState } from "react";
import type { Preview } from "../../src/flow/expense-screen";
import { previewExpense } from "../actions";
import { failText, parseAmount, parseCount, type Draft } from "./view";

export type Shown = { supply: number; data: Preview } | { error: string } | null;

export function usePreview({ method, taxKindId, categoryId, amount, count, evidenceDate }: Draft) {
  const [shown, setShown] = useState<{ key: string; value: Shown }>({ key: "", value: null });
  const supply = parseAmount(amount);
  const people = parseCount(method === "company_borne" ? count : "1");
  const key =
    supply.ok && people.ok && taxKindId !== null && categoryId !== null && evidenceDate !== ""
      ? JSON.stringify({
          supplyKrw: supply.value,
          taxKindId,
          categoryId,
          recipientCount: people.value,
          evidenceDate,
        })
      : "";

  useEffect(() => {
    if (!key) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const input = JSON.parse(key) as { supplyKrw: number };
      const done = await previewExpense(input);
      if (stale) return;
      const value = done.ok
        ? { supply: input.supplyKrw, data: done.data }
        : { error: failText(done) };
      setShown({ key, value });
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [key]);

  // 적은 값이 바뀌면 옛 금액을 새 값의 설명처럼 보여 주지 않는다.
  return { preview: shown.key === key ? shown.value : null, waiting: key !== "" && shown.key !== key };
}
