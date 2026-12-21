import { useRef, useState, type FormEvent } from "react";
import { api, messageOf } from "./api.ts";

interface Entry { id: number; q: string; a: string | null; refused?: boolean; failed?: boolean }
const IDEAS = ["Who is the top scorer?", "How many runs are needed to win?", "Who took the most wickets?", "Most expensive over?"];

type Recognizer = { lang: string; interimResults: boolean; start(): void; stop(): void; onresult: any; onerror: any; onend: any };
const Speech: (new () => Recognizer) | undefined = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export function Ask({ matchId }: { matchId: string }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognizer = useRef<Recognizer | null>(null);
  const count = useRef(0);

  const ask = async (question: string, aloud = false) => {
    const q = question.trim();
    if (!q || busy) return;
    const id = ++count.current;
    setText("");
    setBusy(true);
    setEntries((l) => [{ id, q, a: null }, ...l].slice(0, 20));
    let done: Partial<Entry>;
    try {
      const r = await api<{ answer: string; answered: boolean }>(`/matches/${matchId}/ask`, { question: q });
      done = { a: r.answer, refused: !r.answered };
      // A question asked by voice is also answered by voice.
      if (aloud && "speechSynthesis" in window) {
        const u = new SpeechSynthesisUtterance(r.answer);
        u.lang = "en-IN";
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
      }
    } catch (e) { done = { a: messageOf(e), failed: true }; }
    setEntries((l) => l.map((x) => (x.id === id ? { ...x, ...done } : x)));
    setBusy(false);
  };

  const listen = () => {
    if (listening) return recognizer.current?.stop();
    setVoiceError(null);
    const r = new Speech!();
    recognizer.current = r;
    r.lang = "en-IN";
    r.interimResults = false;
    r.onresult = (e: any) => { void ask(e.results[0][0].transcript, true); };
    r.onerror = (e: any) => setVoiceError(
      e.error === "not-allowed" ? "Allow the microphone in your browser to ask by voice."
      : e.error === "no-speech" ? "We didn't hear anything. Try again."
      : "Voice isn't working right now. Type your question instead.");
    r.onend = () => setListening(false);
    setListening(true);
    r.start();
  };

  return (
    <>
      <h2>Ask the match</h2>
      <form className="compose" onSubmit={(e: FormEvent) => { e.preventDefault(); void ask(text); }}>
        <label className="sr" htmlFor="ask-text">Your question</label>
        <input id="ask-text" value={text} maxLength={300} autoComplete="off" placeholder="Ask about this match" onChange={(e) => setText(e.target.value)} />
        {Speech && (
          <button type="button" className={`mic ${listening ? "on" : ""}`} aria-pressed={listening} aria-label={listening ? "Stop listening" : "Ask by voice"} onClick={listen}>
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm6-3a6 6 0 0 1-12 0H4a8 8 0 0 0 7 7.900V22h2v-2.100A8 8 0 0 0 20 12h-2Z" /></svg>
          </button>
        )}
        <button className="primary" disabled={busy || !text.trim()}>Ask</button>
      </form>
      <p className="hint" role="status">{listening ? "Listening. Ask your question." : voiceError}</p>
      <div className="ideas">{IDEAS.map((q) => <button key={q} disabled={busy} onClick={() => ask(q)}>{q}</button>)}</div>
      <ol className="answers" aria-live="polite">
        {entries.map((e) => (
          <li key={e.id} className={e.failed ? "failed" : e.refused ? "refused" : ""}><b>{e.q}</b><p>{e.a ?? "Checking the scorecard"}</p></li>
        ))}
      </ol>
      {entries.length === 0 && <p className="empty">Answers come from the balls recorded in this match. If the data can't answer, you'll be told so.</p>}
    </>
  );
}
