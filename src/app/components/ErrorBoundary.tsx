import { Component, type ReactNode } from 'react';

interface Props {
  /** cambiando valore (es. altro strumento) l'errore viene dimenticato */
  resetKey: string;
  children: ReactNode;
}

/** Un errore nel pannello di uno strumento resta nel pannello: scena e resto dell'app continuano a funzionare. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="tool-options">
        <div className="verdict-box bad">Errore nel pannello dello strumento: {error.message}</div>
        <div className="btn-row">
          <button onClick={() => this.setState({ error: null })}>Riapri lo strumento</button>
        </div>
      </div>
    );
  }
}
