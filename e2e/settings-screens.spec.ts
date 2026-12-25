/** 「팀·팀장」과 「결재가 막힌 곳」. 저장하지 않고 적은 상태까지만 본다(시험끼리 같은 DB). */
import { expect, test } from "@playwright/test";
import { atWidth, clickUntil, expectClean, openSettings, WIDTHS } from "./measure";

for (const width of WIDTHS) {
  test(`팀·팀장 화면 ${width}px`, async ({ page, baseURL }) => {
    await atWidth(page, width);
    await openSettings(page, baseURL!, "/settings/teams", "팀·팀장");
    await expectClean(page);

    await clickUntil(page, "디자인", "디자인");
    await page.getByLabel("팀장").selectOption({ label: "없음" });
    await expect(page.getByText("팀장이 비게 돼요")).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page.getByRole("button", { name: /^(저장|승인 요청)$/ })).toBeEnabled();
    expect((await expectClean(page)).yellow).toHaveLength(1);
  });

  test(`결재가 막힌 곳 ${width}px`, async ({ page, baseURL }) => {
    await atWidth(page, width);
    await openSettings(page, baseURL!, "/settings/blocked", "결재가 막힌 곳");
    await expect(page.getByText(/님이 \d+월 \d+일에 켰어요/)).toBeVisible();
    for (const tag of ["낼 수 없음", "넘겨야 함", "승인 요청"]) {
      await expect(page.locator(".list").getByText(tag, { exact: true })).toBeVisible();
    }
    await expectClean(page);

    // 넘겨야 하는 줄: 받을 사람과 「넘기기」.
    await clickUntil(page, "대표님", "대표님");
    await expect(page.getByRole("button", { name: "넘기기" })).toBeVisible();
    expect((await expectClean(page)).yellow).toHaveLength(1);
    if (width === 375) await page.getByRole("button", { name: "닫기" }).click();

    // 승인 요청 줄.
    await clickUntil(page, "부대표님", "부대표님의 요청");
    await expect(page.getByRole("button", { name: "승인", exact: true })).toBeEnabled();
    expect((await expectClean(page)).yellow).toHaveLength(1);
    if (width === 375) await page.getByRole("button", { name: "닫기" }).click();

    // 스위치를 바꾸면 그 저장이 하나뿐인 주 버튼이다.
    await page.getByRole("checkbox", { name: "맡을 사람이 없으면 본인이 처리" }).uncheck();
    await expect(page.getByRole("button", { name: /^(저장|승인 요청)$/ })).toBeEnabled();
    await page.mouse.move(0, 0);
    expect((await expectClean(page)).primary).toEqual([expect.stringMatching(/저장|승인 요청/)]);
  });
}

// 요청이 DB 에 남으므로 이 파일의 마지막에 둔다.
test("승인 요청을 보낸 칸은 저장돼 있는 값으로 돌아온다", async ({ page, baseURL }) => {
  await atWidth(page, 1280);
  await openSettings(page, baseURL!, "/settings/people", "사람");
  await clickUntil(page, "대표", "대표님");
  // 자기 권한이 늘어나면 다른 관리자의 승인이 있어야 한다.
  const role = page.getByRole("checkbox", { name: "경영관리" });
  await role.check();
  await page.getByRole("button", { name: "승인 요청" }).click();
  await expect(page.getByText("승인 요청을 보냈어요")).toBeVisible();
  await expect(role).not.toBeChecked();
});
