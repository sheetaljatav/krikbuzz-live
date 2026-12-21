import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, messageOf } from "./api.ts";
import { useSession } from "./session.ts";
import type { MatchState } from "./useMatch.ts";

export function Chat({ state, matchId, visible, onNeedLogin }: { state: MatchState; matchId: string; visible: boolean; onNeedLogin: () => void }) {
  const session = useSession();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);
  const messages = state.chat;

  // Follow new messages, unless the fan has scrolled up to read.
  useEffect(() => { if (pinned.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [messages, visible]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/matches/${matchId}/chat`, { text: body });
      setText("");
      pinned.current = true;
    } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
  };

  return (
    <>
      <h2>Fan chat</h2>
      {messages === null ? <div aria-busy="true" aria-label="Loading chat"><div className="ghost row" /><div className="ghost row" /></div> : (
        <ol className="chat" ref={list} role="log" aria-label="Messages" tabIndex={0}
          onScroll={(e) => { const el = e.currentTarget; pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
          {messages.length === 0 && <li className="empty">No messages yet. Say something about that last ball.</li>}
          {messages.map((m) => (
            <li key={m.id} className={m.userId === session?.user.id ? "me" : ""}>
              <b>{m.name}</b> <time dateTime={m.ts}>{new Date(m.ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
              <p>{m.text}</p>
            </li>
          ))}
        </ol>
      )}
      {session ? (
        <form className="compose" onSubmit={send}>
          <label className="sr" htmlFor="chat-text">Message</label>
          <input id="chat-text" value={text} maxLength={300} autoComplete="off" placeholder="Message other fans" aria-describedby="chat-error"
            onChange={(e) => { setText(e.target.value); setError(null); }} />
          <button className="primary" disabled={busy || !text.trim()}>{busy ? "Sending" : "Send"}</button>
        </form>
      ) : <button className="primary full" onClick={onNeedLogin}>Log in to chat</button>}
      <p id="chat-error" className="hint bad" role="alert">{error}</p>
    </>
  );
}
