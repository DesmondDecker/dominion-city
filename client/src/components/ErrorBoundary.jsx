import { Component } from 'react';

export default class ErrorBoundary extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error) { console.error('Page crashed:', error); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="page-error">
        <h2>This page couldn’t load</h2>
        <p>Records waiting to sync are still on this device. Check your connection, then reload.</p>
        <button type="button" className="sync-status-button" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}
