import { notFound } from "next/navigation";
import { peoplePageData } from "../../../src/flow/admin-action";
import { PeopleScreenView } from "./people-screen";

export default async function PeoplePage() {
  const screen = await peoplePageData();
  if (!screen.ok) notFound();
  return <PeopleScreenView {...screen.data} />;
}
