"use client";

import Link from "next/link";
import { useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { FormData as FormScreen } from "../../src/flow/expense-screen";
import type { TaxRule } from "../../src/money/tax";
import { Evidence } from "./evidence";
import { PreviewBox } from "./preview-box";
import { usePreview } from "./use-preview";
import { useSave } from "./use-save";
import { AMOUNT_LABELS, choiceOf, CHOICES, formatAmount, type Draft, type Errors } from "./view";

function startDraft({ expense, kinds, categories, today }: FormScreen): Draft {
  if (!expense) {
    return {
      title: "",
      method: null,
      taxKindId: null,
      categoryId: categories[0]?.id ?? null,
      payeeName: "",
      holder: "",
      bank: "",
      accountNo: "",
      amount: "",
      count: "",
      evidenceDate: today,
    };
  }
  const kind = kinds.find((k) => k.id === expense.taxKindId);
  return {
    title: expense.title,
    // 보관한 세금 종류였다면 다시 고른다.
    method: kind?.method ?? null,
    taxKindId: kind?.id ?? null,
    categoryId: categories.find((c) => c.id === expense.categoryId)?.id ?? null,
    payeeName: expense.payeeName,
    holder: expense.payeeAccountHolder === expense.payeeName ? "" : expense.payeeAccountHolder,
    bank: expense.payeeBank,
    accountNo: expense.payeeAccountNo,
    amount: formatAmount(String(expense.supplyKrw)),
    count: String(expense.recipientCount),
    evidenceDate: expense.evidenceDate,
  };
}

type FieldProps = {
  name: keyof Draft;
  label: string;
  errors: Errors;
  children: ReactNode;
  className?: string;
};

function Field({ name, label, errors, children, className }: FieldProps) {
  const error = errors[name];
  return (
    <label className={["field", className, error && "invalid"].filter(Boolean).join(" ")}>
      <span className="label">{label}</span>
      {children}
      {error && <span className="error">{error}</span>}
    </label>
  );
}

export function ExpenseForm(screen: FormScreen) {
  const { kinds, categories, expense } = screen;
  const [draft, setDraft] = useState(() => startDraft(screen));
  const initial = expense && { id: expense.id, version: expense.version };
  const save = useSave(initial, expense?.files ?? []);
  const { preview, waiting } = usePreview(draft);
  const { errors, busy } = save;

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const text = (name: "title" | "payeeName" | "holder" | "bank" | "accountNo" | "count") => ({
    className: "control",
    value: draft[name],
    maxLength: 200,
    "aria-invalid": !!errors[name],
    onChange: (e: { target: { value: string } }) => set({ [name]: e.target.value }),
  });

  const choose = (method: TaxRule) => {
    const first = kinds.find((k) => k.method === method)!;
    set({ method, taxKindId: first.id });
  };
  const sameMethod = kinds.filter((k) => k.method === draft.method);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save.submit(draft);
  };
  const shortcut = (event: KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !busy) void save.submit(draft);
  };

  const actions = (
    <div className="form-actions">
      <button type="button" className="btn" disabled={busy} onClick={() => save.save(draft)}>
        임시 저장
      </button>
      <button type="submit" form="expense" className="btn btn-primary" disabled={busy}>
        제출하기
      </button>
    </div>
  );
  // 눌렀던 곳 가까이에서 알 수 있게, 버튼 바로 위에 둔다.
  const message = save.message && (
    <p className="error message" role="alert">
      {save.message}
    </p>
  );

  return (
    <div className="screen">
      <div className="screen-scroll">
        <div className="page form-page">
          <div className="page-head">
            <div>
              <h1>{expense ? "지출결의 고치기" : "새 지출결의"}</h1>
              <p className="lead">세금과 결재선은 고른 답에 따라 자동으로 정해져요</p>
            </div>
            <Link className="link" href="/expenses">
              목록으로
            </Link>
          </div>
          {expense?.returned && (
            <p className="returned-note">
              {expense.returned.label} {expense.returned.name}: {expense.returned.reason}
            </p>
          )}
          <div className="form-grid">
            <form id="expense" className="fields" noValidate onSubmit={submit} onKeyDown={shortcut}>
              <Field name="title" label="1. 무엇에 썼나요?" errors={errors}>
                <input {...text("title")} />
              </Field>

              <fieldset className={errors.method ? "field invalid" : "field"}>
                <legend className="label">2. 누구에게 주나요?</legend>
                <div className="choices">
                  {CHOICES.filter((c) => kinds.some((k) => k.method === c.method)).map(
                    ({ method }) => (
                      <label key={method} className="choice">
                        <input
                          type="radio"
                          name="method"
                          checked={draft.method === method}
                          onChange={() => choose(method)}
                        />
                        <b>{choiceOf(method).title}</b>
                        <span>{choiceOf(method).hint}</span>
                      </label>
                    ),
                  )}
                </div>
                {errors.method && <span className="error">{errors.method}</span>}
              </fieldset>

              {(sameMethod.length > 1 || categories.length > 1) && (
                <div className="pair">
                  {sameMethod.length > 1 && (
                    <Field name="taxKindId" label="세금 종류" errors={errors}>
                      <select
                        className="control"
                        value={draft.taxKindId ?? ""}
                        onChange={(e) => set({ taxKindId: Number(e.target.value) })}
                      >
                        {sameMethod.map((k) => (
                          <option key={k.id} value={k.id}>
                            {k.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                  {categories.length > 1 && (
                    <Field name="categoryId" label="비목" errors={errors}>
                      <select
                        className="control"
                        value={draft.categoryId ?? ""}
                        onChange={(e) => set({ categoryId: Number(e.target.value) })}
                      >
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  )}
                </div>
              )}

              <div className="pair">
                <Field name="payeeName" label="받는 분" errors={errors}>
                  <input {...text("payeeName")} />
                </Field>
                <Field name="holder" label="예금주" errors={errors}>
                  <input {...text("holder")} placeholder={draft.payeeName || "받는 분과 같아요"} />
                </Field>
                <Field name="bank" label="은행" errors={errors}>
                  <input {...text("bank")} />
                </Field>
                <Field name="accountNo" label="계좌 번호" errors={errors}>
                  <input {...text("accountNo")} inputMode="numeric" autoComplete="off" />
                </Field>
              </div>

              {draft.method === "company_borne" && (
                <Field name="count" label="몇 명에게 주나요?" errors={errors}>
                  <input {...text("count")} inputMode="numeric" />
                </Field>
              )}

              <Field
                name="amount"
                label={`3. 얼마인가요? (${draft.method ? AMOUNT_LABELS[draft.method] : "금액"})`}
                errors={errors}
              >
                <span className="money">
                  <input
                    className="control"
                    inputMode="numeric"
                    autoComplete="off"
                    value={draft.amount}
                    aria-invalid={!!errors.amount}
                    onChange={(e) => set({ amount: formatAmount(e.target.value) })}
                  />
                  <span aria-hidden="true">원</span>
                </span>
              </Field>

              <Evidence
                saved={save.saved}
                pending={save.pending}
                disabled={busy}
                onAdd={save.add}
                onDrop={save.drop}
                onToggle={save.toggle}
              />
              <Field name="evidenceDate" label="증빙 날짜" errors={errors} className="date-field">
                <input
                  type="date"
                  className="control"
                  value={draft.evidenceDate}
                  onChange={(e) => set({ evidenceDate: e.target.value })}
                />
              </Field>
            </form>
            <div className="aside">
              <PreviewBox
                method={draft.method}
                payee={draft.payeeName}
                preview={preview}
                waiting={waiting}
              />
              <div className="aside-actions">
                {message}
                {actions}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="screen-bar">
        {message}
        {actions}
      </div>
    </div>
  );
}
