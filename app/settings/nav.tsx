"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const MENU = [
  { key: "people", label: "사람", href: "/settings/people" },
  { key: "teams", label: "팀·팀장", href: "/settings/teams" },
  { key: "blocked", label: "막힌 곳", href: "/settings/blocked" },
] as const;

export function SettingsNav({ show }: { show: Record<(typeof MENU)[number]["key"], boolean> }) {
  const path = usePathname();
  return (
    <nav className="side-menu" aria-label="설정 메뉴">
      {MENU.filter((item) => show[item.key]).map(({ key, label, href }) => (
        <Link
          key={key}
          href={href}
          className="side-item"
          aria-current={path === href ? "page" : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
