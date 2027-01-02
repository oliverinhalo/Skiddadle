# Privacy

What the code does with what it knows about people. The [privacy policy](https://skiddadle.jacoblevy.co.uk/privacy) of the website is a page of its own, and whoever hosts another site needs theirs.

## Where you are

- Locations are only sent while a game is running.
- The server never sends hunters a runner's live position, unless that runner has stayed outside the zone past the time allowed, has asked for help, or has stayed in one place for too long in a game where the host turned that rule on. It is not hidden in the app: it is not there.
- A referee, if the host has named one, is the only one who sees everyone live. Everybody can read who that is before the game starts.
- Somebody who only has the code sees no positions, pings or routes.
- Without signal, a phone keeps where you went and sends it once the signal is back. That fills the gap in the replay and in your distance, and nobody is caught or shown to hunters by it. In a game on **Poor signal**, standing at an objective or beside a caught friend also counts afterwards.

## Bluetooth

It is only for the apps, only during a game, and only if you allow it. Hunters' phones send out a number that is new in every round and says nothing about who they are. Runners' phones only listen, so nobody can find a runner this way.

If a runner says they were not caught, whoever decides is told about how far apart the two phones were, and nobody else is.

## What you say

- The microphone is only on while you hold the button, or until you tap it again if you chose that. The sound goes straight to the players it is for, and is never stored.
- Unless the host has turned it off, the server also sends that sound to a speech model at Cloudflare, [Whisper](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/), which turns it into text. The names of who is playing go with it, so that the model knows how to write them. A few seconds at a time are held in memory for that, and then let go.
- The text is kept with the game, as messages are, so that somebody who reconnects can read it.
- Nobody can hear or read the other side. The server decides who gets what, and asks again for every bit of sound.
- The camera is only on while you scan a code. The phone reads the code itself, and no picture leaves it.

## What is kept, and for how long

| What | Where | Until |
|---|---|---|
| A live game | Server | 6 hours after it ends, or 24 hours without use. One that was planned is kept until 24 hours after its time |
| Where to reach your browser, if you tap **Notify me** in a planned game | Server, with that game | The game begins, or you leave it or turn it off |
| A saved run, with up to 300 points of each route | Server, in the accounts of those who played | They remove it, or delete their account |
| The leaderboard: the name on an account, and how many rounds, wins and points it has | Everyone | You remove the runs, or delete the account |
| Account: name, email address, password hash, passes and payments | Server | You delete the account |
| What you write under **Tell us**, with the version, the kind of phone, and your email address if you gave one | Server, for whoever runs the site | Half a year, a month after it was dealt with, or until you delete the account with that address |
| What an admin did, such as giving a pass, with their email address and that of the account | Server, for whoever runs the site | Half a year. Your address goes when you delete your account |
| An error, if the app breaks on your phone, with the version and the kind of phone. Not who you are, in which game or where | Server, for whoever runs the site | A month after it last happened |
| Visits: how many each day, from which website and on what kind of device | Server | Kept as totals, without addresses or browsers |
| Past games, with your own route | Your phone | You remove them, or after 100 games |
| The last game and the last 8 zones you hosted, and up to 8 sets of rules you saved | Your phone | You remove them |
| The map of the zone, for places without signal | Your phone | A week |
| What you did that has not been sent yet | Your phone | Ten minutes |

## Accounts

- Saving runs is on to begin with. Every player can turn it off before a game, and then appears as Anonymous, without a route, in everybody's copy.
- A code by email checks your address when you sign up. Later you sign in with your password. The server keeps neither the password nor the code, only what it needs to check them.
- **Forgot password?** answers the same whether or not an address has an account, so that nobody can find out.
- **Delete account** removes everything straight away, also from the runs that other players saved.

## Other services

There are no adverts, and nothing follows you to other sites. Maps come from [OpenFreeMap](https://openfreemap.org), with data from OpenStreetMap. When the host searches for a place, the server asks [Photon](https://photon.komoot.io) or [Nominatim](https://nominatim.org), and sends only the words typed and the position of the map, rounded to about 10 km. **Add to calendar** gives the time, the code and the host's name to the calendar on your phone, which on Android is Google's. **Directions** gives the middle of the zone to Google Maps, or to Apple Maps on an iPhone. Neither happens unless you tap it. **Notify me** in a browser goes through the notification service of whoever makes the browser, such as Google, Apple, Mozilla or Microsoft. The message is encrypted, so they cannot read it. Emails go through [Resend](https://resend.com), and payments through [SumUp](https://www.sumup.com).
