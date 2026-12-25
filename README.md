# Skiddadle

Real-world hide and seek on a live map. One person starts a game and shares a five-letter code. Friends join from any phone, the host draws the zone, and the hunt is on.

- **Runners** see the hunters live, and try to outlast the clock.
- **Hunters** get a frozen snapshot of every runner at each ping, and nothing in between.
- **The zone** is a circle or any shape you tap out, and it keeps shrinking. Stay outside too long and hunters see you live.
- **Catching** is confirmed with a four-digit code on the runner's screen, so there are no arguments.
- **Power-ups**: ghost (skip a ping), decoy (fake one), scan (ping everyone now).
- **Afterwards**, watch the whole game replay on the map.

The host can change the game length, number of hunters, ping interval, head start, number of shrinks, final size, penalties, who sees whom, and what happens to caught runners.

To try it alone, choose **Play against bots** and tap the map to walk.

## Run it on your computer

You need [Node.js 24](https://nodejs.org) or later.

```sh
npm install
npm run dev
```

Open http://localhost:5173. Browsers only share location with `localhost` or `https` pages, so to test on real phones, deploy it.

## Put it online

Skiddadle runs on Cloudflare, and small groups fit in the free plan.

```sh
npx wrangler login
npm run deploy
```

This prints your address, such as `https://skiddadle.your-name.workers.dev`. Share that: it works on every phone.

To deploy on every push instead, open **Workers & Pages** in the Cloudflare dashboard, choose **Create**, connect this repository, and set the build command to `npm run build`.

## Phone apps

The website works everywhere. The apps add one thing: they keep sharing your location with the screen off. In a browser, sharing stops when the phone locks, so the website holds the screen on during a game.

| | Website | App |
|---|---|---|
| Android | Any browser | Keeps going in your pocket |
| iPhone | Safari, or Share > Add to Home Screen | Keeps going in your pocket. Needs a Mac and an Apple developer account to install |

The apps have to know your address, so deploy first.

**Android, without installing anything.** In this repository on GitHub, open **Settings > Secrets and variables > Actions > Variables** and add `SERVER_URL` with your address and no trailing slash. Then run the **Apps** workflow from the **Actions** tab and download `skiddadle-android`. It holds an APK that you can send to friends.

**Android Studio or Xcode.**

```sh
VITE_SERVER_URL=https://skiddadle.your-name.workers.dev npm run android
VITE_SERVER_URL=https://skiddadle.your-name.workers.dev npm run ios
```

The APK from the workflow is a debug build. Publishing to Google Play or the App Store needs your own signing key and store account.

## How it fits together

| | |
|---|---|
| `src/shared` | Rules, geometry and message types used by both sides |
| `src/server/game.ts` | The whole game as plain code, with no networking. `canSeeLive` and `canSeePings` decide who sees whom |
| `src/server/index.ts` | The Cloudflare Worker, with one Durable Object per game code |
| `src/client` | The website and apps: React, with MapLibre for the map |
| `android`, `ios` | Capacitor projects that wrap the same client |

```sh
npm test            # rules, geometry, and a real server that gets killed mid-game
npm run typecheck
```

## Privacy

- Locations are sent only while a game is running.
- The server never sends hunters a runner's live position, unless that runner has stayed outside the zone past the time allowed. It is not hidden in the app: it is not there.
- Everything about a game is deleted 6 hours after it ends, or after 24 hours unused.
- There are no accounts, adverts or tracking. Map tiles come from [OpenFreeMap](https://openfreemap.org), using OpenStreetMap data.
