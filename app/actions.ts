"use server";

import * as flow from "../src/flow/action";

export async function createExpense(raw: unknown) {
  return flow.createExpenseAction(raw);
}
export async function editExpense(raw: unknown) {
  return flow.editAction(raw);
}
export async function previewExpense(raw: unknown) {
  return flow.previewExpenseAction(raw);
}
export async function deleteExpense(raw: unknown) {
  return flow.deleteAction(raw);
}
export async function submitExpense(raw: unknown) {
  return flow.submitAction(raw);
}
export async function withdrawExpense(raw: unknown) {
  return flow.withdrawAction(raw);
}
export async function approveExpense(raw: unknown) {
  return flow.approveAction(raw);
}
export async function rejectExpense(raw: unknown) {
  return flow.rejectAction(raw);
}
export async function sendBackExpense(raw: unknown) {
  return flow.sendBackAction(raw);
}
export async function reassignExpense(raw: unknown) {
  return flow.reassignAction(raw);
}
export async function loadInboxDetail(raw: unknown) {
  return flow.inboxDetailData(raw);
}
export async function cancelApproval(raw: unknown) {
  return flow.cancelApprovalAction(raw);
}
export async function payExpense(raw: unknown) {
  return flow.payAction(raw);
}
export async function previewPayment(raw: unknown) {
  return flow.payPreviewAction(raw);
}
export async function cancelPayment(raw: unknown) {
  return flow.cancelPaymentAction(raw);
}
export async function login(raw: unknown) {
  return flow.loginAction(raw);
}
export async function logout() {
  return flow.logoutAction();
}
export async function devLogin(raw: unknown) {
  return flow.devLoginAction(raw);
}
export async function payManyExpenses(raw: unknown) {
  return flow.payManyAction(raw);
}
export async function revealAccount(raw: unknown) {
  return flow.revealAccountAction(raw);
}
export async function attachEvidence(form: FormData) {
  return flow.attachEvidenceAction(form);
}
export async function reattachEvidence(raw: unknown) {
  return flow.reattachEvidenceAction(raw);
}
export async function detachEvidence(raw: unknown) {
  return flow.detachEvidenceAction(raw);
}
