"use client";

import { useState, type FormEvent } from "react";
import { login } from "../actions";

/** 까닭(없는 아이디·틀림·잠김)을 가리지 않는 문구 하나. */
const WRONG = "아이디나 비밀번호가 맞지 않아요";

export function LoginForm() {
  const [loginId, setLoginId] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const done = await login({ loginId, password });
      // 화면을 통째로 다시 열어, 앞 사람이 보던 화면 기억을 남기지 않는다.
      if (done.ok) return window.location.assign("/");
      setMessage(WRONG);
    } catch {
      setMessage("연결이 끊겼어요. 다시 눌러 주세요.");
    }
    setBusy(false);
  }

  // method="post": 화면이 살아나기 전에 눌러도 비밀번호가 주소에 실리지 않는다.
  return (
    <form className="login" method="post" onSubmit={submit}>
      <h1>erp-lite</h1>
      <label>
        <span>아이디</span>
        <input
          className="control"
          name="loginId"
          value={loginId}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(e) => setLoginId(e.target.value)}
        />
      </label>
      <label>
        <span>비밀번호</span>
        <input
          className="control"
          type="password"
          name="password"
          value={password}
          autoComplete="current-password"
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      <p className="error" role="alert">
        {message}
      </p>
      <button type="submit" className="btn btn-primary" disabled={busy}>
        들어가기
      </button>
    </form>
  );
}
