import { notFound } from "next/navigation";
import { myExpensesData } from "../../src/flow/action";
import { MyList } from "./my-list";

export default async function ExpensesPage() {
  const screen = await myExpensesData();
  if (!screen.ok) notFound();
  return <MyList {...screen.data} />;
}
