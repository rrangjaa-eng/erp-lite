import { notFound } from "next/navigation";
import { inboxData } from "../../src/flow/action";
import { InboxList } from "./inbox-list";

export default async function InboxPage() {
  const rows = await inboxData();
  if (!rows.ok) notFound();
  return <InboxList rows={rows.data} />;
}
