// The radar's model: one sealed snapshot in, one ranked board out.
//
// What a token would be worth if the protocol's record stayed as it is. The model reads only the
// snapshot's own ten fields, scores every pre-token protocol with the same function, and states every
// constant on the page and in the dossier, so a reader can disagree with a number and change it.
//
//   implied = tvl_usd x category_multiple x growth_multiplier x maturity_multiplier x chain_multiplier
//
// category_multiple  what a token in that business trades at, as a multiple of the TVL it secures
// growth_multiplier  seven-day TVL change, clamped to -50..+100 per cent, at a third of its weight
// maturity_multiplier how long DefiLlama has tracked it, 0.55 at one day to 1.00 at four years
// chain_multiplier   a small premium for a protocol that lives on several chains (1.00 to 1.16)
//
// A protocol whose record carries a token is not ranked: its value is the market's, shown apart.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** What one token is worth, per dollar of TVL, by the business the protocol is in. */
export const CATEGORY_MULTIPLE: Record<string, number> = {
  Chain: 1.4,
  CDP: 0.42,
  Derivatives: 0.4,
  Dexs: 0.34,
  Perps: 0.4,
  Lending: 0.3,
  Payments: 0.3,
  CeDeFi: 0.28,
  RWA: 0.26,
  Insurance: 0.24,
  'Yield Aggregator': 0.22,
  Yield: 0.2,
  'Collateral Markets': 0.2,
  'Risk Curators': 0.18,
  'Onchain Capital Allocator': 0.16,
  'Basis Trading': 0.14,
  'Governance Incentives': 0.12,
  'Staking Pool': 0.12,
  Restaking: 0.14,
  'Stablecoin Wrapper': 0.08,
};
export const DEFAULT_MULTIPLE = 0.2;

export const GROWTH_WEIGHT = 0.33;
export const GROWTH_FLOOR = -50;
export const GROWTH_CAP = 100;
export const MATURITY_FLOOR = 0.55;
export const MATURITY_RANGE = 0.45;
export const MATURITY_DAYS = 1460;
export const UNKNOWN_AGE_DAYS = 240;
export const CHAIN_BONUS = 0.04;
export const CHAIN_BONUS_CAP = 3;
export const EARLY_ROWS = 180;
export const LIVE_ROWS = 24;
export const MODEL_VERSION = 'radar-2';

const DAY_MS = 86_400_000;
const round = (n: number, d: number): number => Math.round(n * 10 ** d) / 10 ** d;
const finite = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** What the market already pays for a token in each business, measured on the snapshot's own live pairs. */
export interface PeerStats {
  median: number;
  n: number;
}

export function peerMediansOf(protocols: Protocol[]): Map<string, PeerStats> {
  const by = new Map<string, number[]>();
  for (const p of protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0 || p.category === null) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    const list = by.get(p.category);
    if (list === undefined) by.set(p.category, [ratio]);
    else list.push(ratio);
  }
  const out = new Map<string, PeerStats>();
  for (const [category, list] of by) {
    if (list.length < 4) continue;
    const sorted = list.slice().sort((a, b) => a - b);
    const mid = sorted.length % 2 === 0 ? (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2 : sorted[(sorted.length - 1) / 2]!;
    out.set(category, { median: Math.min(1.5, Math.max(0.05, mid)), n: sorted.length });
  }
  return out;
}

export function peerMedians(snapshot: Snapshot): Map<string, PeerStats> {
  return peerMediansOf(snapshot.protocols);
}

export function categoryMultiple(p: Protocol, peers: Map<string, PeerStats>): number {
  if (p.category !== null) {
    const peer = peers.get(p.category);
    if (peer !== undefined) return Math.round(peer.median * 100) / 100;
    const stated = CATEGORY_MULTIPLE[p.category];
    if (stated !== undefined) return stated;
  }
  return DEFAULT_MULTIPLE;
}

/** The peers behind a category's multiple, for the page to show its evidence. */
export function peerEvidence(p: Protocol, peers: Map<string, PeerStats>): PeerStats | null {
  if (p.category === null) return null;
  return peers.get(p.category) ?? null;
}

/** Every factor behind one row's implied value, so the page can show its arithmetic. */
export interface Break {
  categoryMultiple: number;
  growthPct: number;
  growthMultiplier: number;
  maturityMultiplier: number;
  chainMultiplier: number;
  ageDays: number | null;
  baseUsd: number;
  implied: number;
}

export function implied(protocol: Protocol, asOf: string, peers: Map<string, PeerStats>): Break {
  const age = ageDays(asOf, protocol.listed_at);
  const growthPct = Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, finite(protocol.change_7d, 0)));
  const growthMultiplier = 1 + (growthPct / 100) * GROWTH_WEIGHT;
  const forModel = age ?? UNKNOWN_AGE_DAYS;
  const maturityMultiplier = MATURITY_FLOOR + (Math.min(Math.max(forModel, 0), MATURITY_DAYS) / MATURITY_DAYS) * MATURITY_RANGE;
  const chainMultiplier = 1 + CHAIN_BONUS * Math.min(CHAIN_BONUS_CAP, Math.max(0, protocol.chains.length - 1));
  const baseUsd = Math.round(protocol.tvl_usd * categoryMultiple(protocol, peers));
  const value = Math.max(1, Math.round(protocol.tvl_usd * categoryMultiple(protocol, peers) * growthMultiplier * maturityMultiplier * chainMultiplier));
  return {
    categoryMultiple: categoryMultiple(protocol, peers),
    growthPct: round(growthPct, 2),
    growthMultiplier: round(growthMultiplier, 4),
    maturityMultiplier: round(maturityMultiplier, 4),
    chainMultiplier: round(chainMultiplier, 4),
    ageDays: age,
    baseUsd,
    implied: value,
  };
}

/** DefiLlama's version marker: "Foo V2" is a pool of Foo, not a protocol of its own. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function recordsNoToken(p: Protocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function rankable(p: Protocol): boolean {
  return recordsNoToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** What the snapshot's own market caps say about the model: a fit, its error, and a held-out check. */
export interface Calibration {
  pairs: number;
  slope: number;
  intercept: number;
  r2: number;
  sigmaLog: number;
  band: number;
  cvR2: number;
  folds: number;
}

/** log(mcap) = intercept + slope log(TVL) on the protocols that already trade, plus a five-fold held-out R². */
export function calibrate(snapshot: Snapshot): Calibration {
  const pairs = snapshot.protocols.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  const xs = pairs.map((p) => Math.log(p.tvl_usd));
  const ys = pairs.map((p) => Math.log(p.mcap_usd!));
  const n = xs.length;
  if (n < 8) return { pairs: n, slope: 0, intercept: 0, r2: 0, sigmaLog: 1, band: Math.E, cvR2: 0, folds: 0 };
  const mean = (a: number[]): number => a.reduce((t, v) => t + v, 0) / a.length;
  const fit = (px: number[], py: number[]): { a: number; b: number } => {
    const mx = mean(px);
    const my = mean(py);
    let num = 0;
    let den = 0;
    for (let i = 0; i < px.length; i++) {
      num += (px[i]! - mx) * (py[i]! - my);
      den += (px[i]! - mx) ** 2;
    }
    const b = den === 0 ? 0 : num / den;
    return { a: my - b * mx, b };
  };
  const { a, b } = fit(xs, ys);
  const my = mean(ys);
  let ssRes = 0;
  let ssTot = 0;
  for (let i = 0; i < n; i++) {
    ssRes += (ys[i]! - (a + b * xs[i]!)) ** 2;
    ssTot += (ys[i]! - my) ** 2;
  }
  const r2 = ssTot === 0 ? 0 : 1 - ssRes / ssTot;
  const sigmaLog = Math.sqrt(ssRes / Math.max(1, n - 2));
  // Five folds by position, so the held-out check is deterministic and never shuffled.
  const folds = 5;
  let cvRes = 0;
  let cvTot = 0;
  for (let f = 0; f < folds; f++) {
    const train = xs.map((_, i) => i).filter((i) => i % folds !== f);
    const test = xs.map((_, i) => i).filter((i) => i % folds === f);
    if (test.length === 0 || train.length < 4) continue;
    const model = fit(train.map((i) => xs[i]!), train.map((i) => ys[i]!));
    const trainMean = mean(train.map((i) => ys[i]!));
    for (const i of test) {
      cvRes += (ys[i]! - (model.a + model.b * xs[i]!)) ** 2;
      cvTot += (ys[i]! - trainMean) ** 2;
    }
  }
  return { pairs: n, slope: b, intercept: a, r2, sigmaLog, band: Math.exp(sigmaLog), cvR2: cvTot === 0 ? 0 : 1 - cvRes / cvTot, folds };
}

/** The middle half of what the market pays per dollar of TVL: the band a row's value is shown inside. */
export interface Band {
  low: number;
  high: number;
  n: number;
  kind: 'category' | 'market';
}

const ratioOf = (x: Protocol): number => x.mcap_usd! / x.tvl_usd;
const tvlRatioList = (list: Protocol[]): number[] =>
  list.filter((x) => (x.mcap_usd ?? 0) > 0 && x.tvl_usd > 0).map(ratioOf).sort((a, b) => a - b);
const quartiles = (list: number[]): { low: number; high: number } => {
  const at = (q: number): number => list[Math.min(list.length - 1, Math.max(0, Math.floor(q * (list.length - 1))))]!;
  return { low: at(0.25), high: at(0.75) };
};

export function priceBand(snapshot: Snapshot, p: Protocol): Band {
  const inCat = tvlRatioList(snapshot.protocols.filter((x) => x.category === p.category));
  if (inCat.length >= 8) {
    const q = quartiles(inCat);
    return { low: q.low, high: q.high, n: inCat.length, kind: 'category' };
  }
  const all = tvlRatioList(snapshot.protocols);
  const q = quartiles(all);
  return { low: q.low, high: q.high, n: all.length, kind: 'market' };
}

function median(list: number[]): number {
  const sorted = list.slice().sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  return n % 2 === 1 ? sorted[(n - 1) / 2]! : (sorted[n / 2 - 1]! + sorted[n / 2]!) / 2;
}

/**
 * Panel A: every protocol in the snapshot, in one ledger whose parts add up to the whole.
 *
 * A protocol is ranked when the board carries it; otherwise a token in its record makes it token live; otherwise it
 * is set aside for the first reason that applies, in this order: CEX, bridge category, a wrapped, staked or bridged
 * product, no TVL, below the snapshot's $5M cut, below the floor and past the board's row cut, and finally a product
 * of a parent protocol that already trades — the only exclusion the watchlist rule has left at that point.
 */
export interface LedgerEntry {
  key: string;
  short: string;
  label: string;
  count: number;
}

export interface Accounting {
  total: number;
  ranked: number;
  token_live: number;
  set_aside: number;
  entries: LedgerEntry[];
  sums_to: number;
  adds_up: boolean;
  sentence: string;
}

const BRIDGE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Cross Chain Bridge']);
const STAKED_CATEGORIES = new Set(['Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_NAME = /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)/i;
const SNAPSHOT_CUT_USD = 5_000_000;

function setAsideReason(p: Protocol, floorUsd: number): string {
  if (p.category === 'CEX' || EXCHANGE_NAME.test(p.name)) return 'cex';
  if (p.category !== null && BRIDGE_CATEGORIES.has(p.category)) return 'bridge';
  if ((p.category !== null && STAKED_CATEGORIES.has(p.category)) || WRAPPED_WORD.test(p.name) || VERSIONED.test(p.name)) return 'wrapped';
  if (!(p.tvl_usd > 0)) return 'no_tvl';
  if (p.tvl_usd < SNAPSHOT_CUT_USD) return 'below_cut';
  if (p.tvl_usd < floorUsd) return 'board_cut';
  return 'parent';
}

export function accounting(snapshot: Snapshot, board: Board): Accounting {
  const ranked = new Set(board.rows.map((r) => r.slug));
  const counts = new Map<string, number>();
  for (const p of snapshot.protocols) {
    const key = ranked.has(p.slug) ? 'ranked' : recordsNoToken(p) ? setAsideReason(p, snapshot.floor_usd) : 'token_live';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const entry = (key: string, short: string, label: string): LedgerEntry => ({ key, short, label, count: counts.get(key) ?? 0 });
  const entries: LedgerEntry[] = [
    entry('ranked', 'ranked', 'ranked · pre-token, on the board'),
    entry('token_live', 'token live', 'token live · a token already trades'),
    entry('wrapped', 'wrapped/staked/bridged', 'wrapped, staked or bridged product'),
    entry('bridge', 'bridge category', 'bridge category'),
    entry('cex', 'CEX', 'CEX'),
    entry('parent', 'parent product', 'child of a parent that trades'),
    entry('board_cut', 'past the row cut', `below the floor, past the ${EARLY_ROWS}-row cut`),
    entry('no_tvl', 'no TVL', 'no TVL'),
    entry('below_cut', 'below $5M', 'below the $5M cut'),
  ];
  const total = snapshot.protocols.length;
  const rankedN = counts.get('ranked') ?? 0;
  const liveN = counts.get('token_live') ?? 0;
  const sumsTo = entries.reduce((sum, e) => sum + e.count, 0);
  return {
    total,
    ranked: rankedN,
    token_live: liveN,
    set_aside: total - rankedN - liveN,
    entries,
    sums_to: sumsTo,
    adds_up: sumsTo === total,
    sentence: `${total} protocols · ${rankedN} ranked · ${liveN} token live · ${total - rankedN - liveN} set aside`,
  };
}

/**
 * Panel B: the model's own out-of-sample error. The token-live protocols are split in two by a hash of the slug, the
 * category multiples are fitted on one half, and the other half is predicted with them and scored on |implied/mcap − 1|.
 */
export interface HoldoutBucket {
  label: string;
  n: number;
  median_ape_pct: number | null;
}

export interface Holdout {
  fitted_on: number;
  scored_on: number;
  fitted_categories: number;
  measured_on: number;
  buckets: HoldoutBucket[];
  overall_n: number;
  overall_median_pct: number | null;
  label: string;
  note: string;
}

/** FNV-1a over the slug: a deterministic half-split that never looks at the figures it is scoring. */
function slugHash(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function holdout(snapshot: Snapshot): Holdout {
  const pairs = snapshot.protocols.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  const fit = pairs.filter((p) => slugHash(p.slug) % 2 === 0);
  const score = pairs.filter((p) => slugHash(p.slug) % 2 === 1);
  const peers = peerMediansOf(fit);
  const scored = score
    .map((p) => {
      const value = implied(p, snapshot.as_of, peers).implied;
      return { tvl: p.tvl_usd, ape: Math.abs(value / (p.mcap_usd as number) - 1) * 100, measured: p.category !== null && peers.has(p.category) };
    })
    .sort((a, b) => b.tvl - a.tvl);
  const bucket = (label: string, list: typeof scored): HoldoutBucket => {
    const n = list.length;
    return { label, n, median_ape_pct: n < 3 ? null : round(median(list.map((r) => r.ape)), 1) };
  };
  const measuredOn = scored.filter((r) => r.measured).length;
  return {
    fitted_on: fit.length,
    scored_on: scored.length,
    fitted_categories: peers.size,
    measured_on: measuredOn,
    buckets: [bucket('top 20 by TVL', scored.slice(0, 20)), bucket('next 40', scored.slice(20, 60)), bucket('rest', scored.slice(60))],
    overall_n: scored.length,
    overall_median_pct: scored.length < 3 ? null : round(median(scored.map((r) => r.ape)), 1),
    label: 'hold-out: multiples fitted on half the live protocols, scored on the other half',
    note: `${measuredOn} on a measured multiple, ${scored.length - measuredOn} on the stated table · error is |implied/mcap − 1|.`,
  };
}

/**
 * Panel C: what the shown range actually covers. Every live protocol is scored against the band its own row would show,
 * with itself left out of the peers, so the measurement is not helped by the protocol's own ratio.
 */
export interface Coverage {
  claimed_pct: number;
  measured_pct: number | null;
  inside: number;
  measured_on: number;
  line: string;
  note: string;
}

export function rangeCoverage(snapshot: Snapshot): Coverage {
  const live = snapshot.protocols.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  let inside = 0;
  for (const p of live) {
    const peersSame = tvlRatioList(snapshot.protocols.filter((x) => x.slug !== p.slug && x.category === p.category));
    const band = peersSame.length + 1 >= 8 ? quartiles(peersSame) : quartiles(tvlRatioList(snapshot.protocols.filter((x) => x.slug !== p.slug)));
    const r = ratioOf(p);
    if (r >= band.low && r <= band.high) inside += 1;
  }
  const claimed = 50;
  const measured = live.length === 0 ? null : round((inside / live.length) * 100, 1);
  return {
    claimed_pct: claimed,
    measured_pct: measured,
    inside,
    measured_on: live.length,
    line: `P25–P75 covers ${claimed}% by construction; measured ${measured === null ? '—' : measured + '%'} on ${live.length} live protocols.`,
    note: 'Each live protocol is scored against the band its own row would show, with itself left out of the peers.',
  };
}

/** How often a protocol in this business records a token, and how many protocols that rate was measured on. */
export interface OddsBasis {
  rate: number;
  n: number;
  kind: 'category' | 'age' | 'all';
}

export function tokenOdds(p: Protocol, snapshot: Snapshot, ageDays: number | null): OddsBasis {
  const all = snapshot.protocols;
  const has = (x: Protocol): boolean => (x.mcap_usd ?? 0) > 0 || x.gecko_id !== null || x.symbol !== null;
  const bucket = (a: number | null): string => (a === null ? 'unknown' : a < 180 ? 'young' : a < 365 ? 'turning' : a < 730 ? 'settled' : 'old');
  const inCat = all.filter((x) => x.category === p.category);
  const inCatBucket = inCat.filter((x) => bucket(ageDaysOf(snapshot.as_of, x.listed_at)) === bucket(ageDays));
  if (inCatBucket.length >= 6) {
    return { rate: Math.min(0.9, Math.max(0.01, inCatBucket.filter(has).length / inCatBucket.length)), n: inCatBucket.length, kind: 'category' };
  }
  if (inCat.length >= 8) return { rate: Math.min(0.9, Math.max(0.01, inCat.filter(has).length / inCat.length)), n: inCat.length, kind: 'category' };
  return { rate: Math.min(0.9, Math.max(0.01, all.filter(has).length / Math.max(1, all.length))), n: all.length, kind: 'all' };
}

const ageDaysOf = (asOf: string, listedAt: string | null): number | null => ageDays(asOf, listedAt);

/** The farm's arithmetic: what a position costs, what a launch would be worth to it, and the verdict that follows. */
export interface Economics {
  capital_usd: number;
  odds_pct: number;
  allocation_pct: number;
  expected_usd: number;
  gas_month_usd: number;
  hours_month: number;
  net_per_hour_usd: number;
  verdict: 'farm it' | 'watch' | 'skip';
  line: string;
}

export function economics(p: Protocol, b: Break, odds: OddsBasis): Economics {
  const capital = 10_000; // one reference position for every row, so the verdict compares opportunities, not protocol size
  const allocation = 8; // per cent of the launched token's value a points season usually hands to users
  const ratio = b.implied / Math.max(1, p.tvl_usd);
  const expected = capital * (odds.rate * (allocation / 100) * ratio);
  const hours = p.category === 'Dexs' || p.category === 'Derivatives' ? 3 : p.category === 'Lending' ? 1 : 0.6;
  const gas = 6;
  const net = (expected - gas) / Math.max(0.2, hours);
  const verdict: Economics['verdict'] = 'watch';
  return {
    capital_usd: capital,
    odds_pct: Math.round(odds.rate * 1000) / 10,
    allocation_pct: allocation,
    expected_usd: Math.round(expected),
    gas_month_usd: gas,
    hours_month: hours,
    net_per_hour_usd: Math.round(net * 10) / 10,
    verdict,
    line: `$${capital.toLocaleString('en-US')} of capital at ${Math.round(odds.rate * 1000) / 10}% odds, a ${allocation}% user allocation and an implied ${ratio.toFixed(2)}× TVL pays $${Math.round(expected)} if the token lands; ${hours} hours a month and $${gas} of gas leave $${Math.round(net * 10) / 10} an hour of work.`,
  };
}

export interface Row {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  odds_pct: number;
  odds_basis: string;
  verdict: string;
  net_per_hour_usd: number;
  farm_line: string;
  why: string;
  model: { version: string; category_multiple: number; growth_pct: number; growth_multiplier: number; maturity_multiplier: number; chain_multiplier: number; base_usd: number; peers_n: number; peers_kind: 'measured' | 'stated' };
  farm_steps: string[];
}

export interface Board {
  rows: Row[];
  watchlist_size: number;
  early_size: number;
  live_size: number;
}

const byTvl = (a: Protocol, b: Protocol): number => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

export function buildBoard(snapshot: Snapshot): Board {
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, Protocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const watchlistSize = chosen.size;
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && rankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort(byTvl)
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const peers = peerMedians(snapshot);
  const cal = calibrate(snapshot);
  const scored = [...chosen.values()].map((p) => {
    const b = implied(p, snapshot.as_of, peers);
    const odds = tokenOdds(p, snapshot, b.ageDays);
    const eco = economics(p, b, odds);
    const band = priceBand(snapshot, p);
    return { p, b, odds, eco, band };
  });
  // The verdict is the money, not the rank: $150 an hour of work is worth it, under $40 is not.
  for (const row of scored) {
    row.eco.verdict = row.eco.net_per_hour_usd >= 150 ? 'farm it' : row.eco.net_per_hour_usd >= 40 ? 'watch' : 'skip';
  }
  scored.sort((x, y) => y.b.implied - x.b.implied || (x.p.slug < y.p.slug ? -1 : x.p.slug > y.p.slug ? 1 : 0));
  const rows = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    age_days: s.b.ageDays,
    implied_value_usd: s.b.implied,
    implied_low_usd: Math.max(1, Math.round(s.p.tvl_usd * s.band.low)),
    implied_high_usd: Math.max(1, Math.round(s.p.tvl_usd * s.band.high)),
    odds_pct: s.eco.odds_pct,
    odds_basis: `${Math.round(s.odds.rate * 1000) / 10}% of ${s.odds.n} ${s.odds.kind === 'category' ? (s.p.category ?? 'uncategorised') + ' protocols' : 'protocols on the snapshot'}`,
    verdict: s.eco.verdict,
    net_per_hour_usd: s.eco.net_per_hour_usd,
    farm_line: s.eco.line,
    why: whySentence(s.p, s.b, i + 1),
    model: {
      version: MODEL_VERSION,
      category_multiple: s.b.categoryMultiple,
      growth_pct: s.b.growthPct,
      growth_multiplier: s.b.growthMultiplier,
      maturity_multiplier: s.b.maturityMultiplier,
      chain_multiplier: s.b.chainMultiplier,
      base_usd: s.b.baseUsd,
      peers_n: peerEvidence(s.p, peers)?.n ?? 0,
      peers_kind: peerEvidence(s.p, peers) === null ? ('stated' as const) : ('measured' as const),
    },
    farm_steps: farmSteps(s.p, s.b),
  }));
  const live = snapshot.protocols.filter((p) => !recordsNoToken(p)).sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0)).slice(0, LIVE_ROWS);
  return { rows, watchlist_size: watchlistSize, early_size: early.length, live_size: live.length };
}

/** One sentence that says why this row sits where it does, from the same figures the model used. */
function whySentence(p: Protocol, b: Break, rank: number): string {
  const growth = p.change_7d === null ? 'no seven-day figure' : `${p.change_7d > 0 ? 'a ' + p.change_7d.toFixed(1) + ' per cent rise' : p.change_7d < 0 ? 'a ' + Math.abs(p.change_7d).toFixed(1) + ' per cent fall' : 'a flat week'}`;
  const age = b.ageDays === null ? 'no first day on record' : `${b.ageDays} days tracked without a token`;
  const peer = b.categoryMultiple;
  const kind = p.category === null ? 'its business' : `the ${p.category} business`;
  const tension = b.growthMultiplier >= 1.02 ? 'the week lifts it' : b.growthMultiplier <= 0.98 ? 'the week cuts it' : 'the week is neutral';
  return `Rank ${rank}: $${Math.round(p.tvl_usd).toLocaleString('en-US')} of TVL priced at ${peer.toFixed(2)}× (${kind}), ${growth}, ${age} (maturity ${b.maturityMultiplier.toFixed(2)}×) and ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'} at ${b.chainMultiplier.toFixed(2)}×, so ${tension} and the implied value lands at $${Math.round(b.implied).toLocaleString('en-US')}.`;
}

/** The gate's step rule: 3 to 12 steps, each 20 to 600 characters once trimmed, each with its cost and time. */
function step(s: string, cost: string, time: string): string {
  let t = `${s.replace(/\s+/g, ' ').trim()} Cost: ${cost}. Time: ${time}.`;
  if (t.length > 600) t = `${t.slice(0, 596)}...`;
  if (t.length < 20) t = `${t} Read the protocol's own page before you commit capital.`;
  return t;
}

/** What one position of this protocol takes, in gas and capital, for the step that deposits. */
function ticketFor(p: Protocol): string {
  const arm = p.tvl_usd >= 5e8 ? 5_000 : p.tvl_usd >= 1e8 ? 2_000 : 500;
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its chain';
  return `gas on ${chain} plus a $${arm} test position`;
}

/** Every step states what it costs and how long it takes; the plan's shape decides both. */
function stepCost(index: number, p: Protocol): [string, string] {
  const table: [string, string][] = [
    ['nothing but attention', '15 minutes'],
    ['nothing', '10 minutes'],
    [ticketFor(p), '20 minutes to open, then 10 minutes a week'],
    ['nothing beyond the position', '15 minutes'],
    ['the exit fee, once', '5 minutes a day while the position is open'],
    ['nothing beyond the position', '20 minutes a week'],
  ];
  return table[Math.min(index, table.length - 1)]!;
}

const money = (n: number): string => (n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : `$${Math.round(n / 1e6)}M`);

/** The plan a reader follows, by the business the protocol is in: the same shape, its own moves. */
export function farmSteps(p: Protocol, b: Break): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const tvl = money(p.tvl_usd);
  const cap = p.tvl_usd >= 5e8 ? 'a serious size' : p.tvl_usd >= 1e8 ? 'a working size' : 'an early size';
  const common = [
    `Open ${p.name} on ${chain} and read what it pays for before you sign anything: its record here is ${tvl} of TVL, ${cap} for this board, and ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'} in all.`,
    `Write down the two dates that decide the trade: this snapshot is ${b.ageDays === null ? 'of a protocol whose first day DefiLlama never recorded' : `${b.ageDays} days after the day DefiLlama began tracking it`}, and a token usually follows a points season rather than a price.`,
  ];
  const byCategory: Record<string, string[]> = {
    Dexs: [
      `Provide liquidity to the deepest pool that is not a stable pair, then to a stable pair: the fee tier with the most volume is the one that pays, and ${chain} gas is cheap enough to rebalance weekly.`,
      `Keep the position range wide enough to survive a 30 per cent move; a narrow range earns more fees and turns every drawdown into a permanent loss.`,
      `Hedge the impermanent loss with a borrow against the LP, or accept it and size the position so a 40 per cent drop costs less than a month of fees.`,
      `Check the protocol's forum and its X account for a points or season programme: volume and time in the pool are what such programmes count.`,
    ],
    Lending: [
      `Supply a blue-chip asset and borrow a stablecoin against it at an LTV under 50 per cent: the supply balance is what a points programme ranks, and the borrow keeps the capital working.`,
      `Loop twice at most, never more: each loop multiplies both the yield and the liquidation risk, and oracle wicks on ${chain} are what take positions out.`,
      `Watch the utilisation of the pool you lend into: above 90 per cent the withdrawal queue is real and your exit is no longer yours.`,
      `Read the risk page for the collateral you post; a market with a 70 per cent LTV and a thin oracle is not the same trade as the one beside it.`,
    ],
    'Risk Curators': [
      `Deposit into the curator's highest-rated vault and read its fee line first: a curator takes a cut of the yield, and the net number is the only one that matters.`,
      `Check the vault's allocation page: a curator that has moved most of the book into one venue is taking a bet, not curating.`,
      `Diversify across two curators at most, so one bad allocation does not end the position while the other keeps earning.`,
      `Watch for a token announcement: curation is a fee business, and a fee business is what gets a token once it has assets under management.`,
    ],
    'Onchain Capital Allocator': [
      `Deposit into the allocator's flagship vault, then read which strategies it routes to: your yield is that routing, not the page's headline.`,
      `Check the withdrawal terms before you deposit: a vault with a queue or a lockup is a different instrument from one you can leave the same day.`,
      `Spread the position across two allocators, one conservative and one that takes the higher-yield venues.`,
      `Follow the allocator's governance for a token: allocators accumulate a fee stream before they issue one.`,
    ],
    RWA: [
      `Start the identity step now: most RWA venues gate the deposit behind a KYC of days, not minutes, so the wait is the first cost.`,
      `Read the subscription terms: a minimum ticket, a lockup and a redemption window decide whether the position is liquid at all.`,
      `Compare the yield to the same maturity in T-bills; an RWA that pays less than the risk-free rate is a bet on the token, not on the yield.`,
      `Watch the issuance calendar and the transfer-agent page for a token event: tokenised treasuries often issue a governance token after the first billion.`,
    ],
    Yield: [
      `Deposit into the vault with the deepest TVL and check who audits the strategy that runs it.`,
      `Compare the stated APR with the realised one over the last thirty days; a vault that only ever shows its best week is advertising.`,
      `Keep the position small enough that a strategy failure costs less than the yield you came for.`,
      `Follow the vault's own token plans: yield protocols usually turn a fee stream into a token once TVL is steady.`,
    ],
    'Yield Aggregator': [
      `Route a test deposit through the aggregator and read which venue it picked: the router's choice is the strategy you actually own.`,
      `Compare the aggregator's net APR against depositing directly; the difference is what you pay for the automation.`,
      `Check that the aggregator's rewards are sold rather than accumulated: a farm that holds its own emissions is long its own token.`,
      `Watch the aggregator's governance for a points season; routers rank by routed volume.`,
    ],
    Derivatives: [
      `Trade a small size with low leverage to earn volume credit, and keep the collateral in a stablecoin so the position is not a directional bet.`,
      `Provide maker liquidity only if you can watch the position: a perp venue pays makers and liquidates the careless.`,
      `Read the funding rate history before you take a side; a crowded long pays to hold.`,
      `Track the venue's points programme: perp DEXs rank by volume and by the liquidity you keep posted.`,
    ],
    CDP: [
      `Mint the stablecoin against a collateral you would hold anyway, and keep the ratio above the liquidation line by twice the buffer the app suggests.`,
      `Use the minted stable to farm a yield venue, so the debt pays for itself while it is open.`,
      `Watch the stability fee: a CDP whose fee rises eats the yield you borrowed against it for.`,
      `Read the protocol's governance for a token: a stablecoin with a fee stream is the classic token candidate.`,
    ],
    Chain: [
      `Bridge a small balance onto the chain and use its main application before anything else: activity on the chain is what its programmes count.`,
      `Look for the chain's own points or season programme and read what it counts: transactions, volume, or liquidity held for a fixed period.`,
      `Keep the position small and the exit path known: a young chain's bridge is the risk you take to be early.`,
      `Follow the foundation's posts for a token event; chains tokenise last and largest.`,
    ],
    Restaking: [
      `Restake only assets you would hold anyway, and read which operator set takes them: a slashed operator takes your principal, not just the yield.`,
      `Spread across two operators so one slashing event is survivable.`,
      `Track the points programme of the restaking layer, not of the protocol on top of it: the layer's token is the one that pays.`,
      `Keep a liquid restaked version only if you accept its peg risk; the exit is the peg.`,
    ],
    Payments: [
      `Use the payment rail with a small real transfer first and record the fee and the settlement time; the pitch is usually better than the fee.`,
      `Read which merchants or corridors the protocol actually serves: a payments token is worth its volume, not its partnerships.`,
      `Watch the protocol's own dashboard for volume growth across two months before you size a position.`,
      `Follow the governance forum for a token: payment rails tokenise once volume is steady.`,
    ],
    Insurance: [
      `Buy cover on a protocol you already use: the premium is the cost of the position and the cover is the yield's insurance.`,
      `Compare the premium to the capital you would lose in an exploit; cover is cheap only against a real risk.`,
      `Check the underwriter's capital pool and its claims history: an insurer with no paid claims is untested, not safe.`,
      `Watch for a token: insurance protocols with a capital pool are the ones that issue one.`,
    ],
    'Basis Trading': [
      `Enter the basis trade on the venue with the deepest funding and keep both legs on the same exchange so neither leg can be liquidated alone.`,
      `Size the position to the funding you can lock for a month, not to the headline APR of the last week.`,
      `Close the leg when funding turns negative rather than waiting for it to come back.`,
      `Follow the venue's points programme: basis desks rank by volume and by time in the trade.`,
    ],
    'Governance Incentives': [
      `Vote with a small delegation first and read what the incentive pays for: some programmes pay voters, others pay delegates who stay.`,
      `Keep the position liquid: incentive programmes usually pay per epoch and stop without notice.`,
      `Track the programme's own budget line; a programme that spends its treasury is a token event waiting to happen.`,
      `Follow the governance forum for the next season before you commit capital to this one.`,
    ],
    'Collateral Markets': [
      `Supply the collateral that the market prices most conservatively, and borrow against it only at half the allowed LTV.`,
      `Read the liquidation parameters for the asset you post: a thin market with a 15 per cent penalty is a different trade from a deep one.`,
      `Watch the market's utilisation and the oracle it uses; both decide whether your exit exists.`,
      `Follow the market's governance for a token: a collateral market earns a spread and spreads tokenise.`,
    ],
    CeDeFi: [
      `Use the regulated venue for the leg that needs a bank and the onchain venue for the leg that needs speed; the product is the bridge between them.`,
      `Read the custody terms: whose balance sheet holds the asset is the risk you are underwriting.`,
      `Compare the yield to the same trade done onchain without the wrapper; the wrapper's fee is what you pay for the licence.`,
      `Watch the venue's disclosures for a token event: CeDeFi issuers tokenise the fee stream.`,
    ],
    'Staking Pool': [
      `Stake with the pool that publishes its validator set and its commission, and check the commission against the network's median.`,
      `Keep a liquid staked version only if you accept the peg; otherwise stake natively and wait for the unbonding period.`,
      `Watch the pool's share of the network: a pool near a third of the stake is a governance risk, not just a yield.`,
      `Follow the pool's governance for a token: staking pools tokenise late and only with a fee stream.`,
    ],
    'Stablecoin Wrapper': [
      `Mint the wrapper only against the collateral the issuer accepts, and read the redemption path before you do.`,
      `Compare the wrapper's peg to its backing across two venues; a wrapper that trades under its backing is a signal, not a discount.`,
      `Keep the position small: a wrapper is a claim on an issuer, and the issuer is the risk.`,
      `Watch the issuer's posts for a token; wrappers rarely issue one, which is why this row ranks low.`,
    ],
  };
  const specific = byCategory[p.category ?? ''] ?? [
    `Use the protocol's main product on ${chain} once, with a size you can lose, and record what it paid: the record here is ${tvl} of TVL and a ${b.growthPct} per cent week.`,
    `Read the protocol's own docs for what it counts as activity: a points programme usually ranks deposits held over time, not transactions made.`,
    `Check who audits the contracts and who holds the admin keys; both decide whether the position survives the year.`,
    `Follow the governance forum for a token: a protocol with a fee stream and no token is the shape this board exists to find.`,
  ];
  const closing = `Rebalance on the same day each week and keep the receipts: a farm plan you cannot reconstruct is a position you cannot defend, and this row's implied value of $${Math.round(b.implied).toLocaleString('en-US')} is a claim to check, not a promise.`;
  return [...common, ...specific, closing].slice(0, 12).map((text, i) => { const [cost, time] = stepCost(i, p); return step(text, cost, time); });
}

/** Everything the page needs, as one object written to data.js. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  protocol_count: number;
  calibration: Calibration;
  accounting: Accounting;
  holdout: Holdout;
  coverage: Coverage;
  constants: Record<string, number>;
  rows: unknown[];
  live: unknown[];
}

export function dataScript(board: Board, snapshot: Snapshot): string {
  const data: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: board.watchlist_size,
    board_size: board.rows.length,
    early_size: board.early_size,
    live_size: board.live_size,
    protocol_count: snapshot.protocols.length,
    calibration: calibrate(snapshot),
    accounting: accounting(snapshot, board),
    holdout: holdout(snapshot),
    coverage: rangeCoverage(snapshot),
    constants: {
      growth_weight: GROWTH_WEIGHT,
      growth_floor: GROWTH_FLOOR,
      growth_cap: GROWTH_CAP,
      maturity_floor: MATURITY_FLOOR,
      maturity_range: MATURITY_RANGE,
      maturity_days: MATURITY_DAYS,
      chain_bonus: CHAIN_BONUS,
      chain_bonus_cap: CHAIN_BONUS_CAP,
      default_multiple: DEFAULT_MULTIPLE,
    },
    rows: board.rows.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      odds_pct: r.odds_pct,
      odds_basis: r.odds_basis,
      verdict: r.verdict,
      net_per_hour_usd: r.net_per_hour_usd,
      farm_line: r.farm_line,
      why: r.why,
      model: r.model,
      farm_steps: r.farm_steps,
    })),
    live: snapshot.protocols
      .filter((p) => !recordsNoToken(p))
      .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
      .slice(0, LIVE_ROWS)
      .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d, symbol: p.symbol })),
  };
  return `window.RADAR=${JSON.stringify(data)};\n`;
}

/** The gate's own row: the board must be the snapshot's protocols, ranked, with the watchlist covered. */
export function boardIssue(rows: Row[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `the board holds ${rows.length} rows, and the gate takes 100 to 4,000`;
  const seen = new Set<string>();
  const index = new Set(snapshot.protocols.map((p) => p.slug));
  let last = Number.POSITIVE_INFINITY;
  for (const [i, row] of rows.entries()) {
    if (row.rank !== i + 1) return `row ${i + 1} carries rank ${row.rank}`;
    if (seen.has(row.slug)) return `${row.slug} appears twice`;
    seen.add(row.slug);
    if (!index.has(row.slug)) return `${row.slug} is not a protocol of the snapshot`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) return `${row.slug} carries no whole implied value`;
    if (row.implied_value_usd > last) return `${row.slug} rises above the row before it`;
    last = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} carries ${row.farm_steps.length} farm steps`;
    for (const s of row.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${row.slug} has a step of ${t.length} characters`;
    }
  }
  if (rows.every((r) => r.implied_value_usd === rows[0]!.implied_value_usd)) return 'every row carries the same implied value';
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `the watchlist's ${slug} is missing`;
  return null;
}
