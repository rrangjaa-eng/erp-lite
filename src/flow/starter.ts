/** 처음 설치 때 한 번 넣는 틀(설정 §6). 넣은 뒤에는 회사 설정이 정본이다. */
import type { TaxRule } from "../money/tax";
import { CAPABILITY_KEYS, type Capability } from "./capabilities";

type Kind = { name: string; method: TaxRule; params: object };

const floor = (rate: number) => ({ rate, unit: 10, mode: "floor", minimum: 0 });
const officer: readonly Capability[] = [
  "expense.create",
  "expense.view_all",
  "expense.view_account",
  "pay",
  "expense.backup_approve",
];
const staff: readonly Capability[] = ["expense.create"];
const taxKinds: readonly Kind[] = [
  { name: "세금 없음", method: "none", params: {} },
  { name: "부가세 10%", method: "vat_added", params: { rate: 1000, unit: 1, mode: "round" } },
  { name: "사업소득 3.3%", method: "withholding", params: floor(330) },
  { name: "기타소득 8.8%", method: "withholding", params: floor(880) },
  {
    name: "회사 대납 22%",
    method: "company_borne",
    params: { rate: 2200, unit: 10, mode: "floor", calc: "gross_up", exemptPerPerson: 50_000 },
  },
];

export const STARTER = {
  /** 첫 사람의 역할(모든 능력)과, 그 밖의 처음 역할. */
  adminRole: "관리자",
  officerRole: "경영관리",
  staffRole: "직원",
  roles: [
    { name: "관리자", caps: CAPABILITY_KEYS },
    { name: "경영관리", caps: officer },
    { name: "직원", caps: staff },
  ],
  taxKinds,
  validFrom: "2000-01-01",
  category: "일반",
  routeName: "기본",
} as const;
