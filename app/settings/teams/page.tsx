import { notFound } from "next/navigation";
import { teamsPageData } from "../../../src/flow/admin-action";
import { initialId } from "../initial";
import { TeamsScreenView } from "./teams-screen";

export default async function TeamsPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string }>;
}) {
  const screen = await teamsPageData();
  if (!screen.ok) notFound();
  return <TeamsScreenView {...screen.data} initial={await initialId(searchParams)} />;
}
