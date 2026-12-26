import type { CapacitorConfig } from '@capacitor/cli';

const url = process.env.SERVER_URL;
if (!/^https:\/\/[^/]+$/.test(url ?? '')) {
  throw new Error(
    'Set SERVER_URL to your deployed address, with no trailing slash.\n' +
      'For example: SERVER_URL=https://skiddadle.you.workers.dev npm run android',
  );
}

/**
 * The apps open the live website inside a native shell, so every deploy reaches
 * installed apps straight away and they can never disagree with the server.
 * The shell adds what a browser cannot: location with the screen off.
 */
const config: CapacitorConfig = {
  appId: 'app.skiddadle',
  appName: 'Skiddadle',
  webDir: 'app-shell',
  backgroundColor: '#ff5a1f',
  server: { url, errorPath: 'index.html' },
  android: {
    // Without this, location updates stop after five minutes in the background.
    useLegacyBridge: true,
  },
  ios: { contentInset: 'never' },
};

export default config;
