"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { PeopleScreen, Person } from "../../../src/flow/admin-queries";
import { undoAdmin } from "../actions";
import { PersonForm, type Saved } from "./person-form";
import { errorText, teamAndRoles } from "./view";

const NEW = "new";
/** tokens.css --dur-toast 와 같은 5초. */
const TOAST_MS = 5000;

type Toast = { text: string; eventId?: number };

export function PeopleScreenView(screen: PeopleScreen) {
  const { people, can } = screen;
  const router = useRouter();
  const [selected, setSelected] = useState<number | typeof NEW>(people[0]?.id ?? NEW);
  const [toast, setToast] = useState<Toast | null>(null);
  // 폰에서 고치는 칸(시트)이 열려 있는가. PC 에서는 늘 목록 아래에 보인다.
  const [open, setOpen] = useState(false);
  const rows = useRef(new Map<number, HTMLButtonElement>());
  const panel = useRef<HTMLDivElement>(null);
  const person: Person | null = people.find((p) => p.id === selected) ?? null;

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const focusInPanel = (selector: string) =>
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(selector)?.focus());
  const focusName = () => focusInPanel("input");

  const choose = (id: number | typeof NEW) => {
    setSelected(id);
    setOpen(true);
  };

  const addPerson = () => {
    choose(NEW);
    focusName();
  };

  const close = () => {
    setOpen(false);
    if (person) rows.current.get(person.id)?.focus();
  };

  const onListKey = (event: KeyboardEvent, index: number) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null;
    if (step !== null) {
      event.preventDefault();
      const next = people[index + step];
      if (!next) return;
      setSelected(next.id);
      rows.current.get(next.id)?.focus();
    }
    if (event.key === "Enter") {
      event.preventDefault();
      choose(people[index]!.id);
      focusName();
    }
  };

  const onSaved = (saved: Saved) => {
    setOpen(false);
    if (saved.status === "requested") setToast({ text: "승인 요청을 보냈어요" });
    if (saved.status === "saved") {
      setToast({ text: "저장했어요", eventId: saved.eventId });
      // 새 사람은 만든 id 를 바로 고른다.
      if (selected === NEW) setSelected(Number(saved.target.split(":")[1]));
    }
    router.refresh();
  };

  const undo = async (eventId: number) => {
    setToast(null);
    const done = await undoAdmin({ eventId });
    if (!done.ok) setToast({ text: errorText(done.code, done.field) });
    else {
      setToast({ text: done.data.status === "saved" ? "되돌렸어요" : "승인 요청을 보냈어요" });
    }
    router.refresh();
  };

  return (
    <div className="screen">
      <div className="screen-scroll">
        <div className="title">
          <h1>사람</h1>
          <span className="count">{people.length}명</span>
          {can.people && (
            <button type="button" className="btn add" onClick={addPerson}>
              새 사람
            </button>
          )}
        </div>

        <div className="list">
          <table>
            <thead>
              <tr>
                <th className="col-name">이름</th>
                <th className="col-team">팀</th>
                <th>역할</th>
                <th className="col-state">상태</th>
                <th className="col-sub">팀 · 역할</th>
              </tr>
            </thead>
            <tbody>
              {people.map((p, index) => (
                <tr
                  key={p.id}
                  aria-selected={p.id === selected}
                  className={p.active ? undefined : "off"}
                  onClick={() => {
                    choose(p.id);
                    focusInPanel(".close");
                  }}
                >
                  <td className="col-name">
                    <button
                      type="button"
                      className="row-name"
                      ref={(el) => {
                        if (el) rows.current.set(p.id, el);
                        else rows.current.delete(p.id);
                      }}
                      tabIndex={p.id === (person?.id ?? people[0]!.id) ? 0 : -1}
                      onKeyDown={(event) => onListKey(event, index)}
                    >
                      {p.name}
                    </button>
                  </td>
                  <td className="col-team">{p.teamName}</td>
                  <td className="col-role">{p.roleNames.join(", ")}</td>
                  <td className="col-state">
                    <span className={p.active ? "state on" : "state"}>
                      {p.active ? "재직" : "비활성"}
                    </span>
                  </td>
                  <td className="col-sub" title={teamAndRoles(p.teamName, p.roleNames)}>
                    {teamAndRoles(p.teamName, p.roleNames)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div
        ref={panel}
        className={open ? "detail open" : "detail"}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
        }}
      >
        {/* 방금 만든 사람이 목록에 오기 전에는 칸을 내놓지 않는다(두 번 저장 방지). */}
        {person || selected === NEW ? (
          <PersonForm
            key={person ? `${person.id}:${person.version}` : NEW}
            screen={screen}
            person={person}
            onSaved={onSaved}
            onStale={() => router.refresh()}
            onClose={close}
          />
        ) : (
          <p className="panel">불러오고 있어요</p>
        )}
      </div>

      {can.people && (
        <div className="screen-bar">
          <button type="button" className="btn btn-primary" onClick={addPerson}>
            + 새 사람
          </button>
        </div>
      )}

      <div className="toast-area" role="status">
        {toast && (
          <div className="toast">
            <span>{toast.text}</span>
            {toast.eventId !== undefined && (
              <button type="button" onClick={() => undo(toast.eventId!)}>
                되돌리기
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
