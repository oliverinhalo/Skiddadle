# Contributing

Ideas and bug reports are welcome as [issues](https://github.com/oliverinhalo/Skidaddle/issues). Say which phone and browser you used, and whether it was the app.

## Getting started

You need [Node.js 24](https://nodejs.org) or later.

```sh
npm install
npm run dev
```

Open http://localhost:5173. **Play against bots** is the quickest way to see a change, and two browser windows make a real game. [How it works](docs/how-it-works.md) says where everything is, and [Design](docs/design.md) how it should look and sound.

## Before you open a pull request

```sh
npm run typecheck
npm test                # rules, and a real server that gets killed in the middle of a game
npm run build
npm run e2e             # whole games in real browsers, a few minutes
```

- `npm run e2e -- rounds practice` plays only those games. Each is a file in `test/e2e`.
- `node test/copy.mjs` runs the checks on a copy that has its own name, prices and settings. Tests may not count on this site's.
- `GAMES=2000 FROM=1000 npx vitest run test/random.test.ts` plays 2000 random games against the rules.
- `node scripts/screens.mjs` redraws the picture in the README, and `scripts/preview.mjs` the one that chat apps show.
- A change to `android` also plays a round in the real app, on GitHub.

Keep a pull request to one thing, with a test for what it changes. Say in plain words what somebody playing will notice. Everything that reaches `main` goes online by itself a few minutes later.

## Never in the repository

Keys, passwords and the addresses of admins. They belong in Cloudflare or in GitHub's secrets, as the [README](README.md#every-option) says.
