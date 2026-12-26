"use server";

import * as flow from "../../src/flow/admin-action";
import * as expense from "../../src/flow/action";

export async function savePerson(raw: unknown) {
  return flow.savePersonAction(raw);
}
export async function previewPerson(raw: unknown) {
  return flow.previewPersonAction(raw);
}
export async function setPassword(raw: unknown) {
  return flow.setPasswordAction(raw);
}
export async function saveTeam(raw: unknown) {
  return flow.saveTeamAction(raw);
}
export async function previewTeam(raw: unknown) {
  return flow.previewTeamAction(raw);
}
export async function deleteTeam(raw: unknown) {
  return flow.deleteTeamAction(raw);
}
export async function setSelfHandling(raw: unknown) {
  return flow.setSelfHandlingAction(raw);
}
export async function previewSelfHandling(raw: unknown) {
  return flow.previewSelfHandlingAction(raw);
}
export async function decideRequest(raw: unknown) {
  return flow.decideRequestAction(raw);
}
export async function reassignStep(raw: unknown) {
  // 화면에는 결과의 성패만 필요하다.
  const done = await expense.reassignAction(raw);
  return done.ok ? { ok: true as const } : done;
}
export async function undoAdmin(raw: unknown) {
  return flow.undoAdminAction(raw);
}
