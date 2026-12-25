/** 임시 저장과 제출: 지출결의를 저장하고, 고른 파일을 올리고, 낸다. */
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  attachEvidence,
  createExpense,
  detachEvidence,
  editExpense,
  reattachEvidence,
  submitExpense,
} from "../actions";
import type { Pending, Saved, Slot } from "./evidence";
import { failText, FILE_MESSAGE, readDraft, tooBig, type Draft, type Errors } from "./view";

type Ref = { id: number; version: number };
type Failed = { ok: false; code: string; field?: string };

export function useSave(initial: Ref | null, initialFiles: Saved[]) {
  const router = useRouter();
  // 저장이 중간에 실패해도 다음 누름은 같은 건을 고친다(두 건이 생기지 않게).
  const ref = useRef(initial);
  const [saved, setSaved] = useState(initialFiles);
  const [pending, setPending] = useState<Pending[]>([]);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const fail = (done: Failed) => {
    setMessage(failText(done));
    return false;
  };
  const moved = (version: number) => {
    ref.current = { id: ref.current!.id, version };
  };

  async function store(draft: Draft) {
    const read = readDraft(draft);
    setErrors(read.ok ? {} : read.errors);
    if (!read.ok) {
      setMessage("빨간 칸을 확인해 주세요.");
      return false;
    }
    const at = ref.current;
    if (at) {
      const done = await editExpense({ ...read.value, expenseId: at.id, version: at.version });
      if (!done.ok) return fail(done);
      moved(done.data.version);
    } else {
      const done = await createExpense(read.value);
      if (!done.ok) return fail(done);
      ref.current = done.data;
    }
    for (const item of pending.filter((p) => !p.done)) {
      const form = new FormData();
      form.set("expenseId", String(ref.current!.id));
      form.set("version", String(ref.current!.version));
      form.set("slot", item.slot);
      form.set("file", item.file);
      const done = await attachEvidence(form);
      if (!done.ok) return fail(done);
      moved(done.data.version);
      setPending((list) => list.map((p) => (p === item ? { ...p, done: true } : p)));
    }
    return true;
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch {
      setMessage("연결이 끊겼어요. 다시 눌러 주세요.");
    } finally {
      setBusy(false);
    }
  }

  const leave = () => {
    router.push("/expenses");
    router.refresh();
  };

  return {
    saved,
    pending,
    errors,
    message,
    busy,
    save: (draft: Draft) =>
      run(async () => {
        if (await store(draft)) leave();
      }),
    submit: (draft: Draft) =>
      run(async () => {
        if (!(await store(draft))) return;
        const { id, version } = ref.current!;
        const done = await submitExpense({ expenseId: id, version });
        if (!done.ok) return void fail(done);
        leave();
      }),
    add: (slot: Slot, files: File[]) => {
      setMessage(files.some(tooBig) ? FILE_MESSAGE : "");
      const fine = files.filter((file) => !tooBig(file));
      setPending((list) => [...list, ...fine.map((file) => ({ slot, file }))]);
    },
    drop: (index: number) => setPending((list) => list.filter((_, i) => i !== index)),
    toggle: (file: Saved) =>
      run(async () => {
        const { id, version } = ref.current!;
        const act = file.inNextRound ? detachEvidence : reattachEvidence;
        const done = await act({ expenseId: id, version, fileId: file.id });
        if (!done.ok) return void fail(done);
        moved(done.data.version);
        // 낸 적 없는 파일을 빼면 지워지고, 낸 적 있는 파일은 남아 다시 넣을 수 있다.
        const gone = file.inNextRound && !file.sent;
        setSaved((list) =>
          list.flatMap((f) => {
            if (f.id !== file.id) return [f];
            return gone ? [] : [{ ...f, inNextRound: !f.inNextRound }];
          }),
        );
      }),
  };
}
