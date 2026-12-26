import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { settingsMenu } from "../../src/flow/admin-action";
import { SettingsNav } from "./nav";
import "./settings.css";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const menu = await settingsMenu();
  if (!menu.ok || !Object.values(menu.data).some(Boolean)) notFound();
  return (
    <div className="area">
      <aside className="side">
        <p className="side-title">설정</p>
        <SettingsNav show={menu.data} />
      </aside>
      <div className="area-body">{children}</div>
    </div>
  );
}
