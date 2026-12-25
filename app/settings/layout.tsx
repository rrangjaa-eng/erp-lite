import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { settingsMenu } from "../../src/flow/admin-action";
import { SettingsNav } from "./nav";
import "./settings.css";

// 로그인한 사람마다 다르다. 빌드 때 미리 그리지 않는다.
export const dynamic = "force-dynamic";

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const menu = await settingsMenu();
  if (!menu.ok || !Object.values(menu.data).some(Boolean)) notFound();
  return (
    <>
      <header className="top">
        <strong className="top-name">설정</strong>
        <SettingsNav show={menu.data} />
      </header>
      <main className="page">{children}</main>
    </>
  );
}
