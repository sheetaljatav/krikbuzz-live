import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, messageOf, setSession, type Session } from "./api.ts";

export function AuthDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) { setError(null); ref.current?.showModal(); } else ref.current?.close();
  }, [open]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setSession(await api<Session>(`/auth/${mode}`, Object.fromEntries(new FormData(e.currentTarget))));
      onClose();
    } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
  };
  const signup = mode === "signup";

  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="auth-title" onClick={(e) => { if (e.target === ref.current) onClose(); }}>
      <form onSubmit={submit}>
        <h2 id="auth-title">{signup ? "Create an account" : "Log in"}</h2>
        <p className="hint">Predict overs, climb the leaderboard and chat.</p>
        {signup && <label>Name<input name="name" required maxLength={40} autoComplete="nickname" /><small>Other fans see this.</small></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password
          <input name="password" type="password" required minLength={signup ? 8 : 1} maxLength={200} autoComplete={signup ? "new-password" : "current-password"} />
          {signup && <small>At least 8 characters.</small>}
        </label>
        <p className="hint bad" role="alert">{error}</p>
        <button className="primary full" disabled={busy}>{signup ? "Create account" : "Log in"}</button>
        <button type="button" className="link" onClick={() => { setMode(signup ? "login" : "signup"); setError(null); }}>
          {signup ? "I already have an account" : "Create an account instead"}
        </button>
        <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>
      </form>
    </dialog>
  );
}
