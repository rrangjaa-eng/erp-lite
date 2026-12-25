import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { currentFrame } from "../src/flow/frame";
import { visibleMenus } from "./menu";
import { TabBar, TopBar } from "./top-bar";
import "./globals.css";
import "./frame.css";

export const metadata: Metadata = { title: "지출결의" };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// 로그인한 사람마다 다르다. 빌드 때 미리 그리지 않는다.
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: ReactNode }) {
  const frame = await currentFrame();
  const menus = frame.ok ? visibleMenus(frame.data.menus) : [];
  return (
    <html lang="ko">
      <body>
        <div className="frame">
          {frame.ok && (
            <TopBar
              menus={menus}
              me={`${frame.data.userName} · ${frame.data.teamName}`}
            />
          )}
          <main className="frame-main">{children}</main>
          <TabBar menus={menus} />
        </div>
      </body>
    </html>
  );
}
