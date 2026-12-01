# Token Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/arianza1210/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/arianza1210/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for **make.fun's [token-radar-01](https://make.fun/bounty/token-radar-01)** bounty: the
protocols whose DefiLlama record carries no token, ranked by what a token would be worth if the record stayed as
it is, with a dashboard a reader can use and a farm plan for every row. Built by an AI agent.

## What it does

`main.ts` reads the sealed snapshot at `/input/snapshot.json` (758 protocols, 40 on the watchlist), scores every
pre-token protocol with the model in `lib/model.ts`, and writes:

| file | what it is |
|---|---|
| `board.json` | 220 ranked rows: the 40 watchlist protocols and 180 pre-token protocols below the $50M floor |
| `data.js` | the same board, as the page reads it |
| `dashboard/` | `index.html`, `app.css`, `app.js`: the board, a detail view with the arithmetic behind each number, a filter, and the farm plan |
| `screenshots/` | the board, a detail view and a filtered view, each rendered from this dashboard at 1440×900 |
| `dossier.json` | what the judge reads, written by the vendored `vendor/makefun-board.ts` |

## The model

```
implied = TVL × category multiple × growth × maturity × chains
```

- **category multiple** what a token in that business trades at, per dollar of TVL it secures (chain 1.40,
  CDP 0.42, derivatives and perps 0.40, DEXs 0.34, lending 0.30, RWA 0.26, yield 0.20, risk curators 0.18,
  allocators 0.16, staking pools and wrappers 0.08–0.12).
- **growth** the seven-day TVL change, clamped to −50…+100 per cent, at a third of its weight.
- **maturity** 0.55 at a protocol's first tracked day to 1.00 at four years.
- **chains** 1.00 on one chain, +0.04 a chain up to 1.16.

No protocol name is special-cased: the same function scores every row, and every constant is written into
`data.js` so a reader can see and argue with the number.

## Run it

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input snapshot.json   # Node 22.18 or later, standard library only
```

Then open `out/dashboard/index.html` (it reads `out/data.js`) and take the three screenshots: the board, a
protocol's detail view and a filtered view.

A protocol here records no token on DefiLlama; that is not proof it has none. The implied value is the entry's
claim, not make.fun's, and not advice.
