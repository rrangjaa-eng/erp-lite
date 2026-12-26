"use client";

import type { TeamsScreen, Team } from "../../../src/flow/admin-queries";
import { ListScreen, RowList, useRecords } from "../list-screen";
import { TeamForm } from "./team-form";

export function TeamsScreenView({ initial, ...screen }: TeamsScreen & { initial?: number }) {
  const { teams } = screen;
  const records = useRecords(teams, initial);
  const { selection, item: team } = records;

  const leadText = (t: Team) => t.leadName ?? "없음";

  return (
    <ListScreen
      title="팀·팀장"
      count={`${teams.length}팀`}
      add={{ label: "새 팀", onAdd: records.add }}
      selection={selection}
      toast={records.toast.node}
      list={
        <RowList
          rows={teams}
          rowKey={(t): number | string => t.id}
          current={team?.id ?? null}
          selection={selection}
          columns={[
            { head: "팀", className: "col-name", cell: (t) => t.name },
            { head: "팀장", className: "col-team", cell: leadText },
            { head: "사람", className: "col-role", cell: (t) => `${t.members}명` },
            {
              head: "팀장 · 사람",
              className: "col-sub",
              cell: (t) => `팀장 ${leadText(t)} · ${t.members}명`,
            },
          ]}
        />
      }
      detail={records.detail((item, key) => (
        <TeamForm
          key={key}
          screen={screen}
          team={item}
          onSaved={records.onSaved}
          onDeleted={records.onDeleted}
          onStale={records.onStale}
          onClose={selection.close}
        />
      ))}
    />
  );
}
