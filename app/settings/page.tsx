import { notFound, redirect } from "next/navigation";
import { settingsMenu } from "../../src/flow/admin-action";

/** 열 수 있는 첫 화면으로. */
export default async function SettingsPage() {
  const menu = await settingsMenu();
  const first = menu.ok && Object.entries(menu.data).find(([, open]) => open);
  if (!first) notFound();
  redirect(`/settings/${first[0]}`);
}
