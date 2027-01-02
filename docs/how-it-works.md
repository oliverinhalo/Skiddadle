# How it works

One Cloudflare Worker serves the website and the game. Each game is a [Durable Object](https://developers.cloudflare.com/durable-objects/) with its own small database, and so are the accounts. Phones keep a WebSocket open to their game, and fall back to short requests where no line stays open. The apps are [Capacitor](https://capacitorjs.com) shells around the same website.

| | |
|---|---|
| `src/shared` | What both sides use: rules, geometry, message types, names and prices |
| `src/server/game.ts` | The whole game as plain code, without networking. `canSeeLive` and `canSeePings` decide who sees whom |
| `src/server/room.ts` | One game on Cloudflare: its connections, its clock, its storage and its sound |
| `src/server/index.ts` | The Worker: pages, and the addresses under `/api` |
| `src/server/accounts.ts` | The database of accounts, passes, payments, saved runs and visits |
| `src/server/auth.ts`, `payments.ts`, `admin.ts`, `tell.ts`, `email.ts` | Signing in, buying passes, the admin panel, what people write and what breaks on their phones, and every email |
| `src/server/allowance.ts` | How long games ran today, and how much of Cloudflare's free plan that is |
| `src/server/scribe.ts` | Turns speech into text, with Cloudflare's model |
| `src/server/push.ts` | Notifications about a planned game, for browsers whose page is closed. The server makes its own keys for them, so there is nothing to set up |
| `src/client` | The website, in React. `screens` has a file for each screen, `map` draws with MapLibre, and `ui` has the shared pieces |
| `android`, `ios`, `app-shell` | The apps |
| `test` | Rules, a real server, whole games in real browsers, and the Android app |

## Who decides

The server does. Phones send where they are and what was tapped. The server works out pings, catches and the zone, and sends each phone only what that player may know. A runner's live position never goes to a hunter's phone, unless that runner stayed outside the zone for too long, asked for help, or stayed in one place for too long where the host turned that rule on. So there is nothing in the app to dig up.

Somebody who only has the code sees no positions, pings or routes. They need to have been in the game from the start, or be given a side by the host.

## What updates by itself

Every push to `main` runs the **Ship** workflow:

1. It checks types, builds and runs the tests. If anything fails it stops there, and the old version stays up.
2. It puts the website online, and checks that the new version answers and can make a game.
3. It builds both apps and adds them to a numbered release.

The version on the home screen is the tag of the release. Open pages move to the new version when nobody is in the middle of a game. A game in progress survives an update: players reconnect and carry on.
