"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** href 가 없는 메뉴는 아직 만들지 않은 화면이라 누를 수 없다. */
const MENU = [
  { key: "people", label: "사람", href: "/settings/people" },
  { key: "teams", label: "팀·팀장", href: null },
  { key: "blocked", label: "막힌 곳", href: null },
] as const;

export function SettingsNav({ show }: { show: Record<(typeof MENU)[number]["key"], boolean> }) {
  const path = usePathname();
  return (
    <nav className="side-menu" aria-label="설정 메뉴">
      {MENU.filter((item) => show[item.key]).map(({ key, label, href }) =>
        href === null ? (
          <span key={key} className="side-item" aria-disabled="true" title="준비 중이에요">
            {label}
          </span>
        ) : (
          <Link
            key={key}
            href={href}
            className="side-item"
            aria-current={path === href ? "page" : undefined}
          >
            {label}
          </Link>
        ),
      )}
    </nav>
  );
}
