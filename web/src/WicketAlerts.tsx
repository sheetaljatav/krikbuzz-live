import { useEffect, useState } from "react";
import { api, messageOf } from "./api.ts";
import { useSession } from "./session.ts";

const supported = import.meta.env.PROD && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const toBytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export function WicketAlerts({ matchId, onNeedLogin }: { matchId: string; onNeedLogin: () => void }) {
  const session = useSession();
  const [on, setOn] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    if (!supported) return;
    navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription())
      .then((s) => setOn(!!s && Notification.permission === "granted"), () => {});
  }, []);
  if (!supported) return null;

  const toggle = async () => {
    if (!session) return onNeedLogin();
    setNote(null);
    try {
      const reg = await navigator.serviceWorker.ready;
      const current = await reg.pushManager.getSubscription();
      if (on && current) {
        await api("/push/unsubscribe", { endpoint: current.endpoint });
        await current.unsubscribe();
        return setOn(false);
      }
      if ((await Notification.requestPermission()) !== "granted") return setNote("Allow notifications in your browser to get wicket alerts.");
      const { publicKey } = await api<{ publicKey: string }>("/push/key");
      const sub = current ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) }));
      await api("/push/subscribe", { matchId, subscription: sub.toJSON() });
      setOn(true);
    } catch (e) { setNote(`Wicket alerts couldn't be turned on. ${messageOf(e)}`); }
  };
  return (
    <>
      <button className="quiet" aria-pressed={on} aria-label="Wicket alerts" onClick={toggle}>{on ? "Alerts on" : "Alerts"}</button>
      {note && <p className="toast" role="alert">{note} <button onClick={() => setNote(null)}>Dismiss</button></p>}
    </>
  );
}
