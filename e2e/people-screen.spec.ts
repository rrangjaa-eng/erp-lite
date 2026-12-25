import { expect, test } from "@playwright/test";
import { atWidth, clickUntil, expectClean, openSettings, WIDTHS } from "./measure";

for (const width of WIDTHS) {
  test(`사람 화면 ${width}px`, async ({ page, baseURL }) => {
    await atWidth(page, width);
    await openSettings(page, baseURL!, "/settings/people", "사람");
    await expectClean(page);

    await clickUntil(page, "디자이너2", "디자이너2님");
    await page.getByRole("checkbox", { name: "경영관리" }).check();
    await expect(page.getByText("얻어요")).toBeVisible();
    await page.mouse.move(0, 0);
    // 바꾼 것이 있으면 주 버튼이 노랑으로 켜진다.
    await expect(page.getByRole("button", { name: /^(저장|승인 요청)$/ })).toBeEnabled();
    expect((await expectClean(page)).yellow).toHaveLength(1);
  });
}
