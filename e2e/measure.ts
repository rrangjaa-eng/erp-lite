import { expect, type Page } from "@playwright/test";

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

    // 표의 줄은 상자가 아니다. 줄에 overflow 가 걸렸으면 다른 화면의 클래스 모양이 새어 든 것이고,
    // 글꼴 그리기에 따라 1px 넘친다.
    const boxedRows = all
      .filter((el) => el.tagName === "TR" && getComputedStyle(el).overflowX !== "visible")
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
    const buttons = [...document.querySelectorAll("button, a.btn")].filter((el) => shown(el) && hit(el));

    // 버튼 모양 링크에 브라우저의 링크 밑줄·파랑이 남지 않는다.
    const linkLook = [...document.querySelectorAll("a.btn")]
      .filter(shown)
      .filter((el) => {
        const style = getComputedStyle(el);
        return style.textDecorationLine !== "none" || style.color === "rgb(0, 0, 238)";
      })
      .map(name);

    return {
      overflow,
      clipped,
      boxedRows,
      covered,
      linkLook,
      primary: buttons.filter((el) => el.classList.contains("btn-primary")).map(name),
      yellow: buttons.filter((el) => getComputedStyle(el).backgroundColor === yellow).map(name),
    };
  });
}

/** 넘침·잘림·가림이 없고 주 버튼은 하나. 노랑 버튼은 주 버튼뿐이다. */
export async function expectClean(page: Page) {
  const found = await measure(page);
  expect(found).toMatchObject({ overflow: [], clipped: [], boxedRows: [], covered: [], linkLook: [] });
  expect(found.primary).toHaveLength(1);
  expect(found.yellow.filter((button) => !found.primary.includes(button))).toEqual([]);
  return found;
}

/** 시드의 그 사람(기본은 관리자)으로 들어가 화면을 열고 글꼴까지 기다린다. */
export async function openScreen(
  page: Page,
  baseURL: string,
  path: string,
  heading: string,
  userId = 1,
) {
  await page.context().addCookies([{ name: "dev_user_id", value: String(userId), url: baseURL }]);
  await page.goto(path, { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(() =>
      [...document.fonts].some((f) => f.family.includes("Pretendard") && f.status === "loaded"),
    ),
  ).toBe(true);
}

/** 화면이 살아나기 전의 누름은 버려지므로 열릴 때까지 다시 누른다. */
export async function clickUntil(page: Page, button: string | RegExp, heading: string | RegExp) {
  await expect(async () => {
    await page.getByRole("button", { name: button }).first().click({ timeout: 2000 });
    await expect(page.getByRole("heading", { name: heading })).toBeVisible({ timeout: 2000 });
  }).toPass();
}

export const WIDTHS = [375, 768, 1280];

export const atWidth = (page: Page, width: number) =>
  page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
