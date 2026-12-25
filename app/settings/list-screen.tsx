"use client";

/** 설정 화면의 틀: 위에 촘촘한 목록, 아래(폰은 시트) 고치는 칸, 되돌리기 알림. */
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { AdminResult } from "../../src/flow/admin-action";
import { undoAdmin } from "./actions";
import { errorText } from "./text";

/** tokens.css --dur-toast 와 같은 5초. */
const TOAST_MS = 5000;

export type Saved = AdminResult | { status: "unchanged" };

export function useSelection<K extends string | number>(initial: K) {
  const [selected, setSelected] = useState<K>(initial);
  // 폰에서 고치는 칸(시트)이 열려 있는가. PC 에서는 늘 목록 아래에 보인다.
  const [open, setOpen] = useState(false);
  const rows = useRef(new Map<K, HTMLButtonElement>());
  const panel = useRef<HTMLDivElement>(null);

  const focusInPanel = (selector: string) =>
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(selector)?.focus());

  return {
    selected,
    setSelected,
    open,
    setOpen,
    rows,
    panel,
    focusInPanel,
    choose(key: K) {
      setSelected(key);
      setOpen(true);
    },
    close() {
      setOpen(false);
      rows.current.get(selected)?.focus();
    },
  };
}

export type Selection<K extends string | number> = ReturnType<typeof useSelection<K>>;

export type Column<T> = { head: string; className: string; cell: (row: T) => ReactNode };

const NEW = "new";

/** 번호 있는 것을 고르고, 새로 만들고, 저장하는 화면(사람·팀). */
export function useRecords<T extends { id: number; version: number }>(
  rows: readonly T[],
  initial: number | undefined,
) {
  const selection = useSelection<number | string>(initial ?? rows[0]?.id ?? NEW);
  const toast = useToast();
  const router = useRouter();
  // 승인 요청을 보낸 칸은 저장돼 있는 값으로 다시 연다(같은 요청을 두 번 보내지 않게).
  const [asked, setAsked] = useState(0);
  const { selected } = selection;
  const item = rows.find((row) => row.id === selected) ?? null;

  return {
    selection,
    toast,
    item,
    onStale: () => router.refresh(),
    add() {
      selection.choose(NEW);
      selection.focusInPanel("input");
    },
    onSaved(saved: Saved) {
      selection.setOpen(false);
      if (saved.status === "requested") setAsked((count) => count + 1);
      // 새로 만든 것은 그 id 를 바로 고른다.
      if (saved.status === "saved" && selected === NEW) {
        selection.setSelected(Number(saved.target.split(":")[1]));
      }
      toast.saved(saved);
    },
    onDeleted(saved: Saved) {
      selection.setOpen(false);
      selection.setSelected(rows.find((row) => row.id !== selected)?.id ?? NEW);
      toast.saved(saved, "지웠어요");
    },
    /** 고치는 칸. 방금 만든 것이 목록에 오기 전에는 칸을 내놓지 않는다(두 번 저장 방지). */
    detail: (form: (item: T | null, key: string) => ReactNode) =>
      item || selected === NEW ? (
        form(item, `${item ? `${item.id}:${item.version}` : NEW}:${asked}`)
      ) : (
        <p className="panel">불러오고 있어요</p>
      ),
  };
}

type ListProps<T, K extends string | number> = {
  rows: readonly T[];
  rowKey: (row: T) => K;
  /** 첫 칸이 누르는 이름이다. */
  columns: readonly Column<T>[];
  /** 지금 고른 줄. */
  current: K | null;
  selection: Selection<K>;
  off?: (row: T) => boolean;
};

export function RowList<T, K extends string | number>(props: ListProps<T, K>) {
  const { rows, rowKey, columns, current, selection, off } = props;
  const [first, ...rest] = columns;
  const tabStop = current ?? (rows[0] ? rowKey(rows[0]) : null);

  const onKey = (event: KeyboardEvent, index: number) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null;
    if (step !== null) {
      event.preventDefault();
      const next = rows[index + step];
      if (!next) return;
      selection.setSelected(rowKey(next));
      selection.rows.current.get(rowKey(next))?.focus();
    }
    if (event.key === "Enter") {
      event.preventDefault();
      selection.choose(rowKey(rows[index]!));
      selection.focusInPanel("input, select, .actions .btn");
    }
  };

  return (
    <div className="list">
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.className} className={column.className}>
                {column.head}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const key = rowKey(row);
            return (
              <tr
                key={key}
                aria-selected={key === current}
                className={off?.(row) ? "off" : undefined}
                onClick={() => {
                  selection.choose(key);
                  selection.focusInPanel(".close");
                }}
              >
                <td className={first!.className}>
                  <button
                    type="button"
                    className="row-name"
                    ref={(el) => {
                      if (el) selection.rows.current.set(key, el);
                      else selection.rows.current.delete(key);
                    }}
                    tabIndex={key === tabStop ? 0 : -1}
                    onKeyDown={(event) => onKey(event, index)}
                  >
                    {first!.cell(row)}
                  </button>
                </td>
                {rest.map((column) => (
                  <td key={column.className} className={column.className}>
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 저장·되돌리기 알림. */
export function useToast() {
  const router = useRouter();
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const undo = async (eventId: number) => {
    const done = await undoAdmin({ eventId });
    if (!done.ok) setToast({ text: errorText(done.code, done.field) });
    else {
      setToast({ text: done.data.status === "saved" ? "되돌렸어요" : "승인 요청을 보냈어요" });
    }
    router.refresh();
  };

  return {
    say: (text: string) => setToast({ text }),
    /** 알림과 함께 되돌리기를 내놓는다. */
    offer: (text: string, undo: () => void) => setToast({ text, undo }),
    /** 저장 결과를 알리고 화면을 새로 읽는다. */
    saved(result: Saved, text = "저장했어요") {
      if (result.status === "requested") setToast({ text: "승인 요청을 보냈어요" });
      if (result.status === "saved") {
        const { eventId } = result;
        setToast({ text, undo: () => void undo(eventId) });
      }
      router.refresh();
    },
    node: (
      <div className="toast-area" role="status">
        {toast && (
          <div className="toast">
            <span>{toast.text}</span>
            {toast.undo && (
              <button
                type="button"
                onClick={() => {
                  setToast(null);
                  toast.undo!();
                }}
              >
                되돌리기
              </button>
            )}
          </div>
        )}
      </div>
    ),
  };
}

type ScreenProps = {
  title: string;
  count: string;
  /** 새로 만들기: PC 는 제목 옆, 폰은 아래 큰 버튼. */
  add?: { label: string; onAdd: () => void };
  /** 폰 아래 큰 버튼(새로 만들기가 없는 화면). */
  bar?: { label: string; onPress: () => void } | null;
  /** 목록 위에 두는 것. */
  top?: ReactNode;
  list: ReactNode;
  detail: ReactNode;
  selection: { open: boolean; panel: Selection<string>["panel"]; close: () => void };
  toast: ReactNode;
};

export function ListScreen(props: ScreenProps) {
  const { title, count, add, top, list, detail, selection, toast } = props;
  const bar = add ? { label: `+ ${add.label}`, onPress: add.onAdd } : props.bar;
  return (
    <div className="screen">
      <div className="screen-scroll">
        <div className="title">
          <h1>{title}</h1>
          <span className="count">{count}</span>
          {add && (
            <button type="button" className="btn add" onClick={add.onAdd}>
              {add.label}
            </button>
          )}
        </div>
        {top}
        {list}
      </div>

      <div
        ref={selection.panel}
        className={selection.open ? "detail open" : "detail"}
        onKeyDown={(event) => {
          if (event.key === "Escape") selection.close();
        }}
      >
        {detail}
      </div>

      {bar && (
        <div className="screen-bar">
          <button type="button" className="btn btn-primary" onClick={bar.onPress}>
            {bar.label}
          </button>
        </div>
      )}
      {toast}
    </div>
  );
}
