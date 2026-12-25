import { notFound } from "next/navigation";
import { payData } from "../../src/flow/action";
import { PayList } from "./pay-list";

export default async function PayPage() {
  const found = await payData();
  if (!found.ok) notFound();
  return <PayList data={found.data} />;
}
