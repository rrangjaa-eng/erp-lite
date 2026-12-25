import { notFound } from "next/navigation";
import { expenseFormData } from "../../../src/flow/action";
import { ExpenseForm } from "../expense-form";

export default async function NewExpensePage() {
  const form = await expenseFormData({});
  if (!form.ok) notFound();
  return <ExpenseForm {...form.data} />;
}
