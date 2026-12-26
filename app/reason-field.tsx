/** 작성자에게 남기는 사유 칸(반려·돌려보내기·지급 취소). */
export function ReasonField(props: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span>{props.label}</span>
      <textarea
        className="control"
        rows={2}
        maxLength={1000}
        value={props.value}
        autoFocus
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  );
}
