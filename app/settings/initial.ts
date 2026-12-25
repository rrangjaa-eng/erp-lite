/** 다른 화면에서 고칠 대상을 골라 올 때의 ?id=. 숫자가 아니면 없는 것으로 친다. */
export async function initialId(searchParams: Promise<{ id?: string | string[] }>) {
  const { id } = await searchParams;
  return typeof id === "string" && /^[1-9]\d{0,8}$/.test(id) ? Number(id) : undefined;
}
