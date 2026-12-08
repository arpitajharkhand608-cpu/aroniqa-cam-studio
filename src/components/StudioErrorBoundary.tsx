import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class StudioErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Recovery UI handles reset cleanly without crashing the viewport
  }

  private handleRecover = () => {
    this.setState({ hasError: false });
  };

  private handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-dvh w-full items-center justify-center bg-black px-5 text-white">
          <div className="w-full max-w-sm rounded-3xl border border-white/15 bg-zinc-950 p-6 text-center shadow-2xl">
            <p className="text-base font-semibold tracking-tight text-white">
              Camera view paused safely
            </p>
            <p className="mt-2 text-xs leading-relaxed text-zinc-400">
              Your saved clips and script stay safe in browser storage. Tap below to resume the studio.
            </p>
            <div className="mt-5 flex gap-2.5">
              <button
                type="button"
                onClick={this.handleRecover}
                className="flex-1 rounded-2xl bg-white py-2.5 text-xs font-semibold text-black active:scale-[0.98]"
              >
                Resume Studio
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                className="flex-1 rounded-2xl border border-white/15 bg-white/10 py-2.5 text-xs font-semibold text-white active:scale-[0.98]"
              >
                Reload
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
