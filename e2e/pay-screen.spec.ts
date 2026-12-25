/** 「지급」. 지급하는 시험은 파일 끝에 둔다(시험끼리 같은 DB). */
import { expect, test, type Page } from "@playwright/test";
import { atWidth, expectClean, openScreen, WIDTHS } from "./measure";

/** 데모 경리(db/seed.ts): 지급 단계 담당. 직원 「서민재」는 지급 권한이 없다. */
const CLERK = 5;
const STAFF = 9;

const queue = (page: Page) => page.locator(".screen-scroll > .list tbody tr:not(.group)");
const paid = (page: Page) => page.locator(".paid tbody tr");
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
/** 개발 서버의 표시도 role=status 라서 알림 영역을 가리킨다. */
const toast = (page: Page) => page.locator(".toast-area");
const PAY = /건 지급 처리/;
const CONFIRM = /건 지급 확정/;

async function open(page: Page, baseURL: string, width: number) {
  await atWidth(page, width);
  await openScreen(page, baseURL, "/pay", "지급", CLERK);
}

/** 확인 칸이 열릴 때까지. 화면이 살아나기 전의 누름은 버려진다. */
async function check(page: Page) {
  await expect(async () => {
    await button(page, PAY).click({ timeout: 2000 });
    await expect(button(page, CONFIRM)).toBeVisible({ timeout: 2000 });
  }).toPass();
}

async function openRow(page: Page, row: ReturnType<typeof queue>) {
  await expect(async () => {
    await row.locator(".row-name").click({ timeout: 2000 });
    await expect(page.locator(".row-detail.open")).toBeVisible({ timeout: 2000 });
  }).toPass();
}

/** 공백만 있는 사유는 거절한다. */
async function blankRejected(page: Page, name: "돌려보내기" | "지급 취소") {
  await button(page, name).click();
  for (const blank of ["", "   ", "\n\u3000\u00a0"]) {
    await page.getByLabel(`${name} 사유`).fill(blank);
    await button(page, `${name} 확정`).click();
    await expect(page.locator(".decide .error")).toHaveText("사유를 적어 주세요.");
  }
}

for (const width of WIDTHS) {
  test(`지급 ${width}px`, async ({ page, baseURL }) => {
    await open(page, baseURL!, width);
    await expect(queue(page)).toHaveCount(3);
    await expectClean(page);

    // 고르기를 빼면 버튼의 건수가 따라간다.
    await expect(async () => {
      await queue(page).first().getByRole("checkbox").uncheck({ timeout: 2000 });
      await expect(button(page, PAY)).toHaveText(/^2건/, { timeout: 2000 });
    }).toPass();
    await expectClean(page);

    // 금액을 누르면 저장한 계산식이 보인다.
    await queue(page).first().locator("button.amount").click();
    await expect(queue(page).first().locator(".formula")).toContainText("계산:");
    await page.mouse.move(0, 0);
    await expectClean(page);

    await check(page);
    await expect(page.locator(".tally .expected li")).toHaveCount(2);
    await page.mouse.move(0, 0);
    await expectClean(page);
    await page.locator(".tally").getByRole("button", { name: "그만두기" }).click();

    await openRow(page, queue(page).first());
    await expectClean(page);
    await blankRejected(page, "돌려보내기");
    await page.mouse.move(0, 0);
    await expectClean(page);
    await expect(queue(page)).toHaveCount(3);
  });
}

test("지급 권한이 없으면 메뉴도 화면도 없다", async ({ page, baseURL }) => {
  await page.context().addCookies([{ name: "dev_user_id", value: String(STAFF), url: baseURL! }]);
  const response = await page.goto("/pay");
  expect(response!.status()).toBe(404);
  await expect(page.getByRole("link", { name: "지급", exact: true })).toHaveCount(0);
});

test("한 건 지급 → 지급 취소(폰)", async ({ page, baseURL }) => {
  await open(page, baseURL!, 375);
  await expect(queue(page)).toHaveCount(3);
  const before = await paid(page).count();
  await openRow(page, queue(page).first());
  await button(page, "이 건만 지급").click();
  await button(page, /^1건 지급 확정/).click();
  await expect(toast(page)).toContainText("1건 지급 처리했어요");
  await expect(queue(page)).toHaveCount(2);
  await expect(paid(page)).toHaveCount(before + 1);

  await openRow(page, paid(page).first());
  await blankRejected(page, "지급 취소");
  await page.getByLabel("지급 취소 사유").fill("계좌가 달라요");
  await button(page, "지급 취소 확정").click();
  await expect(toast(page)).toContainText("지급을 취소했어요");
  await expect(queue(page)).toHaveCount(3);
  await expect(paid(page)).toHaveCount(before);
});

test("여러 건 지급", async ({ page, baseURL }) => {
  await open(page, baseURL!, 1280);
  const before = await paid(page).count();
  await check(page);
  await button(page, /^3건 지급 확정/).click();
  await expect(toast(page)).toContainText("3건 지급 처리했어요");
  await expect(queue(page)).toHaveCount(0);
  await expect(paid(page)).toHaveCount(before + 3);
});
