# Design

**The ring is the game.** A magenta ring closes on a colourful map, with squares hunting discs. Everything bold goes there, and everything else stays quiet.

The values are in `src/client/ui/tokens.css`, and the shared pieces in `kit.css` and `kit.tsx`.

| | Rule | Why |
|---|---|---|
| Magenta | The zone, and being outside it. Nothing else | One meaning for each colour |
| Hunters | Orange squares, with dark text on them | White on that orange is too hard to read |
| Runners | Discs, black by day and white at night | They stand out on every part of the map |
| The map | Simple unless somebody chooses Detailed or Bold. In each, the zone stands out and the places keep off the colours of the game. Players go by the colours of the map, not of the app | A map is a matter of taste, and the game is not |
| Side | Always a shape and a word as well | Nobody should depend on colour |
| Red | Only for what cannot be undone | |
| Orange buttons | One on a screen | It is clear what comes next |
| Letters | The phone's own for reading. Archivo only for the name, the big live numbers, your side and who won | |
| Corners | A corner inside a corner is smaller by the space between them | |
| Motion | Short, and only where it explains what changed. The map never glides between two pings | A runner was not there in between |
| During a game | Actions, talk and alarms are never hidden, and the card only moves by hand | Nothing may shift under a running thumb |

## Words

Plain, short and in British spelling. Say what happens and what to do next. No jargon, no exclamation marks, and no dashes in the middle of a sentence.
