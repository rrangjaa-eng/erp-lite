"use server";

import * as flow from "../../src/flow/admin-action";

export async function savePerson(raw: unknown) {
  return flow.savePersonAction(raw);
}
export async function previewPerson(raw: unknown) {
  return flow.previewPersonAction(raw);
}
export async function undoAdmin(raw: unknown) {
  return flow.undoAdminAction(raw);
}
