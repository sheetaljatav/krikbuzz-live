import { Component, type ReactNode } from "react";

/** A bug or a damaged saved copy must not leave a fan with a blank screen. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }

  private reload = () => {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith("krikbuzz:match:")) localStorage.removeItem(k); } catch { /* storage is blocked */ }
    location.reload();
  };
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="problem" role="alert">
        <h2>Something went wrong on this page</h2>
        <p>The match is still going on. Reload to pick it up again.</p>
        <button className="primary" onClick={this.reload}>Reload</button>
      </main>
    );
  }
}
