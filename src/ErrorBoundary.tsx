import { Component, type ReactNode } from "react";

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error("[ErrorBoundary] uncaught render error", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        style={{
          minHeight: "100dvh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          fontFamily: "system-ui, -apple-system, sans-serif",
          color: "#0f172a",
          background: "#ffffff",
        }}
      >
        <div style={{ maxWidth: 420, width: "100%" }}>
          <h1 style={{ fontSize: 22, margin: "0 0 12px" }}>Something went wrong</h1>
          <p style={{ fontSize: 14, lineHeight: 1.5, color: "#475569", margin: "0 0 20px" }}>
            GoodBrief couldn't start. This is most often a stale app cache. Tap reload — if it
            keeps happening, remove the app from your home screen and re-add it from Safari.
          </p>
          <button
            onClick={() => window.location.reload()}
            style={{
              appearance: "none",
              border: "none",
              borderRadius: 10,
              padding: "12px 16px",
              background: "#0f172a",
              color: "#ffffff",
              fontWeight: 600,
              fontSize: 15,
              cursor: "pointer",
              width: "100%",
            }}
          >
            Reload
          </button>
          <pre
            style={{
              marginTop: 20,
              fontSize: 11,
              color: "#94a3b8",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {this.state.error.message}
          </pre>
        </div>
      </div>
    );
  }
}
