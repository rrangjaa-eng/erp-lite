import { notFound } from "next/navigation";
import { peoplePageData } from "../../../src/flow/admin-action";
import { initialId } from "../initial";
import { PeopleScreenView } from "./people-screen";

export default async function PeoplePage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string }>;
}) {
  const screen = await peoplePageData();
  if (!screen.ok) notFound();
  return <PeopleScreenView {...screen.data} initial={await initialId(searchParams)} />;
}
