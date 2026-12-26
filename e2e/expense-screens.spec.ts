/** 「내 지출결의」와 「새로 쓰기」. 저장하는 시험은 파일 끝에 둔다(시험끼리 같은 DB). */
import { expect, test, type Page } from "@playwright/test";
import { EVIDENCE_MAX_BYTES } from "../src/limits";
import { atWidth, expectClean, openScreen, WIDTHS } from "./measure";

/** 데모 직원 「서민재」(db/seed.ts demo). 메뉴는 지출결의 하나. */
const STAFF = 9;

const amount = (page: Page) => page.getByRole("textbox", { name: /얼마인가요/ });

/** 화면이 살아난 뒤에야 고른 것과 적은 것이 남는다. */
async function choose(page: Page, choice: RegExp) {
  await expect(async () => {
    await page.getByRole("radio", { name: choice }).check({ timeout: 2000 });
    await expect(amount(page)).toHaveAccessibleName(/약속한 금액/, { timeout: 1000 });
  }).toPass();
}

async function fill(page: Page) {
  await choose(page, /개인이 한 일의 대가/);
  await page.getByLabel("1. 무엇에 썼나요?").fill("고객사 시연 강사료");
  await page.getByLabel("받는 분", { exact: true }).fill("박서준");
  await page.getByLabel("은행").fill("신한");
  await page.getByLabel("계좌 번호").fill("110-123-4821");
  await amount(page).fill("500000");
  await expect(amount(page)).toHaveValue("500,000");
  await expect(page.locator(".explain")).toContainText("483,500원");
  await expect(page.locator(".route")).toContainText("팀장 최민아 → 경영관리 경리 → 입금");
}

for (const width of WIDTHS) {
  test(`내 지출결의 ${width}px`, async ({ page, baseURL }) => {
    await atWidth(page, width);
    await openScreen(page, baseURL!, "/expenses", "내 지출결의", STAFF);
    await expect(page.locator(".returned")).toContainText("영수증 사진이 흐려");
    await expect(page.locator(".card-group .row")).toHaveCount(6);
    await expectClean(page);
    // 메뉴가 하나뿐인 사람은 폰에 아래 탭이 없다(D-031).
    await expect(page.locator(".tab-bar")).toBeHidden();

    // 금액을 누르면 저장한 계산식이 보인다.
    await expect(async () => {
      await page.getByRole("button", { name: "2,127,400원" }).click({ timeout: 2000 });
      await expect(page.getByText(/계산: 원천징수/)).toBeVisible({ timeout: 2000 });
    }).toPass();
    await page.mouse.move(0, 0);
    await expectClean(page);
  });

  test(`새로 쓰기 ${width}px`, async ({ page, baseURL }) => {
    await atWidth(page, width);
    await openScreen(page, baseURL!, "/expenses/new", "새 지출결의", STAFF);
    await expectClean(page);

    await fill(page);
    await expectClean(page);

    // 틀린 금액은 그대로 보이고, 낼 때 칸 아래에 이유가 나온다.
    await amount(page).fill("-1");
    await expect(amount(page)).toHaveValue("-1");
    await page.getByRole("button", { name: "제출하기" }).click();
    await expect(page.getByText("0원 이상의 숫자만 적어 주세요.")).toBeVisible();
    await amount(page).fill("1.5");
    await page.getByRole("button", { name: "제출하기" }).click();
    await expect(page.getByText("원 단위로만 적어 주세요.")).toBeVisible();
    await amount(page).fill("99999999999999999999");
    await page.getByRole("button", { name: "제출하기" }).click();
    await expect(page.getByText("금액이 너무 커요.")).toBeVisible();
    await page.mouse.move(0, 0);
    await expectClean(page);
  });

  test(`메뉴가 둘인 사람 ${width}px`, async ({ page, baseURL }) => {
    await atWidth(page, width);
    await openScreen(page, baseURL!, "/expenses", "내 지출결의");
    const tabs = page.locator(width <= 640 ? ".tab-bar" : ".top-menu");
    await expect(tabs.getByRole("link")).toHaveText(["지출결의", "결재함", "지급", "설정"]);
    await expect(page.locator(width <= 640 ? ".top-menu" : ".tab-bar")).toBeHidden();
    await expectClean(page);
  });
}

test("임시 저장 → 이어 쓰기 → 제출. 상한(10MB) 크기의 증빙도 올라간다", async ({ page, baseURL }) => {
  await atWidth(page, 1280);
  await openScreen(page, baseURL!, "/expenses/new", "새 지출결의", STAFF);
  await fill(page);
  const photo = Buffer.alloc(EVIDENCE_MAX_BYTES);
  photo.set([0xff, 0xd8, 0xff, 0xe0]);
  await page
    .getByLabel("증빙 올리기")
    .setInputFiles({ name: "영수증.jpg", mimeType: "image/jpeg", buffer: photo });
  await page.getByRole("button", { name: "임시 저장" }).click();
  await expect(page).toHaveURL(/\/expenses$/);

  await page.getByRole("link", { name: "이어 쓰기" }).click();
  await expect(page.getByRole("heading", { name: "지출결의 고치기" })).toBeVisible();
  await expect(page.getByText("영수증.jpg")).toBeVisible();
  await expect(amount(page)).toHaveValue("500,000");
  await expect(page.getByLabel("계좌 번호")).toHaveValue("1101234821");
  await expect(page.locator(".explain")).toContainText("483,500원");
  await expectClean(page);
  await page.getByRole("button", { name: "제출하기" }).click();
  await expect(page).toHaveURL(/\/expenses$/);
  await expect(page.locator(".card-group .row")).toHaveCount(7);
  await expect(page.locator(".card-group .row").first()).toContainText("팀장 최민아 확인 중");

  // 돌려받은 건은 적은 값이 채워진 채 열리고 다시 낼 수 있다.
  await page.getByRole("link", { name: "고쳐서 다시 내기" }).click();
  await expect(page.getByText("팀장 최민아: 영수증 사진이 흐려")).toBeVisible();
  await expect(amount(page)).toHaveValue("93,500");
  await expect(page.locator(".explain")).toContainText("102,850원");
  await page.getByRole("button", { name: "제출하기" }).click();
  await expect(page).toHaveURL(/\/expenses$/);
  await expect(page.locator(".returned")).toHaveCount(0);
});
