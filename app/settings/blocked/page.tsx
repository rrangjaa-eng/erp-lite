import { notFound } from "next/navigation";
import { blockedPageData } from "../../../src/flow/admin-action";
import { BlockedScreenView } from "./blocked-screen";

export default async function BlockedPage() {
  const screen = await blockedPageData();
  if (!screen.ok) notFound();
  return <BlockedScreenView {...screen.data} />;
}
