/** 최상위 메뉴는 이 목록 하나다. 새 메뉴는 여기 한 줄과 src/flow/frame.ts 의 menus 한 칸. */
export const MENUS = [
  { key: "expenses", label: "지출결의", href: "/expenses" },
  { key: "inbox", label: "결재함", href: "/inbox" },
  { key: "pay", label: "지급", href: "/pay" },
  { key: "settings", label: "설정", href: "/settings" },
] as const;

export type MenuKey = (typeof MENUS)[number]["key"];

export function visibleMenus(open: Record<MenuKey, boolean>) {
  return MENUS.filter((menu) => open[menu.key]);
}
