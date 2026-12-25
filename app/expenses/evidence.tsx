import { useState, type DragEvent } from "react";

export type Saved = {
  id: number;
  fileName: string | null;
  inNextRound: boolean;
  account: boolean;
  sent: boolean;
};
export type Slot = "receipt" | "account";
/** 고른 파일. done 은 저장이 중간에 멈췄을 때 이미 올라간 것. */
export type Pending = { slot: Slot; file: File; done?: boolean };

const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/heic,image/heif";

type Props = {
  saved: readonly Saved[];
  pending: readonly Pending[];
  disabled: boolean;
  onAdd: (slot: Slot, files: File[]) => void;
  onDrop: (index: number) => void;
  /** 이미 올린 파일을 이번에 낼 것에서 빼거나 다시 넣는다. */
  onToggle: (file: Saved) => void;
};

/** 영수증을 끌어 놓는 칸과 올린 파일 목록. 통장 사본은 따로 된 칸이다. */
export function Evidence({ saved, pending, disabled, onAdd, onDrop, onToggle }: Props) {
  const [over, setOver] = useState(false);
  const pick = (slot: Slot) => (input: HTMLInputElement) => {
    onAdd(slot, [...(input.files ?? [])]);
    input.value = "";
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    if (!disabled) onAdd("receipt", [...event.dataTransfer.files]);
  };
  const tag = (account: boolean) => (account ? "통장 사본 · " : "");

  return (
    <div className="field">
      <span className="label">증빙</span>
      <label
        className={over ? "drop over" : "drop"}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        계약서나 영수증 사진을 끌어 놓거나 눌러서 올리기
        <input
          type="file"
          multiple
          accept={ACCEPT}
          disabled={disabled}
          aria-label="증빙 올리기"
          onChange={(e) => pick("receipt")(e.currentTarget)}
        />
      </label>
      <ul className="files">
        {saved.map((file) => (
          <li key={file.id} className={file.inNextRound ? undefined : "removed"}>
            <span>
              {tag(file.account)}
              {file.fileName ?? "계좌 증빙(가림)"}
              {!file.inNextRound && " (뺐어요)"}
            </span>
            <button type="button" className="link" disabled={disabled} onClick={() => onToggle(file)}>
              {file.inNextRound ? "빼기" : "다시 넣기"}
            </button>
          </li>
        ))}
        {pending.map(({ slot, file, done }, i) => (
          <li key={`${i}-${file.name}`}>
            <span>
              {tag(slot === "account")}
              {file.name}
              {done && " (올렸어요)"}
            </span>
            {!done && (
              <button type="button" className="link" disabled={disabled} onClick={() => onDrop(i)}>
                빼기
              </button>
            )}
          </li>
        ))}
      </ul>
      <label className="link account-file">
        통장 사본 올리기
        <input
          type="file"
          accept={ACCEPT}
          disabled={disabled}
          onChange={(e) => pick("account")(e.currentTarget)}
        />
      </label>
    </div>
  );
}
