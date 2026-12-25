import type { ReactNode } from "react";
// 목록·시트·알림은 설정 화면의 것, 금액은 지출 화면의 것, 상세·결정 줄은 결재함의 것.
import "../settings/settings.css";
import "../expenses/expenses.css";
import "../inbox/inbox.css";
import "./pay.css";

export default function PayLayout({ children }: { children: ReactNode }) {
  return children;
}
