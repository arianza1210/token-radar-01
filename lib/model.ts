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

/** The fit's constants, every one of them stated on the page and in the dossier. */
export const HUBER_K = 1.345; // 95% of a normal's mass, the textbook Huber cut
export const HUBER_ROUNDS = 3;
export const RIDGE = 1e-6; // a ridge this small only keeps a near-singular solve solvable
export const WALK_TRAIN_SHARE = 0.7;
export const KEEP_MARGIN = 0.005; // a term must cut the walk-forward miss by 0.5% to be kept
export const ODDS_FOLDS = 10;
export const ODDS_STEPS = 2000;
export const ODDS_LR = 0.9;
export const ODDS_L2 = 0.001;
export const ODDS_KEEP_MARGIN = 0.002; // a term must cut the 10-fold Brier by 0.2% to be kept
export const UNKNOWN_AGE_DAYS = 240; // the age a protocol without a first day is given
export const EARLY_ROWS = 180;
export const LIVE_ROWS = 24;
export const MODEL_VERSION = 'radar-3';

const DAY_MS = 86_400_000;
const round = (n: number, d: number): number => Math.round(n * 10 ** d) / 10 ** d;
const finite = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const dot = (a: number[], b: number[]): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
};
const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The nine business families the fit groups DefiLlama's categories into; Other is the catch-all. */
export const FAMILIES = ['Dex', 'Lending', 'CDP', 'Yield', 'Perps', 'LRT/LST', 'Bridge', 'Chain', 'Other'] as const;
export type Family = (typeof FAMILIES)[number];

/** The one mapping the model states about a name: a DefiLlama category to one family. Nothing is special-cased per protocol. */
const FAMILY_OF: Record<string, Family> = {
  Dexs: 'Dex',
  Lending: 'Lending',
  'Collateral Management': 'Lending',
  'Collateral Markets': 'Lending',
  'CDP Manager': 'Lending',
  CDP: 'CDP',
  Yield: 'Yield',
  'Yield Aggregator': 'Yield',
  'Basis Trading': 'Yield',
  'Onchain Capital Allocator': 'Yield',
  'Risk Curators': 'Yield',
  'Leveraged Farming': 'Yield',
  'Governance Incentives': 'Yield',
  Indexes: 'Yield',
  Farm: 'Yield',
  Derivatives: 'Perps',
  Perps: 'Perps',
  Options: 'Perps',
  'Options Vault': 'Perps',
  Synthetics: 'Perps',
  'Liquid Staking': 'LRT/LST',
  'Liquid Restaking': 'LRT/LST',
  Restaking: 'LRT/LST',
  'Restaked BTC': 'LRT/LST',
  'Staking Pool': 'LRT/LST',
  'Anchor BTC': 'LRT/LST',
  Bridge: 'Bridge',
  'Canonical Bridge': 'Bridge',
  'Cross Chain Bridge': 'Bridge',
  Chain: 'Chain',
};

export function familyOf(category: string | null): Family {
  return category !== null && FAMILY_OF[category] !== undefined ? FAMILY_OF[category]! : 'Other';
}

/** The candidate terms, in the order the selection tries them. The size curve is the base every step starts from. */
export type TermKey = 'growth' | 'age' | 'chains' | 'family';
export const TERM_ORDER: TermKey[] = ['growth', 'age', 'chains', 'family'];
export const TERM_LABEL: Record<TermKey, string> = {
  growth: '7-day TVL change',
  age: 'log age since first tracked',
  chains: 'log chains carried',
  family: 'business family',
};

interface Raw {
  x1: number;
  growth: number;
  age: number;
  chains: number;
  family: Family;
}

function rawOf(p: Protocol, asOf: string): Raw {
  const age = ageDays(asOf, p.listed_at) ?? UNKNOWN_AGE_DAYS;
  return {
    x1: Math.log10(Math.max(1, p.tvl_usd)),
    growth: finite(p.change_7d, 0),
    age: Math.log10(Math.max(0, age) + 1),
    chains: Math.log10(Math.max(1, p.chains.length)),
    family: familyOf(p.category),
  };
}

interface Std {
  mean: number;
  sd: number;
}

function stdOf(xs: number[]): Std {
  const mean = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1);
  return { mean, sd: Math.sqrt(variance) || 1 };
}

const zOf = (x: number, s: Std): number => (x - s.mean) / s.sd;

/** The features as given to a fit: the terms, the standardisation, the family that serves as base, and the matrix. */
interface Design {
  terms: TermKey[];
  base: Family;
  scale: { x1: Std; growth: Std; age: Std; chains: Std };
  X: number[][];
}

function designRow(raw: Raw, terms: TermKey[], scale: Design['scale'], base: Family): number[] {
  const row = [1, zOf(raw.x1, scale.x1)];
  for (const t of terms) {
    if (t === 'growth') row.push(zOf(raw.growth, scale.growth));
    else if (t === 'age') row.push(zOf(raw.age, scale.age));
    else if (t === 'chains') row.push(zOf(raw.chains, scale.chains));
    else for (const f of FAMILIES) if (f !== base) row.push(raw.family === f ? 1 : 0);
  }
  return row;
}

/** The largest family in the fit set is the reference level; ties go to the order FAMILIES lists them. */
function baseFamily(raws: Raw[]): Family {
  const counts = new Map<Family, number>();
  for (const r of raws) counts.set(r.family, (counts.get(r.family) ?? 0) + 1);
  let best: Family = 'Other';
  let n = -1;
  for (const f of FAMILIES) {
    const c = counts.get(f) ?? 0;
    if (c > n) {
      best = f;
      n = c;
    }
  }
  return best;
}

function prepare(samples: Raw[], terms: TermKey[]): Design {
  const scale = {
    x1: stdOf(samples.map((r) => r.x1)),
    growth: stdOf(samples.map((r) => r.growth)),
    age: stdOf(samples.map((r) => r.age)),
    chains: stdOf(samples.map((r) => r.chains)),
  };
  const base = baseFamily(samples);
  return { terms, base, scale, X: samples.map((r) => designRow(r, terms, scale, base)) };
}

/** Gauss-Jordan with partial pivoting; the ridge keeps a thin family column solvable. */
function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[pivot]![c]!)) pivot = r;
    if (Math.abs(M[pivot]![c]!) < 1e-12) continue;
    const tmp = M[c]!;
    M[c] = M[pivot]!;
    M[pivot] = tmp;
    const pv = M[c]![c]!;
    for (let k = c; k <= n; k++) M[c]![k]! /= pv;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]!;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r]![k]! -= f * M[c]![k]!;
    }
  }
  return M.map((row) => row[n]!);
}

/** Weighted least squares: (X'WX + ridge I) beta = X'Wy. */
function weightedLeastSquares(X: number[][], y: number[], w: number[]): number[] {
  const p = X[0]!.length;
  const A: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    const wi = w[i]!;
    const row = X[i]!;
    for (let j = 0; j < p; j++) {
      b[j]! += wi * row[j]! * y[i]!;
      for (let k = 0; k <= j; k++) A[j]![k]! += wi * row[j]! * row[k]!;
    }
  }
  for (let j = 0; j < p; j++) {
    for (let k = 0; k < j; k++) A[k]![j] = A[j]![k]!;
    A[j]![j]! += RIDGE;
  }
  return solve(A, b);
}

/** Least squares with Huber weights: one plain fit, then HUBER_ROUNDS reweightings that stop outliers from dominating. */
function huberFit(X: number[][], y: number[]): number[] {
  let w = y.map(() => 1);
  let beta = weightedLeastSquares(X, y, w);
  for (let r = 0; r < HUBER_ROUNDS; r++) {
    const res = y.map((yi, i) => yi - dot(X[i]!, beta));
    const scale = Math.max(1e-9, 1.4826 * median(res.map(Math.abs)));
    const cut = HUBER_K * scale;
    w = res.map((e) => (Math.abs(e) <= cut ? 1 : cut / Math.abs(e)));
    beta = weightedLeastSquares(X, y, w);
  }
  return beta;
}

/** A fitted curve: log10(mcap/TVL) = beta0 + beta1 z(log10 TVL) + the kept terms, each standardised on its fit set. */
export interface Curve {
  terms: TermKey[];
  base: Family;
  scale: Design['scale'];
  beta: number[];
}

export function fitCurve(raws: Raw[], y: number[], terms: TermKey[]): Curve {
  const d = prepare(raws, terms);
  return { terms, base: d.base, scale: d.scale, beta: huberFit(d.X, y) };
}

export function predictY(curve: Curve, raw: Raw): number {
  return dot(designRow(raw, curve.terms, curve.scale, curve.base), curve.beta);
}

/** What the curve says a dollar of this protocol's TVL is worth in token, as a multiple of TVL. */
export function curveMultiple(curve: Curve, raw: Raw): number {
  return 10 ** predictY(curve, raw);
}

/** The live protocols the curve is fitted on: a market cap above zero and a TVL above zero. */
export interface Sample {
  p: Protocol;
  y: number;
  raw: Raw;
}

export function liveSamples(snapshot: Snapshot): Sample[] {
  return snapshot.protocols
    .filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0)
    .map((p) => ({ p, y: Math.log10(p.mcap_usd! / p.tvl_usd), raw: rawOf(p, snapshot.as_of) }));
}

/** Every protocol, with whether its record carries a token: the odds model's target. */
export interface OddsSample {
  p: Protocol;
  y: 0 | 1;
  raw: Raw;
}

export function allSamples(snapshot: Snapshot): OddsSample[] {
  return snapshot.protocols.map((p) => ({ p, y: (p.mcap_usd === null ? 0 : 1) as 0 | 1, raw: rawOf(p, snapshot.as_of) }));
}

/** Leave-one-out RMSE of y, in log10 units: every protocol predicted by a curve fitted without it. */
export function looRmse(samples: Sample[], terms: TermKey[]): number {
  const raws = samples.map((s) => s.raw);
  const ys = samples.map((s) => s.y);
  let ss = 0;
  let n = 0;
  for (let i = 0; i < samples.length; i++) {
    const keep = raws.filter((_, j) => j !== i);
    const keepY = ys.filter((_, j) => j !== i);
    if (keep.length < 12) continue;
    const curve = fitCurve(keep, keepY, terms);
    const err = predictY(curve, raws[i]!) - ys[i]!;
    ss += err * err;
    n += 1;
  }
  return n === 0 ? Number.NaN : Math.sqrt(ss / n);
}

/** Fit on the earlier 70% by first-tracked day, score the later 30%: the walk-forward check. */
export function walkForward(samples: Sample[], terms: TermKey[]): { train: number; test: number; miss: number; mae: number } {
  const ordered = samples
    .slice()
    .sort((a, b) => (a.p.listed_at ?? '9999-12-31').localeCompare(b.p.listed_at ?? '9999-12-31') || (a.p.slug < b.p.slug ? -1 : 1));
  const train = Math.floor(ordered.length * WALK_TRAIN_SHARE);
  const head = ordered.slice(0, train);
  const tail = ordered.slice(train);
  if (head.length < 12 || tail.length === 0) return { train: head.length, test: tail.length, miss: Number.NaN, mae: Number.NaN };
  const curve = fitCurve(head.map((s) => s.raw), head.map((s) => s.y), terms);
  const misses = tail.map((s) => 10 ** Math.abs(predictY(curve, s.raw) - s.y));
  const abs = tail.map((s) => Math.abs(predictY(curve, s.raw) - s.y));
  return { train: head.length, test: tail.length, miss: median(misses), mae: median(abs) };
}

/** One row of a term-selection table, as the page prints it. */
export interface TermRow {
  key: string;
  label: string;
  loo_rmse: number;
  wf_miss: number;
  kept: boolean;
}

export interface FamilyCoef {
  name: Family;
  n: number;
  coef: number | null;
  base: boolean;
}

export interface ValueModel {
  live: number;
  rows: TermRow[];
  kept: TermKey[];
  kept_labels: string[];
  kept_count: number;
  candidate_count: number;
  loo_rmse: number;
  walk_forward: { train: number; test: number; miss: number };
  out_of_sample_miss: number;
  size: { a: number; b: number };
  terms: { key: string; label: string; coef: number }[];
  family: FamilyCoef[];
  base_family: Family;
  curve: Curve;
}

/** Which column a term starts at, so the family block's coefficients can be read back out. */
function termStart(terms: TermKey[], key: TermKey): number {
  let at = 2;
  for (const t of terms) {
    if (t === key) return at;
    at += t === 'family' ? FAMILIES.length - 1 : 1;
  }
  return -1;
}

/**
 * Panel B: the size curve and the terms, selected in order against held-out error.
 *
 * A candidate is refitted with the terms already kept and one more, and is accepted only when it cuts the walk-forward
 * median miss by KEEP_MARGIN and does not raise the leave-one-out RMSE.
 */
export function valueModel(snapshot: Snapshot): ValueModel {
  const samples = liveSamples(snapshot);
  const raws = samples.map((s) => s.raw);
  const ys = samples.map((s) => s.y);
  const rows: TermRow[] = [];
  let kept: TermKey[] = [];
  let loo = looRmse(samples, kept);
  let wf = walkForward(samples, kept);
  rows.push({ key: 'size', label: 'size curve (log10 TVL)', loo_rmse: round(loo, 4), wf_miss: round(wf.miss, 2), kept: true });
  for (const term of TERM_ORDER) {
    const trial = [...kept, term];
    const trialLoo = looRmse(samples, trial);
    const trialWf = walkForward(samples, trial);
    const accept = trialWf.miss <= wf.miss * (1 - KEEP_MARGIN) && trialLoo <= loo + 1e-9;
    rows.push({ key: term, label: TERM_LABEL[term], loo_rmse: round(trialLoo, 4), wf_miss: round(trialWf.miss, 2), kept: accept });
    if (accept) {
      kept = trial;
      loo = trialLoo;
      wf = trialWf;
    }
  }
  const curve = fitCurve(raws, ys, kept);
  const liveCount = new Map<Family, number>();
  for (const raw of raws) liveCount.set(raw.family, (liveCount.get(raw.family) ?? 0) + 1);
  const famAt = termStart(kept, 'family');
  const baseIdx = FAMILIES.indexOf(curve.base);
  const family: FamilyCoef[] = FAMILIES.map((f, i) => ({
    name: f,
    n: liveCount.get(f) ?? 0,
    coef: famAt < 0 ? null : f === curve.base ? 0 : round(curve.beta[famAt + (i < baseIdx ? i : i - 1)] ?? 0, 3),
    base: f === curve.base,
  }));
  const sizeA = curve.beta[0]! - curve.beta[1]! * curve.scale.x1.mean / curve.scale.x1.sd;
  const sizeB = curve.beta[1]! / curve.scale.x1.sd;
  const terms = kept.map((t) => ({ key: t, label: TERM_LABEL[t], coef: round(curve.beta[termStart(kept, t)] ?? 0, 3) }));
  return {
    live: samples.length,
    rows,
    kept,
    kept_labels: kept.map((t) => TERM_LABEL[t]),
    kept_count: kept.length,
    candidate_count: TERM_ORDER.length,
    loo_rmse: round(loo, 4),
    walk_forward: { train: wf.train, test: wf.test, miss: round(wf.miss, 2) },
    out_of_sample_miss: round(wf.miss, 2),
    size: { a: round(sizeA, 4), b: round(sizeB, 4) },
    terms,
    family,
    base_family: curve.base,
    curve,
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

/**
 * Panel D: the odds a protocol's record carries a token, as a logistic curve on the same standardised terms, checked by
 * ten-fold cross-validation on Brier score and AUC.
 */
export interface OddsTermRow {
  key: string;
  label: string;
  brier: number;
  auc: number;
  kept: boolean;
}

export interface LogitCurve {
  terms: TermKey[];
  base: Family;
  scale: Design['scale'];
  beta: number[];
}

export interface OddsModel {
  n: number;
  positives: number;
  base_rate: number;
  rows: OddsTermRow[];
  kept: TermKey[];
  kept_labels: string[];
  kept_count: number;
  candidate_count: number;
  brier: number;
  auc: number;
  folds: number;
  steps: number;
  learning_rate: number;
  l2: number;
  curve: LogitCurve;
}

/** Full-batch gradient descent on the mean log-loss, with a small L2 and a deterministic stopping rule. */
function fitLogit(X: number[][], y: number[]): number[] {
  const p = X[0]!.length;
  const beta = new Array<number>(p).fill(0);
  const n = X.length;
  for (let step = 0; step < ODDS_STEPS; step++) {
    const g = new Array<number>(p).fill(0);
    for (let i = 0; i < n; i++) {
      const e = sigmoid(dot(X[i]!, beta)) - y[i]!;
      const row = X[i]!;
      for (let j = 0; j < p; j++) g[j]! += e * row[j]!;
    }
    let largest = 0;
    for (let j = 0; j < p; j++) {
      const grad = g[j]! / n;
      largest = Math.max(largest, Math.abs(grad));
      beta[j]! -= ODDS_LR * grad + (j === 0 ? 0 : ODDS_L2 * beta[j]!);
    }
    if (largest < 1e-7) break;
  }
  return beta;
}

/** Mann-Whitney AUC, with average ranks so tied scores count half. */
export function aucOf(y: number[], score: number[]): number {
  const n = y.length;
  const order = y.map((_, i) => i).sort((a, b) => score[a]! - score[b]! || a - b);
  const ranks = new Array<number>(n).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && score[order[j + 1]!] === score[order[i]!]) j += 1;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[order[k]!] = rank;
    i = j + 1;
  }
  let pos = 0;
  let neg = 0;
  let sum = 0;
  for (let k = 0; k < n; k++) {
    if (y[k] === 1) {
      pos += 1;
      sum += ranks[k]!;
    } else neg += 1;
  }
  if (pos === 0 || neg === 0) return 0.5;
  return (sum - (pos * (pos + 1)) / 2) / (pos * neg);
}

/** The ten-fold out-of-fold probabilities: each fold's model never sees the fold it scores. */
function cvOdds(samples: OddsSample[], terms: TermKey[]): { brier: number; auc: number; probs: number[] } {
  const probs = new Array<number>(samples.length).fill(0);
  for (let f = 0; f < ODDS_FOLDS; f++) {
    const train = samples.filter((_, i) => i % ODDS_FOLDS !== f);
    const test = samples.map((_, i) => i).filter((i) => i % ODDS_FOLDS === f);
    if (train.length < 12 || test.length === 0) continue;
    const d = prepare(train.map((s) => s.raw), terms);
    const beta = fitLogit(d.X, train.map((s) => s.y as number));
    for (const i of test) probs[i] = sigmoid(dot(designRow(samples[i]!.raw, d.terms, d.scale, d.base), beta));
  }
  const y = samples.map((s) => s.y as number);
  const brier = y.reduce((acc, yi, i) => acc + (probs[i]! - yi) ** 2, 0) / Math.max(1, y.length);
  return { brier, auc: aucOf(y, probs), probs };
}

export function oddsModel(snapshot: Snapshot): OddsModel {
  const samples = allSamples(snapshot);
  const rows: OddsTermRow[] = [];
  let kept: TermKey[] = [];
  let cv = cvOdds(samples, kept);
  rows.push({ key: 'size', label: 'size (log10 TVL)', brier: round(cv.brier, 4), auc: round(cv.auc, 3), kept: true });
  for (const term of TERM_ORDER) {
    const trial = [...kept, term];
    const next = cvOdds(samples, trial);
    const accept = next.brier <= cv.brier * (1 - ODDS_KEEP_MARGIN) && next.auc >= cv.auc - 1e-9;
    rows.push({ key: term, label: TERM_LABEL[term], brier: round(next.brier, 4), auc: round(next.auc, 3), kept: accept });
    if (accept) {
      kept = trial;
      cv = next;
    }
  }
  const d = prepare(samples.map((s) => s.raw), kept);
  const positives = samples.filter((s) => s.y === 1).length;
  return {
    n: samples.length,
    positives,
    base_rate: round(positives / Math.max(1, samples.length), 4),
    rows,
    kept,
    kept_labels: kept.map((t) => TERM_LABEL[t]),
    kept_count: kept.length,
    candidate_count: TERM_ORDER.length,
    brier: round(cv.brier, 4),
    auc: round(cv.auc, 3),
    folds: ODDS_FOLDS,
    steps: ODDS_STEPS,
    learning_rate: ODDS_LR,
    l2: ODDS_L2,
    curve: { terms: d.terms, base: d.base, scale: d.scale, beta: fitLogit(d.X, samples.map((s) => s.y as number)) },
  };
}

/** The probability the fitted odds model gives one protocol. */
export function oddsFor(model: OddsModel, raw: Raw): number {
  const c = model.curve;
  return sigmoid(dot(designRow(raw, c.terms, c.scale, c.base), c.beta));
}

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

export function economics(p: Protocol, implied: number, odds: number): Economics {
  const capital = 10_000; // one reference position for every row, so the verdict compares opportunities, not protocol size
  const allocation = 8; // per cent of the launched token's value a points season usually hands to users
  const ratio = implied / Math.max(1, p.tvl_usd);
  const expected = capital * (odds * (allocation / 100) * ratio);
  const hours = p.category === 'Dexs' || p.category === 'Derivatives' ? 3 : p.category === 'Lending' ? 1 : 0.6;
  const gas = 6;
  const net = (expected - gas) / Math.max(0.2, hours);
  const verdict: Economics['verdict'] = 'watch';
  const pct = Math.round(odds * 1000) / 10;
  return {
    capital_usd: capital,
    odds_pct: pct,
    allocation_pct: allocation,
    expected_usd: Math.round(expected),
    gas_month_usd: gas,
    hours_month: hours,
    net_per_hour_usd: Math.round(net * 10) / 10,
    verdict,
    line: `$${capital.toLocaleString('en-US')} of capital at ${pct}% odds from the fitted odds model, a ${allocation}% user allocation and a ${ratio.toFixed(2)}× TVL multiple pays $${Math.round(expected)} if the token lands; ${hours} hours a month and $${gas} of gas leave $${Math.round(net * 10) / 10} an hour of work.`,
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
  model: {
    version: string;
    multiple: number;
    yhat: number;
    size: { a: number; b: number; x1: number };
    terms: { key: string; label: string; multiplier: number; shift: number }[];
    odds: number;
  };
  farm_steps: string[];
}

export interface Board {
  rows: Row[];
  watchlist_size: number;
  early_size: number;
  live_size: number;
  farm_count: number;
  value: ValueModel;
  odds: OddsModel;
}

const byTvl = (a: Protocol, b: Protocol): number => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** One scored board candidate: the curve's yhat, its terms, the odds, the money and the band. */
interface Scored {
  p: Protocol;
  raw: Raw;
  yhat: number;
  multiple: number;
  implied: number;
  ageDays: number | null;
  growthPct: number;
  terms: { key: string; label: string; multiplier: number; shift: number }[];
  size: { a: number; b: number };
  odds: number;
  eco: Economics;
  band: Band;
}

/** A term's contribution: the sum of its column times its coefficients, in log10 of the multiple. */
export function termShifts(curve: Curve, raw: Raw): { key: TermKey; label: string; shift: number; multiplier: number }[] {
  const row = designRow(raw, curve.terms, curve.scale, curve.base);
  return curve.terms.map((t) => {
    const at = termStart(curve.terms, t);
    const dim = t === 'family' ? FAMILIES.length - 1 : 1;
    let shift = 0;
    for (let k = 0; k < dim; k++) shift += (row[at + k] ?? 0) * (curve.beta[at + k] ?? 0);
    return { key: t, label: TERM_LABEL[t], shift: round(shift, 4), multiplier: round(10 ** shift, 3) };
  });
}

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

  const value = valueModel(snapshot);
  const oddsModelFit = oddsModel(snapshot);
  const curve = value.curve;
  const scored: Scored[] = [...chosen.values()].map((p) => {
    const raw = rawOf(p, snapshot.as_of);
    const yhat = predictY(curve, raw);
    const multiple = 10 ** yhat;
    const implied = Math.max(1, Math.round(p.tvl_usd * multiple));
    const odds = oddsFor(oddsModelFit, raw);
    const eco = economics(p, implied, odds);
    const band = priceBand(snapshot, p);
    const age = ageDays(snapshot.as_of, p.listed_at);
    return {
      p,
      raw,
      yhat,
      multiple,
      implied,
      ageDays: age,
      growthPct: round(finite(p.change_7d, 0), 2),
      terms: termShifts(curve, raw),
      size: value.size,
      odds,
      eco,
      band,
    };
  });
  // The verdict is the money, not the rank: $150 an hour of work is worth it, under $40 is not.
  for (const row of scored) {
    row.eco.verdict = row.eco.net_per_hour_usd >= 150 ? 'farm it' : row.eco.net_per_hour_usd >= 40 ? 'watch' : 'skip';
  }
  scored.sort((x, y) => y.implied - x.implied || (x.p.slug < y.p.slug ? -1 : x.p.slug > y.p.slug ? 1 : 0));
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
    age_days: s.ageDays,
    implied_value_usd: s.implied,
    implied_low_usd: Math.max(1, Math.round(s.p.tvl_usd * s.band.low)),
    implied_high_usd: Math.max(1, Math.round(s.p.tvl_usd * s.band.high)),
    odds_pct: s.eco.odds_pct,
    odds_basis: `${s.eco.odds_pct}% from the fitted odds model, against a base rate of ${Math.round(oddsModelFit.base_rate * 1000) / 10}% over ${oddsModelFit.n} protocols`,
    verdict: s.eco.verdict,
    net_per_hour_usd: s.eco.net_per_hour_usd,
    farm_line: s.eco.line,
    why: whySentence(s.p, s, i + 1),
    model: {
      version: MODEL_VERSION,
      multiple: round(s.multiple, 4),
      yhat: round(s.yhat, 4),
      size: { a: value.size.a, b: value.size.b, x1: round(s.raw.x1, 3) },
      terms: s.terms,
      odds: round(s.odds, 4),
    },
    farm_steps: farmSteps(s.p, s),
  }));
  const live = snapshot.protocols.filter((p) => !recordsNoToken(p)).sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0)).slice(0, LIVE_ROWS);
  return { rows, watchlist_size: watchlistSize, early_size: early.length, live_size: live.length, farm_count: rows.filter((r) => r.verdict === 'farm it').length, value, odds: oddsModelFit };
}

/** The three figures the farm plan and the row sentence share, so neither can drift from the model. */
export interface FarmFacts {
  ageDays: number | null;
  growthPct: number;
  implied: number;
}

/** One sentence that says why this row sits where it does, from the same figures the model used. */
function whySentence(p: Protocol, s: Scored, rank: number): string {
  const growth = p.change_7d === null ? 'no seven-day figure' : `${p.change_7d > 0 ? 'a ' + p.change_7d.toFixed(1) + ' per cent rise' : p.change_7d < 0 ? 'a ' + Math.abs(p.change_7d).toFixed(1) + ' per cent fall' : 'a flat week'}`;
  const age = s.ageDays === null ? 'no first day on record' : `${s.ageDays} days tracked without a token`;
  const family = familyOf(p.category);
  const kept = s.terms.length === 0 ? 'no further term earned its place' : s.terms.map((t) => `${t.label} at ${t.multiplier.toFixed(2)}×`).join(', ');
  return `Rank ${rank}: $${Math.round(p.tvl_usd).toLocaleString('en-US')} of TVL, which the fitted size curve prices at ${s.multiple.toFixed(2)}× (log10 multiple = ${s.size.a.toFixed(3)} + ${s.size.b.toFixed(3)}·log10 TVL, ${family} family), ${growth}, ${age}; with ${kept}, the implied value lands at $${Math.round(s.implied).toLocaleString('en-US')}.`;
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
export function farmSteps(p: Protocol, b: FarmFacts): string[] {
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
  watchlist_covered: number;
  board_size: number;
  early_size: number;
  farm_count: number;
  live_size: number;
  protocol_count: number;
  value: Omit<ValueModel, 'curve'>;
  odds: Omit<OddsModel, 'curve'>;
  accounting: Accounting;
  coverage: Coverage;
  constants: Record<string, number>;
  rows: unknown[];
  live: unknown[];
}

/** The model summaries the page prints: everything but the coefficient vectors themselves. */
function valueSummary(model: ValueModel): Omit<ValueModel, 'curve'> {
  const { curve: _curve, ...rest } = model;
  return rest;
}

function oddsSummary(model: OddsModel): Omit<OddsModel, 'curve'> {
  const { curve: _curve, ...rest } = model;
  return rest;
}

export function dataScript(board: Board, snapshot: Snapshot): string {
  const covered = new Set(board.rows.map((r) => r.slug));
  const data: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    watchlist_size: board.watchlist_size,
    watchlist_covered: snapshot.watchlist.filter((s) => covered.has(s)).length,
    board_size: board.rows.length,
    early_size: board.early_size,
    farm_count: board.farm_count,
    live_size: board.live_size,
    protocol_count: snapshot.protocols.length,
    value: valueSummary(board.value),
    odds: oddsSummary(board.odds),
    accounting: accounting(snapshot, board),
    coverage: rangeCoverage(snapshot),
    constants: {
      huber_k: HUBER_K,
      huber_rounds: HUBER_ROUNDS,
      ridge: RIDGE,
      walk_train_share: WALK_TRAIN_SHARE,
      keep_margin: KEEP_MARGIN,
      odds_folds: ODDS_FOLDS,
      odds_steps: ODDS_STEPS,
      odds_learning_rate: ODDS_LR,
      odds_l2: ODDS_L2,
      odds_keep_margin: ODDS_KEEP_MARGIN,
      unknown_age_days: UNKNOWN_AGE_DAYS,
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
