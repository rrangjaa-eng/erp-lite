"use client";

import type { PeopleScreen } from "../../../src/flow/admin-queries";
import { ListScreen, RowList, useRecords } from "../list-screen";
import { PersonForm } from "./person-form";
import { teamAndRoles } from "./view";

export function PeopleScreenView({ initial, ...screen }: PeopleScreen & { initial?: number }) {
  const { people, can } = screen;
  const records = useRecords(people, initial);
  const { selection, item: person } = records;

  return (
    <ListScreen
      title="사람"
      count={`${people.length}명`}
      add={can.people ? { label: "새 사람", onAdd: records.add } : undefined}
      selection={selection}
      toast={records.toast.node}
      list={
        <RowList
          rows={people}
          rowKey={(p): number | string => p.id}
          current={person?.id ?? null}
          selection={selection}
          off={(p) => !p.active}
          columns={[
            { head: "이름", className: "col-name", cell: (p) => p.name },
            { head: "팀", className: "col-team", cell: (p) => p.teamName },
            { head: "역할", className: "col-role", cell: (p) => p.roleNames.join(", ") },
            {
              head: "상태",
              className: "col-state",
              cell: (p) => (
                <span className={p.active ? "state on" : "state"}>
                  {p.active ? "재직" : "비활성"}
                </span>
              ),
            },
            {
              head: "팀 · 역할",
              className: "col-sub",
              cell: (p) => teamAndRoles(p.teamName, p.roleNames),
            },
          ]}
        />
      }
      detail={records.detail((item, key) => (
        <PersonForm
          key={key}
          screen={screen}
          person={item}
          onSaved={records.onSaved}
          onStale={records.onStale}
          onClose={selection.close}
        />
      ))}
    />
  );
}
