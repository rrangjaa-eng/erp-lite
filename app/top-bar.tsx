"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { visibleMenus } from "./menu";

type Menus = ReturnType<typeof visibleMenus>;

/** 최상위 메뉴 한 벌. PC 는 맨 위 줄, 폰은 아래 탭에 놓는다. */
function MenuNav({ menus, className }: { menus: Menus; className: string }) {
  const path = usePathname();
  return (
    <nav className={className} aria-label="주 메뉴">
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
  );
}

export function TopBar({ menus, me }: { menus: Menus; me: string }) {
  return (
    <header className="top">
      {/* 이름을 누르면 열 수 있는 첫 메뉴로 돌아간다. */}
      <Link className="brand" href={menus[0]?.href ?? "/"}>
        erp-lite
      </Link>
      <MenuNav menus={menus} className="top-menu" />
      <span className="me">{me}</span>
    </header>
  );
}

export function TabBar({ menus }: { menus: Menus }) {
  return <MenuNav menus={menus} className="tab-bar" />;
}
