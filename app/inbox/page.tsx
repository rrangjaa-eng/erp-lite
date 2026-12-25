import { notFound } from "next/navigation";
import { inboxData } from "../../src/flow/action";
import { InboxList } from "./inbox-list";

export default async function InboxPage() {
  const found = await inboxData();
  if (!found.ok) notFound();
  return <InboxList {...found.data} />;
}
