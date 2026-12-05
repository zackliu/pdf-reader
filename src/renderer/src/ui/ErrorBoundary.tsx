import { Component, type ReactNode } from 'react'

/** A part of the screen that crashes shows what went wrong and a way out instead of going blank. */
export class ErrorBoundary extends Component<{ exitLabel: string; onExit: () => void; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="stage-message error">
        <div className="error-title">Something went wrong</div>
        <div className="error-detail">{error.message}</div>
        <button type="button" className="button" onClick={this.props.onExit}>
          {this.props.exitLabel}
        </button>
      </div>
    )
  }
}
