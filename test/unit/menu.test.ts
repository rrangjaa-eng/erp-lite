import { expect, it } from "vitest";
import { MENUS, visibleMenus } from "../../app/menu";

it("열 수 있는 메뉴만 내놓는다", () => {
  expect(visibleMenus({ expenses: true, inbox: true, settings: true })).toEqual([
    { key: "expenses", label: "지출결의", href: "/expenses" },
    { key: "inbox", label: "결재함", href: "/inbox" },
    { key: "settings", label: "설정", href: "/settings" },
  ]);
  expect(visibleMenus({ expenses: true, inbox: false, settings: false }).map((m) => m.key)).toEqual(["expenses"]);
  expect(visibleMenus({ expenses: false, inbox: false, settings: false })).toEqual([]);
});

it("아직 없는 화면은 목록에 없다", () => {
  expect(MENUS.map((m) => m.key)).toEqual(["expenses", "inbox", "settings"]);
});
