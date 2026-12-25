import { expect, test, type Page } from "@playwright/test";

/** 지금 화면을 잰다. 폰에서 시트가 열려 있으면 누를 것은 시트 안의 것만 본다. */
function measure(page: Page) {
  return page.evaluate(() => {
    const name = (el: Element) =>
      `${el.tagName.toLowerCase()}.${el.getAttribute("class")}:${el.textContent?.trim().slice(0, 14)}`;
    const shown = (el: Element) =>
      el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
    const hit = (el: Element) => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !!top && (el.contains(top) || !!el.closest("label")?.contains(top));
    };
    // 개발 서버가 얹는 표시는 우리 화면이 아니다.
    document.querySelector("nextjs-portal")?.remove();
    const all = [...document.querySelectorAll("body *")].filter(shown);

    const overflow = [document.documentElement, document.body, ...all]
      .filter((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth)
      .map((el) => `${name(el)} ${el.scrollWidth}>${el.clientWidth}`);
    const clipped = all
      .filter((el) => el.textContent?.trim() && getComputedStyle(el).overflowX !== "visible")
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map(name);

    const sheet = document.querySelector(".detail.open");
    const inSheet = sheet && getComputedStyle(sheet).position === "fixed";
    const controls = [...(inSheet ? sheet : document).querySelectorAll("input,select,button,a")];
    const covered = controls
      .filter(shown)
      .filter((el) => {
        el.scrollIntoView({ block: "nearest" });
        return !hit(el);
      })
      .map(name);
    for (const el of document.querySelectorAll("*")) el.scrollTop = 0;

    // 노랑은 tokens.css --point 를 그대로 읽는다.
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.background = "var(--point)";
    const yellow = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const buttons = [...document.querySelectorAll("button")].filter((el) => shown(el) && hit(el));

    return {
      overflow,
      clipped,
      covered,
      primary: buttons.filter((el) => el.classList.contains("btn-primary")).map(name),
      yellow: buttons.filter((el) => getComputedStyle(el).backgroundColor === yellow).map(name),
    };
  });
}

/** 넘침·잘림·가림이 없고 주 버튼은 하나. 노랑 버튼은 주 버튼뿐이다. */
async function expectClean(page: Page) {
  const found = await measure(page);
  expect(found).toMatchObject({ overflow: [], clipped: [], covered: [] });
  expect(found.primary).toHaveLength(1);
  expect(found.yellow.filter((button) => !found.primary.includes(button))).toEqual([]);
  return found;
}

for (const width of [375, 768, 1280]) {
  test(`사람 화면 ${width}px`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    // 시드의 첫 사람(관리자)으로 들어간다.
    await context.addCookies([{ name: "dev_user_id", value: "1", url: baseURL! }]);
    await page.goto("/settings/people", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { name: "사람" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(
      await page.evaluate(() =>
        [...document.fonts].some((f) => f.family.includes("Pretendard") && f.status === "loaded"),
      ),
    ).toBe(true);
    await expectClean(page);

    // 화면이 살아나기 전의 누름은 버려지므로 열릴 때까지 다시 누른다.
    await expect(async () => {
      await page.getByRole("button", { name: "디자이너2" }).click({ timeout: 2000 });
      await expect(page.getByRole("heading", { name: "디자이너2님" })).toBeVisible({
        timeout: 2000,
      });
    }).toPass();
    await page.getByRole("checkbox", { name: "경영관리" }).check();
    await expect(page.getByText("얻어요")).toBeVisible();
    await page.mouse.move(0, 0);
    // 바꾼 것이 있으면 주 버튼이 노랑으로 켜진다.
    await expect(page.getByRole("button", { name: /^(저장|승인 요청)$/ })).toBeEnabled();
    expect((await expectClean(page)).yellow).toHaveLength(1);
  });
}
