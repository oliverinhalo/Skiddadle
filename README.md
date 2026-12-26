# Skiddadle

**[Play now](https://skiddadle.jacobelilevy.workers.dev)** · **[Download for Android](https://github.com/oliverinhalo/Skiddadle/releases/latest/download/skiddadle.apk)** · [All downloads](https://github.com/oliverinhalo/Skiddadle/releases/latest)

Real-world hide and seek on a live map. One person starts a game and shares a five-letter code. Friends join from any phone, the host draws the zone, and the hunt is on.

![Home, a hunter's map, a runner's compass at night, talking to everyone, and results](docs/screens.png)

- **Runners** see the hunters live, and try to outlast the clock.
- **Hunters** get a frozen snapshot of every runner at each ping, and nothing in between.
- **The zone** is a circle or any shape you tap out, and it keeps shrinking. The host sees how small it will get, drawn to size on the map. Stay outside too long and hunters see you live.
- **Catching** is confirmed with a four-digit code on the runner's screen, so there are no arguments.
- **Power-ups**: ghost (skip a ping), decoy (fake one), scan (ping everyone now).
- **Supply drops** land in the zone during the game. The first player there gets a power-up, and the other side is told it has gone.
- **Buzzes and sounds** let you play without looking: one buzz when somebody is near (150 m), two when they are close (70 m), three when they are right there (30 m), and others for pings, the zone edge and catches. iPhones cannot buzz from a web page.
- **Voice** reads the hunt out loud, such as "Hunter, 70 metres, behind you". Turn it on in the menu, and use earphones if you are hiding. It works on iPhones too.
- **Hold to talk.** Hunters talk to hunters and runners to runners, live, like a walkie-talkie. A separate button reaches everyone: the host has it, and anyone else can ask the host for it.
- **Messages** go to the same people as the two talk buttons, for when you have to keep quiet. **Team calls** send a ready-made one, and holding a finger on the map marks a spot for your side.
- **Compass** turns the map with you and points to the nearest player, the zone or an objective.
- **Outside the app**, the Android app shrinks to a small floating map when you leave it, and the game counts down on the lock screen. The iPhone app does the same on the lock screen and in the Dynamic Island.
- **Pocket screen** turns the phone black with just the clock and the nearest player, so nothing is pressed by accident.
- **Pause and help**: the host can pause everything. Anyone playing can hold **Hold if you need help** in the menu, which stops the game and shows everyone where they are.
- **Rounds**: play again with the same code and points add up: 3 for getting away, 1 for each catch and 1 for each objective. Random hunters are picked from whoever has hunted least.
- **Afterwards**, watch the whole game replay on the map, jump to the first catch or the closest shave, and share a poster of the chase with no streets or place names on it.
- **Your record** adds up your games, catches and distance, and tells you when you beat your own best. It is kept only on your phone, and you can clear it.

The host can change the game length, number of hunters (or leave it on automatic), ping interval, head start, number of shrinks, final size, penalties, who sees whom, and what happens to caught runners.

Three options change the game:

- **Objectives.** Spots appear in the zone. A runner takes one by standing on it for 15 seconds. The runners win as soon as they have them all, and lose if the clock runs out first.
- **Compass only.** Hunters never see a runner on the map. Each ping gives them just the direction and rough distance to the nearest one.
- **Rescue.** Caught runners wait where they were caught. A friend sets one free by standing next to them for 10 seconds, and then nobody can catch them for 20. The hunters win once everyone is caught at the same time.

To try it alone, choose **Play against bots** and tap the map to walk.

## Run it on your computer

You need [Node.js 24](https://nodejs.org) or later.

```sh
npm install
npm run dev
```

Open http://localhost:5173. Browsers only share location with `localhost` or `https` pages, so to test on real phones, put it online.

## Set it up once

After this, every change that reaches the `main` branch is tested, put online and shown to everyone by itself.

1. **Make a free [Cloudflare account](https://dash.cloudflare.com/sign-up).** Open **Workers & Pages** once, so Cloudflare gives you a `workers.dev` address.
2. **Make a token.** Go to [API Tokens](https://dash.cloudflare.com/profile/api-tokens), choose **Create Token**, then the **Edit Cloudflare Workers** template. Pick your account, choose **All zones**, create it and copy it.
3. **Give it to GitHub.** In this repository, open **Settings > Secrets and variables > Actions**, choose **New repository secret**, name it `CLOUDFLARE_API_TOKEN` and paste the token.
4. **Run it.** Open **Actions > Ship > Run workflow**. Your address is on the summary page when it finishes.

Two optional extras, in the same place:

| Name | Kind | What it does |
|---|---|---|
| `ANDROID_KEY` | Secret | Signs the Android app, so that new versions install over old ones and join links open in the app. It is a base64 PKCS12 key with the alias and password `skiddadle`, and its SHA-256 fingerprint belongs in `public/.well-known/assetlinks.json` |
| `SERVER_URL` | Variable | Your own domain, such as `https://play.example.com`, once you have added it to the Worker in Cloudflare |

If your token can reach more than one Cloudflare account, also add the secret `CLOUDFLARE_ACCOUNT_ID`.

## What updates by itself

| | How it updates |
|---|---|
| Website | Goes live a few minutes after a change reaches `main`. Open pages move to the new version when nobody is mid-game |
| Android and iPhone apps | They show the live website, so they change with it |
| The Android app itself | When its own code changes, such as a new icon or permission, it fetches the new version from **Releases** and puts it in place. It asks for permission once. On Android 12 and later it then does this quietly, after you put the app away and never during a game |
| The iPhone app itself | Apple does not let apps outside the App Store replace themselves, so install a new `.ipa` by hand when the app itself changes |
| Downloads | Every update adds a numbered version under **Releases**, with the Android and iPhone builds |

If a test fails, nothing is published and the old version stays up. A game in progress survives an update: players reconnect and carry on.

## Phone apps

The website works everywhere. The apps add two things: they keep sharing your location with the screen off, and they show the game outside the app. In a browser, sharing stops when the phone locks, so the website holds the screen on during a game.

**Android.** Open the website on the phone and tap **Android app**, or send friends the file from **Releases**. Android asks before it installs an app from outside the Play Store. Google Play does not allow apps that update themselves, so take out the updater in `ShellPlugin.java` and the `REQUEST_INSTALL_PACKAGES` permission before ever putting it there.

**iPhone.** Use Safari, then **Share > Add to Home Screen**. Each release also has `skiddadle-iphone-unsigned.ipa`. Apple only lets it install once it is signed with an Apple account, which tools such as Sideloadly or AltStore can do. To build and sign it yourself, on a Mac with Xcode:

```sh
SERVER_URL=https://skiddadle.your-name.workers.dev npm run ios
```

Use `npm run android` the same way for Android Studio.

## How it fits together

| | |
|---|---|
| `src/shared` | Rules, geometry and message types used by both sides |
| `src/server/game.ts` | The whole game as plain code, with no networking. `canSeeLive` and `canSeePings` decide who sees whom |
| `src/server/index.ts` | The Cloudflare Worker, with one Durable Object per game code |
| `src/client` | The website and apps: React, with MapLibre for the map |
| `android`, `ios` | Capacitor shells that open the live website |
| `.github/workflows/ship.yml` | Tests, deploys, checks the live site, then publishes the downloads |
| `.github/workflows/apps.yml` | Builds the Android and iPhone apps |

```sh
npm test            # rules, geometry, and a real server that gets killed mid-game
npm run typecheck
npm run build && npm run e2e   # whole games in real browsers
```

## Privacy

- Locations are sent only while a game is running.
- The server never sends hunters a runner's live position, unless that runner has stayed outside the zone past the time allowed, or has asked for help. It is not hidden in the app: it is not there.
- What you say goes straight to the players it is for and is never stored. The microphone is only on while you hold the button. Messages are kept with the game, so that somebody who reconnects can read them.
- Nobody can hear or read the other side. The server decides who gets what, and asks again for every bit of sound.
- Everything about a game is deleted 6 hours after it ends, or after 24 hours unused.
- **Same as last time** and **Your zones** keep the host's last game, and the last 8 zones they played in, on their own phone. A zone goes to your server only when the host picks it.
- There are no accounts, adverts or tracking. Map tiles come from [OpenFreeMap](https://openfreemap.org), using OpenStreetMap data. If the host searches for a place, your server looks it up with [Photon](https://photon.komoot.io) or [Nominatim](https://nominatim.org), sending only the words typed and the map position rounded to about 10 km.

Someone who only has the code sees no positions, pings or routes. They need to have been in the game from the start, or be given a side by the host.
