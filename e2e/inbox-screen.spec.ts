/** 「결재함」. 승인·반려하는 시험은 파일 끝에 둔다(시험끼리 같은 DB). */
import { expect, test, type Page } from "@playwright/test";
import { atWidth, expectClean, openScreen, WIDTHS } from "./measure";

/** 데모 팀장 「최민아」와 직원 「서민재」(db/seed.ts demo). */
const LEAD = 8;
const STAFF = 9;

const rows = (page: Page) => page.locator(".list tbody tr");
const approve = (page: Page) => page.getByRole("button", { name: "승인", exact: true });

/** 결재함을 열고 첫 건의 상세가 읽힐 때까지. 폰은 시트를 연다. */
async function open(page: Page, baseURL: string, width: number) {
  await atWidth(page, width);
  await openScreen(page, baseURL, "/inbox", "결재함", LEAD);
}

async function showDetail(page: Page, width: number) {
  if (width <= 640) {
    await expect(async () => {
      await page.getByRole("button", { name: "첫 건부터 보기" }).click({ timeout: 2000 });
      await expect(page.locator(".detail.open")).toBeVisible({ timeout: 2000 });
    }).toPass();
  }
  await expect(approve(page)).toBeVisible();
}

for (const width of WIDTHS) {
  test(`결재함 ${width}px`, async ({ page, baseURL }) => {
    await open(page, baseURL!, width);
    await expect(rows(page).first()).toBeVisible();
    await expectClean(page);
    await expect(page.locator(width <= 640 ? ".tab-bar" : ".top-menu").getByRole("link")).toHaveText(
      ["지출결의", "결재함"],
    );

    await showDetail(page, width);
    // 금액을 누르면 저장한 계산식이 보인다.
    await page.locator(".facts button.amount").click();
    await expect(page.locator(".facts .formula")).toContainText("계산:");
    await page.mouse.move(0, 0);
    await expectClean(page);

    // 공백만 있는 사유로는 반려되지 않는다.
    const before = await rows(page).count();
    await page.getByRole("button", { name: "반려", exact: true }).click();
    for (const blank of ["", "   ", "\n\u3000\u00a0"]) {
      await page.getByLabel("반려 사유").fill(blank);
      await page.getByRole("button", { name: "반려 보내기" }).click();
      await expect(page.locator(".decide .error")).toHaveText("사유를 적어 주세요.");
    }
    await page.mouse.move(0, 0);
    await expectClean(page);
    await expect(rows(page)).toHaveCount(before);
  });
}

test("결재할 일이 없는 사람은 메뉴가 없고, 주소로 열어도 비어 있다", async ({ page, baseURL }) => {
  await atWidth(page, 1280);
  await openScreen(page, baseURL!, "/inbox", "결재함", STAFF);
  await expect(page.getByRole("link", { name: "결재함" })).toHaveCount(0);
  await expect(page.getByText("결재할 것이 없어요.")).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
});

test("승인 → 되돌리기 → 다시 승인", async ({ page, baseURL }) => {
  await open(page, baseURL!, 1280);
  await showDetail(page, 1280);
  const before = await rows(page).count();
  const title = await rows(page).first().locator(".col-name").innerText();

  // 키보드로: 목록에서 Enter 를 누르면 승인 버튼으로 간다.
  await rows(page).first().getByRole("button").press("Enter");
  await expect(approve(page)).toBeFocused();
  await approve(page).press("Enter");
  await expect(page.getByRole("status")).toContainText("승인했어요");
  await expect(rows(page)).toHaveCount(before - 1);

  await page.getByRole("button", { name: "되돌리기" }).click();
  await expect(rows(page)).toHaveCount(before);
  await expect(rows(page).first().locator(".col-name")).toHaveText(title);

  await approve(page).click();
  await expect(rows(page)).toHaveCount(before - 1);
});

test("사유를 적어 반려(폰)", async ({ page, baseURL }) => {
  await open(page, baseURL!, 375);
  await showDetail(page, 375);
  const before = await rows(page).count();
  await page.getByRole("button", { name: "반려", exact: true }).click();
  await page.getByLabel("반려 사유").fill("영수증을 다시 올려 주세요");
  await page.getByRole("button", { name: "반려 보내기" }).click();
  await expect(page.getByRole("status")).toContainText("반려했어요");
  await expect(rows(page)).toHaveCount(before - 1);
  await expect(page.locator(".detail.open")).toHaveCount(0);
});
