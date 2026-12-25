import { notFound } from "next/navigation";
import { expenseFormData } from "../../../src/flow/action";
import { ExpenseForm } from "../expense-form";

/** 쓰던 것 이어 쓰기와 돌려받은 것 고쳐서 다시 내기. */
export default async function EditExpensePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const form = await expenseFormData({ expenseId: id });
  if (!form.ok) notFound();
  return <ExpenseForm {...form.data} />;
}
