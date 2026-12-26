/** 실제 로그인. 비밀번호는 관리자가 사람 칸에서 정한 것으로 들어간다(시험끼리 같은 DB). */
import { expect, test, type Page } from "@playwright/test";
import { atWidth, clickUntil, expectClean, openScreen, WIDTHS } from "./measure";

const PASSWORD = "시험용 비밀번호 1";
const WRONG = "아이디나 비밀번호가 맞지 않아요";

const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });
const idBox = (page: Page) => page.getByLabel("아이디");
const passwordBox = (page: Page) => page.getByLabel("비밀번호", { exact: true });
const enter = (page: Page) => page.getByRole("button", { name: "들어가기" });
const onLogin = async (page: Page) => {
  await expect(page).toHaveURL(/\/login$/);
  await expect(enter(page)).toBeVisible();
};

for (const width of WIDTHS) {
  test(`로그인 화면 ${width}px`, async ({ page }) => {
    await atWidth(page, width);
    await page.goto("/login", { waitUntil: "networkidle" });
    await page.evaluate(() => document.fonts.ready);
    await expectClean(page);
    // SCREENS_DIR 를 주면 화면을 남긴다.
    const dir = process.env.SCREENS_DIR;
    if (dir) await page.screenshot({ path: `${dir}/login-${width}.png`, fullPage: true });
  });
}

test("로그인하지 않으면 어느 화면이든 /login, 증빙 내용은 안 나온다", async ({
  page,
  baseURL,
  request,
}) => {
  for (const path of ["/", "/expenses", "/expenses/new", "/inbox", "/pay", "/settings/people"]) {
    await page.goto(path);
    await onLogin(page);
  }
  // 엉터리·아주 긴 세션 쿠키도 오류 화면이 아니라 로그인 화면이다.
  for (const value of ["junk", "a".repeat(43), "a".repeat(3000)]) {
    await page.context().addCookies([{ name: "session", value, url: baseURL! }]);
    await page.goto("/expenses");
    await onLogin(page);
  }
  const evidence = await request.get("/api/evidence/1");
  expect(evidence.status()).toBe(401);
  expect(await evidence.json()).toEqual({ code: "UNAUTHENTICATED" });
});

test("관리자가 정한 아이디·비밀번호로 들어가고 나간다", async ({ page, baseURL }) => {
  await atWidth(page, 375);
  await openScreen(page, baseURL!, "/settings/people", "사람");
  await clickUntil(page, "디자이너1", "디자이너1님");
  await idBox(page).fill("Designer.One");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page.locator(".toast-area")).toContainText("저장했어요");

  await clickUntil(page, "디자이너1", "디자이너1님");
  await expect(idBox(page)).toHaveValue("designer.one");
  await page.getByLabel("새 비밀번호").fill("짧아요");
  await page.getByRole("button", { name: "비밀번호 정하기" }).click();
  await expect(page.getByText("비밀번호는 8자부터예요.")).toBeVisible();
  await page.getByLabel("새 비밀번호").fill(PASSWORD);
  await page.getByLabel("새 비밀번호").press("Enter");
  await expect(page.getByText("비밀번호를 정했어요")).toBeVisible();
  await expect(page.getByLabel("새 비밀번호")).toHaveValue("");
  await page.mouse.move(0, 0);
  await expectClean(page);

  await page.context().clearCookies();
  await page.goto("/login", { waitUntil: "networkidle" });
  await idBox(page).fill("DESIGNER.ONE");
  await passwordBox(page).fill("틀린 비밀번호 1");
  await enter(page).click();
  await expect(page.locator(".login .error")).toHaveText(WRONG);
  await expect(idBox(page)).toHaveValue("DESIGNER.ONE");
  await expect(passwordBox(page)).toHaveValue("틀린 비밀번호 1");
  await expectClean(page);

  await passwordBox(page).fill(PASSWORD);
  await passwordBox(page).press("Enter");
  await expect(heading(page, "내 지출결의")).toBeVisible();
  await expectClean(page);
  const [cookie] = await page.context().cookies();
  expect(cookie).toMatchObject({ name: "session", httpOnly: true, sameSite: "Lax" });

  await page.getByRole("button", { name: "로그아웃" }).click();
  await onLogin(page);
  expect(await page.context().cookies()).toEqual([]);
  await page.goBack();
  await onLogin(page);
  await expect(heading(page, "내 지출결의")).toBeHidden();
});
