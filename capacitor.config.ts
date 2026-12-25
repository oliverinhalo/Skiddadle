import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.skiddadle',
  appName: 'Skiddadle',
  webDir: 'dist-app',
  backgroundColor: '#10162f',
  android: {
    // Without this, location updates stop after five minutes in the background.
    useLegacyBridge: true,
  },
  ios: { contentInset: 'never' },
};

export default config;
