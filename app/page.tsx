import { redirect } from "next/navigation";
import { currentFrame } from "../src/flow/frame";
import { visibleMenus } from "./menu";

/** 첫 화면은 열 수 있는 첫 메뉴다(맨 위 줄의 이름을 눌렀을 때와 같다). */
export default async function Page() {
  const frame = await currentFrame();
  const first = frame.ok ? visibleMenus(frame.data.menus)[0] : undefined;
  if (first) redirect(first.href);
  return <p>erp-lite</p>;
}
