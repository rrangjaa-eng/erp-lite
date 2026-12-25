"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { BlockedScreen } from "../../../src/flow/blocked-screen";
import { ListScreen, RowList, useSelection, useToast } from "../list-screen";
import { RowPanel } from "./row-panel";
import { RuleSwitch } from "./switch";
import { blockedRows } from "./view";

export function BlockedScreenView(screen: BlockedScreen) {
  const router = useRouter();
  const rows = blockedRows(screen);
  const selection = useSelection<string>(rows[0]?.key ?? "");
  const toast = useToast();
  const { switch: rule } = screen.f;
  // 만지던 값은 그 version 에서만. 저장되거나 남이 바꾸면 저장돼 있는 값을 보인다.
  const [draft, setDraft] = useState<{ enabled: boolean; version: number } | null>(null);
  const enabled = draft?.version === rule.version ? draft.enabled : rule.enabled;
  // 고친 줄은 사라지므로 첫 줄로 돌아간다.
  const row = rows.find((r) => r.key === selection.selected) ?? rows[0];
  const blocking = rows.filter((r) => r.blocking);
  // 스위치를 바꾸는 동안은 그 저장이 주 버튼이다.
  const quiet = enabled !== rule.enabled;

  const onStale = () => router.refresh();
  const first = blocking[0];

  return (
    <ListScreen
      title="결재가 막힌 곳"
      count={blocking.length > 0 ? `${blocking.length}곳` : "막힌 곳이 없어요"}
      bar={
        first && !quiet
          ? {
              label: "막힌 곳 고치기",
              onPress: () => {
                selection.choose(first.key);
                selection.focusInPanel(".close");
              },
            }
          : null
      }
      selection={selection}
      toast={toast.node}
      top={
        <RuleSwitch
          key={rule.version}
          screen={screen}
          enabled={enabled}
          onChange={(next) => setDraft({ enabled: next, version: rule.version })}
          onSaved={(saved) => {
            // 승인 요청은 아직 바뀐 것이 아니다.
            if (saved.status === "requested") setDraft(null);
            toast.saved(saved);
          }}
          onStale={onStale}
        />
      }
      list={
        rows.length > 0 && (
          <RowList
            rows={rows}
            rowKey={(r) => r.key}
            current={row?.key ?? null}
            selection={selection}
            columns={[
              { head: "누구", className: "col-name", cell: (r) => r.who },
              { head: "내용", className: "col-text", cell: (r) => r.text },
              {
                head: "구분",
                className: "col-state",
                cell: (r) => <span className={r.blocking ? "state stop" : "state"}>{r.tag}</span>,
              },
            ]}
          />
        )
      }
      detail={
        row && (
          <RowPanel
            key={row.key}
            screen={screen}
            row={row}
            quiet={quiet}
            onDone={(text) => {
              selection.setOpen(false);
              toast.say(text);
              router.refresh();
            }}
            onStale={onStale}
            onClose={selection.close}
          />
        )
      }
    />
  );
}
