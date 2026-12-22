import { createRoot } from "react-dom/client";
import "@fontsource/hind/400.css";
import "@fontsource/hind/600.css";
import "@fontsource/barlow-condensed/500.css";
import "@fontsource/barlow-condensed/600.css";
import "./styles.css";
import { App } from "./App.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";

createRoot(document.getElementById("root")!).render(<ErrorBoundary><App /></ErrorBoundary>);
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => { /* the app works without it */ });
}
