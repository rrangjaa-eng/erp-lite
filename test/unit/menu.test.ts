import { expect, it } from "vitest";
import { MENUS, visibleMenus } from "../../app/menu";

it("열 수 있는 메뉴만 내놓는다", () => {
  expect(visibleMenus({ settings: true })).toEqual([
    { key: "settings", label: "설정", href: "/settings" },
  ]);
  expect(visibleMenus({ settings: false })).toEqual([]);
});

it("아직 없는 화면은 목록에 없다", () => {
  expect(MENUS.map((m) => m.key)).toEqual(["settings"]);
});
