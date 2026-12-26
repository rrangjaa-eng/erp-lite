import type { ReactNode } from "react";
// 목록·시트·알림은 설정 화면의 것, 도장·금액은 지출 화면의 것을 그대로 쓴다.
import "../settings/settings.css";
import "../expenses/expenses.css";
import "./inbox.css";

export default function InboxLayout({ children }: { children: ReactNode }) {
  return children;
}
