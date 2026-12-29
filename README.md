[![make.fun](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/l3300127770-creator/lantern-rink-curling/rank.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/l3300127770-creator/lantern-rink-curling/reward.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)

# Lantern Rink Curling

A lantern-lit mountain rink at dusk, two teams of granite, and one very
determined opponent: AI Skip Maren. Lantern Rink Curling is a complete
browser curling match — 4 ends, 8 stones per team per end, hammer
advantage to whoever lost the last end — with sweeping (watch the brush
trail polish the ice ahead of your stone), Q/E curl control to bend the
line, takeouts and guards, and a running scoring table after every end.
Draw to the button, freeze on her shot stone, or peel her guard away —
Maren reads the house and answers in kind.

## How to play

Open `game/index.html` in any modern browser — no build step, no network,
everything is self-contained.

- **Aim** — move the mouse to set your line.
- **Power** — hold to charge the delivery, release to throw.
- **Curl** — `Q` / `E` to add left or right rotation before release.
- **Sweep** — hold `Space` or the mouse button while the stone travels
  to carry it farther and straighter.
- **Help** — `H` toggles the help overlay.
- **Pause** — `P`.
- **Mute** — `M`.
- **Restart** — `R` starts a fresh match.

## Scoring

Only the team with the stone closest to the button scores in an end —
one point for each of its stones sitting closer than the opponent's best.
Blank ends keep the hammer where it is; otherwise the hammer passes to
the team that was scored on. After 4 ends, the higher total wins.

## Reading the ice

- A guard in front of the house is only useful if something hides behind
  it — Maren will happily peel an orphan guard.
- Sweeping buys distance and holds the line; it cannot rescue a stone
  thrown with the wrong curl, so set `Q`/`E` before you charge power.
- With hammer in the last end, a blank is a weapon: clear the house and
  keep last rock rather than settling for one.

## What's in this repo

- `game/index.html` — the whole game, playable offline in a browser.
- `main.ts` — make.fun entry point that hands the game in.
- `vendor/` — bundled make.fun runtime helper.
- `screenshots/` — captures from the running game.
- `LICENSE` — MIT.
