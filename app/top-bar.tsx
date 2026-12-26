"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { logout } from "./actions";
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

/** 화면을 통째로 다시 열어, 뒤로 가기에도 보던 화면이 남지 않게 한다. */
async function signOut() {
  await logout();
  window.location.replace("/login");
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
      <button type="button" className="btn" onClick={signOut}>
        로그아웃
      </button>
    </header>
  );
}

export function TabBar({ menus }: { menus: Menus }) {
  return <MenuNav menus={menus} className="tab-bar" />;
}
