import { Component, type ReactNode } from 'react';
import { report } from './broke';

const KEY = 'skiddadle.recovered';

/**
 * If a screen breaks, load the page again, which goes straight back into the game.
 * If that has just been tried, stop and say so rather than going round in circles.
 */
export class Safety extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  componentDidCatch(error: unknown) {
    console.error(error);
    report(error);
    // Without signal there would be no page to come back to.
    if (!navigator.onLine) return;
    try {
      const last = Number(sessionStorage.getItem(KEY));
      if (Date.now() - last < 30_000) return;
      sessionStorage.setItem(KEY, String(Date.now()));
      location.reload();
    } catch {
      // No storage, so no way to tell a first try from a tenth. Leave it to the button.
    }
  }

  render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main className="broken">
        <div role="alert">
          <h1>Something went wrong</h1>
          <p>Your game is still running. Open the page again to get back in.</p>
        </div>
        <button type="button" className="slab go" onClick={() => location.reload()}>Get back in</button>
        <button type="button" className="slab ink" onClick={() => location.assign('/')}>Go to the start</button>
      </main>
    );
  }
}
