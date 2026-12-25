"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { visibleMenus } from "./menu";

export function TopBar({ menus, me }: { menus: ReturnType<typeof visibleMenus>; me: string }) {
  const path = usePathname();
  return (
    <header className="top">
      {/* 이름을 누르면 열 수 있는 첫 메뉴로 돌아간다. */}
      <Link className="brand" href={menus[0]?.href ?? "/"}>
        erp-lite
      </Link>
      <nav className="top-menu" aria-label="주 메뉴">
        {menus.map(({ key, label, href }) => (
          <Link
            key={key}
            href={href}
            className="menu-item"
            aria-current={path.startsWith(href) ? "page" : undefined}
          >
            {label}
          </Link>
        ))}
      </nav>
      <span className="me">{me}</span>
    </header>
  );
}
