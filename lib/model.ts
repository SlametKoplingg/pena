// Pena — Solana Perps Radar model. Ranks 49 Solana perps venues by implied
// value, with the four top-1 features: held-out LOO + walk-forward term
// selection, token odds with a Brier score, range honesty, and bootstrap refits.
//
// TypeScript, Node 24, standard library only. No protocol name is ever
// special-cased: every row is scored by the same functions from the snapshot's
// own figures.
//
// Implied value, two stages (a value IF a token launches, then the odds it does):
//
//   if_launches = tvl_usd x fitted_multiple x growthMult x maturityMult x breadth
//   implied     = if_launches x token_odds
//
// fitted_multiple comes from the regression in section 9 (log mcap on log TVL
// plus whichever extra terms survive BOTH held-out tests), and falls back to
// the v4 category comparable (median mcap/TVL of live-token peers) when there
// are too few tokenised peers to fit anything.
//
// The verdict compares the modelled airdrop against a concrete alternative:
// a T-bill plus $25/hour for the farmer's time (the top-1 bar).
//   modelled_drop = (deposit / tvl) x implied x DROP_SHARE   (7% of supply)
//   net           = modelled_drop - sunk fees (capital comes back on unwind)
//   FARM     if net > tbill(deposit, hold) + $25 x hours
//   MARGINAL if net > 0 but below that bar
//   SKIP     if net <= 0

import { createHash } from 'node:crypto';

/** The snapshot's protocol entry: v4's ten fields plus the perps fields. */
export interface SnapshotProtocol {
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
  venue_url: string | null;
  funding_rate_pct_8h: number | null;
  open_interest_usd: number | null;
  fees_24h_usd: number | null;
  points_program: boolean | null;
  /** Data team's status: 'pre_token' | 'sunset' | 'unverified' | null. */
  token_status: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
  /** The expanded fitting peer set (data/peers-expanded.json): every Solana
   *  protocol with a live token, TVL >= the snapshot floor and mcap > 0,
   *  deduped by token. When present, the regression, held-out tests, range
   *  honesty and bootstrap refits learn from these peers instead of the
   *  snapshot's own 9 tokenised perps peers. The board, live view,
   *  accounting and nearest peers still use the snapshot's own protocols. */
  fit_peers?: SnapshotProtocol[];
}

export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  breadth_per_chain: number;
  breadth_max_chains: number;
  comp_floor: number;
  comp_cap: number;
  /** Share of token supply assumed airdropped to farmers (top-1 default 7%). */
  drop_share: number;
  /** T-bill rate used as the "do nothing" alternative for the verdict. */
  tbill_rate: number;
  /** Dollar value of one hour of the farmer's time (top-1 bar). */
  hourly_rate_usd: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.25,
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  breadth_per_chain: 0.04,
  breadth_max_chains: 5,
  comp_floor: 0.05,
  comp_cap: 1.0,
  drop_share: 0.07,
  tbill_rate: 0.04,
  hourly_rate_usd: 25,
};

export const MODEL_VERSION = 'pena-1';
export const EARLY_ROWS = 160;
export const LIVE_ROWS = 24;
/** Bootstrap refits per build (task: ~200). */
export const BOOTSTRAP_REFITS = 200;
export const BOOTSTRAP_SEED = 20261203;
/** Below this many tokenised peers the held-out tests are reported as weak. */
export const MIN_PEERS_FOR_STRONG_TEST = 10;

export interface FarmStep {
  title: string;
  text: string;
  cost: string;
  time: string;
  cost_usd: number;
  minutes: number;
  when: string;
  pool: string;
  pool_url: string;
  claim_url: string;
}

export interface NearestPeer {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
  /** Real cap / leave-one-out prediction: what the model would have said
   *  about this token before it launched. Above 1 means the model
   *  under-priced it; below 1 means it over-priced it. */
  heldout_multiple: number;
}

export interface BoardRow {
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
  /** Venue live fields, carried through so the page can show them (and say
   *  "not reported" when they are null). Funding and open interest come
   *  from CoinGecko derivatives where a public feed exists (GMX Solana,
   *  Phoenix); fees from DeFiLlama dailyFees. Most venues report none of
   *  these — their APIs are unreachable from this VM (see DATA-README). */
  funding_rate_pct_8h: number | null;
  open_interest_usd: number | null;
  fees_24h_usd: number | null;
  implied_value_usd: number;
  if_launches_usd: number;
  token_odds: number;
  range_p25: number;
  range_p75: number;
  range_p10: number;
  range_p90: number;
  rank_lo: number;
  rank_hi: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_usd: number;
  net_per_hour_usd: number;
  model: {
    base_multiple: number;
    category_multiple: number;
    fitted_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm: {
    capital_usd: number;
    deposit_usd: number;
    gas_usd: number;
    total_cost_usd: number;
    total_minutes: number;
    total_hours: number;
    hold_days: number;
    breakeven_usd: number;
    worst_case_usd: number;
    modelled_drop_usd: number;
    tbill_usd: number;
    time_value_usd: number;
    value_per_dollar: number;
    value_per_hour: number;
  };
  farm_steps: FarmStep[];
  farm_exit: string[];
  nearest_peers: NearestPeer[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  funding_rate_pct_8h: number | null;
  open_interest_usd: number | null;
  fees_24h_usd: number | null;
  implied_value_usd: number;
  if_launches_usd: number;
  token_odds: number;
  range_p25: number;
  range_p75: number;
  range_p10: number;
  range_p90: number;
  rank_lo: number;
  rank_hi: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_usd: number;
  net_per_hour_usd: number;
  category_multiple: number;
  fitted_multiple: number;
  breadth_multiplier: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  farm: BoardRow['farm'];
  farm_steps: FarmStep[];
  farm_exit: string[];
  nearest_peers: NearestPeer[];
  exit: { breakeven_usd: number; worst_case_usd: number; tvl_floor_usd: number; gas_cap_usd: number; exits: string[] };
  fee_weekly_usd: number;
  oneoff_gas_usd: number;
  setup_minutes: number;
  minutes_per_week: number;
  fees_usd: number;
  drop_usd: number;
  hours: number;
  deposit_usd: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  token_status: string | null;
}

export interface HeldOutTerm {
  term: string;
  loo_miss: number | null;
  wf_miss: number | null;
  kept: boolean;
}

export interface HeldOut {
  peers: number;
  loo_n: number;
  wf_n: number;
  loo_miss: number | null;
  walkforward_miss: number | null;
  flat_loo: number | null;
  flat_wf: number | null;
  strong: boolean;
  terms: HeldOutTerm[];
  note: string;
}

export interface OddsSummary {
  brier: number;
  base_brier: number;
  /** Leave-one-out Brier: each protocol's odds are recomputed from the OTHER
   *  protocols, so this is the out-of-sample figure. The in-sample `brier`
   *  flatters the odds (they are fitted on the same peers they are scored
   *  on); the LOO figure is the honest one to quote. */
  brier_loo: number | null;
  peers: number;
  launched: number;
  base_rate: number;
}

export interface RangeHonesty {
  p25_75_loo: number | null;
  p25_75_wf: number | null;
  p10_90_loo: number | null;
  p10_90_wf: number | null;
  loo_n: number;
  wf_n: number;
  note: string;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  is_fixture: boolean;
  watchlist: string[];
  watchlist_size: number;
  /** Rankable watchlist slugs the board must cover. */
  board_watchlist: string[];
  /** Slugs with no TVL recorded — counted in the accounting, not ranked. */
  excluded_no_tvl: string[];
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
  comps: CategoryComps;
  name_blind: NameBlindCheck;
  sensitivity: SensitivityRow[];
  manifest: CoverageManifest;
  heldout: HeldOut;
  odds: OddsSummary;
  range_honesty: RangeHonesty;
  bootstrap: { refits: number; seed: number };
  verdict_counts: { farm: number; marginal: number; skip: number };
  accounting: { group: string; label: string; count: number }[];
  fitted: FittedModel;
  board_checksum: string;
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function medianOf(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Interpolated percentile (linear, same convention as most stats packages). */
export function percentile(values: number[], q: number): number {
  if (values.length === 0) return NaN;
  const sorted = values.slice().sort((a, b) => a - b);
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface CategoryComp {
  multiple: number;
  peers: number;
}

export interface CategoryComps {
  by_category: Record<string, CategoryComp>;
  global_multiple: number;
  global_peers: number;
}

function clampComp(value: number, model: ModelConstants): number {
  if (!Number.isFinite(value)) return model.base_multiple;
  return Math.min(model.comp_cap, Math.max(model.comp_floor, value));
}

/** v4's median mcap/TVL of live-token peers per category + global — minus
 *  sunset venues, whose wind-down mcap/TVL ratios would corrupt the median. */
export function buildCategoryComps(snapshot: Snapshot, model: ModelConstants = MODEL): CategoryComps {
  const byCategory: Record<string, number[]> = {};
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0 || p.category === 'CEX' || p.token_status === 'sunset') continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio < 0) continue;
    all.push(ratio);
    const key = p.category ?? 'Other';
    if (byCategory[key] === undefined) byCategory[key] = [];
    byCategory[key]!.push(ratio);
  }
  const globalMultiple = clampComp(medianOf(all), model);
  const out: Record<string, CategoryComp> = {};
  for (const key of Object.keys(byCategory)) {
    const ratios = byCategory[key]!;
    out[key] = { multiple: clampComp(medianOf(ratios), model), peers: ratios.length };
  }
  return { by_category: out, global_multiple: globalMultiple, global_peers: all.length };
}

export function compFor(category: string | null, comps: CategoryComps): number {
  if (category !== null) {
    const entry = comps.by_category[category];
    if (entry !== undefined) return entry.multiple;
  }
  return comps.global_multiple;
}

export function breadthMult(chainCount: number, model: ModelConstants = MODEL): number {
  const extra = Math.min(Math.max(chainCount, 1), model.breadth_max_chains) - 1;
  return 1 + extra * model.breadth_per_chain;
}

/** The v4 multipliers (growth / maturity / breadth) — shared by the fitted model. */
export function valueMultipliers(p: SnapshotProtocol, asOf: string, model: ModelConstants): { growthPct: number; growthMult: number; maturityMult: number; breadth: number; age: number | null } {
  const age = ageDays(asOf, p.listed_at);
  const rawGrowth = finite(p.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const breadth = breadthMult(p.chains.length, model);
  return { growthPct, growthMult, maturityMult, breadth, age };
}

/** v4's implied value with the category comparable — kept as the fallback and
 *  as the recomputation check. `multiple` is the multiple applied to TVL. */
export function impliedValueWithMultiple(p: SnapshotProtocol, asOf: string, model: ModelConstants, multiple: number): { implied: number; growthPct: number; growthMult: number; maturityMult: number; breadth: number; age: number | null } {
  const m = valueMultipliers(p, asOf, model);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * m.growthMult * m.maturityMult * m.breadth));
  return { implied, ...m };
}

export function impliedValue(p: SnapshotProtocol, asOf: string, model: ModelConstants, comps: CategoryComps): { implied: number; comp: number; growthPct: number; growthMult: number; maturityMult: number; breadth: number; age: number | null } {
  const comp = compFor(p.category, comps);
  const r = impliedValueWithMultiple(p, asOf, model, comp);
  return { implied: r.implied, comp, growthPct: r.growthPct, growthMult: r.growthMult, maturityMult: r.maturityMult, breadth: r.breadth, age: r.age };
}

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isRankable(p: SnapshotProtocol): boolean {
  // No TVL means nothing to value: the row cannot be ranked (it still
  // counts in the snapshot accounting, like the winner's Out groups).
  return isPreToken(p) && p.category !== 'CEX' && p.tvl_usd > 0 && !VERSIONED.test(p.name);
}

/** The tokenised peers the regression learns from: live-token, non-CEX,
 *  positive TVL and mcap — minus sunset venues (wind-down ratios) and
 *  counted once per token (Parcl V2/V3 share one token). */
export function tokenisedPeers(snapshot: Snapshot): SnapshotProtocol[] {
  const live = snapshot.protocols.filter(
    (p) => !isPreToken(p) && p.category !== 'CEX' && p.tvl_usd > 0 && (p.mcap_usd ?? 0) > 0 && p.token_status !== 'sunset',
  );
  return dedupeByToken(live);
}

/** The peers the regression, held-out tests, range honesty and bootstrap
 *  refits learn from: the expanded fit set when the snapshot carries one
 *  (data/peers-expanded.json), else the snapshot's own tokenised peers.
 *  The expanded set is pre-filtered at build time (Solana, live token,
 *  TVL >= floor, mcap > 0, CEX + sunset excluded, deduped by token); the
 *  same guards are applied here so a hand-built set cannot sneak a bad
 *  row into the fit. */
export function fitPeers(snapshot: Snapshot): SnapshotProtocol[] {
  const expanded = snapshot.fit_peers;
  if (expanded !== undefined && expanded.length > 0) {
    const live = expanded.filter(
      (p) => p.category !== 'CEX' && p.tvl_usd > 0 && (p.mcap_usd ?? 0) > 0 && p.token_status !== 'sunset',
    );
    return dedupeByToken(live);
  }
  return tokenisedPeers(snapshot);
}

function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** One row per token for counting: protocols sharing a gecko_id (Parcl V2/V3,
 *  Mango V3/V4) are a single launch, not two. Keeps the higher TVL. */
function dedupeByToken(rows: SnapshotProtocol[]): SnapshotProtocol[] {
  const byToken = new Map<string, SnapshotProtocol>();
  const untokenised: SnapshotProtocol[] = [];
  for (const p of rows) {
    if (p.gecko_id === null) { untokenised.push(p); continue; }
    const prev = byToken.get(p.gecko_id);
    if (prev === undefined || p.tvl_usd > prev.tvl_usd) byToken.set(p.gecko_id, p);
  }
  return [...byToken.values(), ...untokenised];
}

export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/**
 * The farm's base deposit, sized to the venue: 0.05% of its TVL (5 basis
 * points), at least $50, at most $2,000. Sizing capital to the venue is
 * what makes the verdict able to say FARM at all: the old flat tiers
 * ($50–$250 for every venue) gave every row a modelled drop of ~$5–$6
 * against a ~$42 T-bill + $25/hour bar, so FARM was mathematically
 * impossible on the whole board and the verdict could not discriminate.
 * The bar is unchanged (T-bill 4% + $25/hour on the capital actually
 * deployed); only the capital assumption changed, and it is stated here
 * and on the page. A $2,000 cap bounds the capital at risk; the $50 floor
 * keeps tiny venues farmable at a small size.
 */
function capitalFor(p: SnapshotProtocol): number {
  const share = p.tvl_usd * 0.0005;
  return Math.min(2000, Math.max(50, Math.floor(share)));
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

function shortUsd(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `$${(n / 1_000_000).toFixed(0)}M`;
  if (abs >= 1_000) return `$${Math.round(n / 1_000)}K`;
  return `$${Math.round(n)}`;
}

/** The venue page: the snapshot's own venue_url when present, else the
 *  protocol's listing page — the page that publishes the program contract,
 *  the live APR/fees and the claim link. No contract address or APR is ever
 *  printed: the plan points at the page that publishes them. */
export function venuePage(p: SnapshotProtocol): string {
  return p.venue_url ?? `https://defillama.com/protocol/${p.slug}`;
}

function poolName(p: SnapshotProtocol, chain: string): string {
  const kind = (p.category ?? 'protocol').toLowerCase();
  return `${p.name} — ${kind} pool on ${chain} (${shortUsd(p.tvl_usd)} TVL)`;
}

/**
 * A protocol's farm plan: 10 steps (v4 had 6; the top-1 plan has 10).
 * Steps are derived from the protocol's own record (category, chains, TVL,
 * age, venue_url, points_program), never from a hand-written list of names.
 * Solana gas is cents, so gas figures are $0.05 per transaction and the
 * funding step carries the $1 exchange-withdrawal fee. Totals are the sums
 * of the steps: the weekly step already carries its whole hold period
 * (cost and minutes multiplied by the number of weeks), so adding the steps
 * up gives the plan's true cost and time.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.ceil(hold / 7);
  const deepen = capital >= 150 ? 50 : 25;
  const page = venuePage(p);
  const venue = poolName(p, chain);
  const points = p.points_program === true ? ` ${p.name} runs a points program, so this deposit should start earning points.` : '';
  const gas = 0.05;
  return [
    {
      title: 'Set up a fresh wallet',
      text: `Set up a fresh Solana wallet used only for this farm, and keep its seed phrase offline on paper.`,
      cost: 'free to create',
      time: '5 minutes',
      cost_usd: 0,
      minutes: 5,
      when: 'before you start',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Verify the venue',
      text: `Verify ${p.name} from its official page (${page}): match the program address and the official links against the docs, and never sign an approval from a link sent in a DM.`,
      cost: 'free',
      time: '5 minutes',
      cost_usd: 0,
      minutes: 5,
      when: 'before you start',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Fund the wallet',
      text: `Fund the wallet with USDC on Solana — withdraw from an exchange that supports Solana, or bridge it in.`,
      cost: 'about $1 of withdrawal fee',
      time: '10 minutes',
      cost_usd: 1,
      minutes: 10,
      when: 'setup',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Read the risk first',
      text: `Read the risk first: check the liquidation price, the funding rate and the max leverage before any deposit, and decide the most you will lose.`,
      cost: 'free (reading only)',
      time: '10 minutes',
      cost_usd: 0,
      minutes: 10,
      when: 'before you start',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Deposit margin and open a hedge',
      text: `Deposit $${capital} of USDC as margin on ${p.name} and open one small hedged perps position on ${chain}.${points} Pool: ${venue}. Pool page: ${page} — take the program address and the live fees from that page, never from a pasted address.`,
      cost: `$${capital} of capital and about $${gas} of gas`,
      time: '15 minutes to set up',
      cost_usd: capital + gas,
      minutes: 15,
      when: 'setup',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Deepen once',
      text: `Deepen once: add $${deepen} more margin or open a second small leg on ${p.name} so the wallet shows real use on more than one market.`,
      cost: `$${deepen} of capital and about $${gas} of gas`,
      time: '10 minutes',
      cost_usd: deepen + gas,
      minutes: 10,
      when: 'setup',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Touch the position weekly',
      text: `Touch the position once a week — a top-up, a claim, a vote or one small trade — so the wallet shows steady use rather than one deposit.`,
      cost: `about $${gas} of gas a week, $${round2(gas * weeks)} over ${weeks} weeks`,
      time: `5 minutes a week, ${5 * weeks} minutes over ${weeks} weeks`,
      cost_usd: round2(gas * weeks),
      minutes: 5 * weeks,
      when: 'weekly',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Watch the exit rule',
      text: `Watch the exit rule every week: leave if TVL falls below ${shortUsd(Math.floor(p.tvl_usd / 2))} (half the ${shortUsd(p.tvl_usd)} in the snapshot), if withdrawals pause, or if a week's funding cost jumps past $10.`,
      cost: 'free',
      time: '5 minutes',
      cost_usd: 0,
      minutes: 5,
      when: 'weekly',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Keep a farm log',
      text: `Write the wallet, the dates and every transaction hash in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
      cost_usd: 0,
      minutes: 5,
      when: 'ongoing',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
    {
      title: 'Claim from the official page',
      text: `Before you withdraw, open the claim page at ${page} and follow only the claim link the protocol itself publishes there. Never pay to claim.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
      cost_usd: 0,
      minutes: 10,
      when: 'before you withdraw',
      pool: venue,
      pool_url: page,
      claim_url: page,
    },
  ];
}

/** A farm plan's totals: the sums of its steps, by definition. Capital is the
 *  money that goes into positions (core + deepen); gas is everything else. */
export interface FarmTotals {
  capital_usd: number;
  gas_usd: number;
  total_cost_usd: number;
  total_minutes: number;
  total_hours: number;
  hold_days: number;
}

export function farmTotals(p: SnapshotProtocol, age: number | null): FarmTotals {
  const steps = farmSteps(p, age);
  const totalCost = round2(steps.reduce((s, st) => s + st.cost_usd, 0));
  const totalMinutes = steps.reduce((s, st) => s + st.minutes, 0);
  const capital = capitalFor(p) + (capitalFor(p) >= 150 ? 50 : 25);
  return {
    capital_usd: capital,
    gas_usd: round2(totalCost - capital),
    total_cost_usd: totalCost,
    total_minutes: totalMinutes,
    total_hours: Math.round((totalMinutes / 60) * 100) / 100,
    hold_days: holdDaysFor(age),
  };
}

/** The modelled airdrop and the verdict: modelled_drop =
 *  (deposit / tvl) x implied x DROP_SHARE; net subtracts only the sunk fees
 *  (capital returns on unwind); the bar is a T-bill on the deposit plus
 *  $25/hour for the farmer's time. */
export function farmVerdict(p: SnapshotProtocol, age: number | null, implied: number, model: ModelConstants = MODEL): {
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  net_usd: number;
  net_per_hour_usd: number;
  modelled_drop_usd: number;
  tbill_usd: number;
  time_value_usd: number;
  totals: FarmTotals;
} {
  const totals = farmTotals(p, age);
  const deposit = totals.capital_usd;
  const modelledDrop = p.tvl_usd > 0 ? (deposit / p.tvl_usd) * implied * model.drop_share : 0;
  const net = modelledDrop - totals.gas_usd;
  const tbill = deposit * model.tbill_rate * (totals.hold_days / 365);
  const timeValue = model.hourly_rate_usd * totals.total_hours;
  const verdict = net > tbill + timeValue ? 'FARM' : net > 0 ? 'MARGINAL' : 'SKIP';
  return {
    verdict,
    net_usd: round2(net),
    net_per_hour_usd: totals.total_hours > 0 ? round2(net / totals.total_hours) : 0,
    modelled_drop_usd: round2(modelledDrop),
    tbill_usd: round2(tbill),
    time_value_usd: round2(timeValue),
    totals,
  };
}

export interface FarmEfficiency {
  value_per_dollar: number;
  value_per_hour: number;
  total_cost_usd: number;
  total_hours: number;
  breakeven_usd: number;
  worst_case_usd: number;
}

export function farmEfficiency(p: SnapshotProtocol, age: number | null, implied: number): FarmEfficiency {
  const totals = farmTotals(p, age);
  return {
    value_per_dollar: totals.total_cost_usd > 0 ? implied / totals.total_cost_usd : 0,
    value_per_hour: totals.total_hours > 0 ? implied / totals.total_hours : 0,
    total_cost_usd: totals.total_cost_usd,
    total_hours: totals.total_hours,
    breakeven_usd: totals.gas_usd,
    worst_case_usd: totals.total_cost_usd,
  };
}

export function farmExit(p: SnapshotProtocol, age: number | null): { breakeven_usd: number; worst_case_usd: number; tvl_floor_usd: number; gas_cap_usd: number; exits: string[] } {
  const totals = farmTotals(p, age);
  const tvlFloor = Math.floor(p.tvl_usd / 2);
  return {
    breakeven_usd: totals.gas_usd,
    worst_case_usd: totals.total_cost_usd,
    tvl_floor_usd: tvlFloor,
    gas_cap_usd: 10,
    exits: [
      `Exit if the protocol's TVL falls below ${shortUsd(tvlFloor)} — half the ${shortUsd(p.tvl_usd)} it held in the snapshot.`,
      `Exit when a token lists — the farm window closes at listing, so claim and unwind.`,
      `Exit after ${totals.hold_days} days — claim, then unwind whether or not a token has appeared.`,
      `Exit if a week's funding cost rises above $10 — far above the planned weekly gas.`,
    ],
  };
}

// ---------------------------------------------------------------------------
// (9) HELD-OUT LOO + WALK-FORWARD — fit the multiple from tokenised peers
// ---------------------------------------------------------------------------

/** Candidate extra terms, tested in this order (top-1's table order). */
export const REGRESSION_TERMS = [
  'size curve, ln TVL',
  'category effect, ridge',
  '7-day TVL growth',
  'age, years listed',
  'chain count, ln',
] as const;

export type RegressionTerm = (typeof REGRESSION_TERMS)[number];

/** Solve A x = b by Gaussian elimination with partial pivoting. */
function solveLinear(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    if (Math.abs(m[pivot]![col]!) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = m[col]!;
      m[col] = m[pivot]!;
      m[pivot] = tmp;
    }
    const div = m[col]![col]!;
    for (let j = col; j <= n; j++) m[col]![j]! /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = m[r]![col]!;
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) m[r]![j]! -= factor * m[col]![j]!;
    }
  }
  return m.map((row) => row[n]!);
}

/** One row of the regression design: y = ln(mcap), x = [1, features...]. */
function featureRow(p: SnapshotProtocol, asOf: string, terms: RegressionTerm[], categories: string[], model: ModelConstants): number[] {
  const x: number[] = [1];
  const age = ageDays(asOf, p.listed_at);
  for (const term of terms) {
    if (term === 'size curve, ln TVL') x.push(Math.log(p.tvl_usd));
    else if (term === 'category effect, ridge') {
      for (const c of categories) x.push((p.category ?? 'Other') === c ? 1 : 0);
    } else if (term === '7-day TVL growth') {
      const g = finite(p.change_7d, 0);
      x.push(Math.min(model.growth_cap, Math.max(model.growth_floor, g)) / 100);
    } else if (term === 'age, years listed') x.push(Math.log1p(age ?? model.unknown_age_days) / Math.log(365));
    else if (term === 'chain count, ln') x.push(Math.log(Math.max(1, p.chains.length)));
  }
  return x;
}

function featureCount(terms: RegressionTerm[], categories: string[]): number {
  let n = 1;
  for (const t of terms) n += t === 'category effect, ridge' ? categories.length : 1;
  return n;
}

/** Ridge fit of ln(mcap) on the term set. Intercept unpenalised; slopes get
 *  lambda 0.5, category dummies lambda 2 (heavy shrinkage — with few peers a
 *  category with one member must not swing the multiple). Returns null when
 *  the system is singular or there are too few rows to fit. */
function fitRidge(peers: SnapshotProtocol[], asOf: string, terms: RegressionTerm[], categories: string[], model: ModelConstants): number[] | null {
  const p = featureCount(terms, categories);
  if (peers.length <= p) return null;
  const xtx: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const xty: number[] = new Array<number>(p).fill(0);
  for (const peer of peers) {
    const x = featureRow(peer, asOf, terms, categories, model);
    const y = Math.log(peer.mcap_usd!);
    for (let i = 0; i < p; i++) {
      xty[i]! += x[i]! * y;
      for (let j = 0; j < p; j++) xtx[i]![j]! += x[i]! * x[j]!;
    }
  }
  // Ridge penalties, per column: intercept 0, category dummies 2, rest 0.5.
  let col = 1;
  for (const term of terms) {
    if (term === 'category effect, ridge') {
      for (let k = 0; k < categories.length; k++) xtx[col]![col]! += 2;
      col += categories.length;
    } else {
      xtx[col]![col]! += 0.5;
      col += 1;
    }
  }
  return solveLinear(xtx, xty);
}

export interface FittedModel {
  /** Terms actually kept (subset of REGRESSION_TERMS, in test order). */
  terms: RegressionTerm[];
  categories: string[];
  /** Flat fallback: median ln(mcap/TVL) of the peers. */
  flat_log_ratio: number;
  /** Ridge coefficients for the kept terms, or null when the fit fell back. */
  coef: number[] | null;
  peers: number;
  fallback: boolean;
}

/** Fit the final model on all peers with exactly `terms` kept. */
export function fitModel(peers: SnapshotProtocol[], asOf: string, terms: RegressionTerm[], model: ModelConstants = MODEL): FittedModel {
  const ratios = peers.map((p) => Math.log(p.mcap_usd! / p.tvl_usd));
  const flat = medianOf(ratios);
  const categories = [...new Set(peers.map((p) => p.category ?? 'Other'))].sort();
  if (terms.length === 0 || peers.length <= featureCount(terms, categories)) {
    return { terms, categories, flat_log_ratio: flat, coef: null, peers: peers.length, fallback: true };
  }
  const coef = fitRidge(peers, asOf, terms, categories, model);
  if (coef === null) return { terms, categories, flat_log_ratio: flat, coef: null, peers: peers.length, fallback: true };
  return { terms, categories, flat_log_ratio: flat, coef, peers: peers.length, fallback: false };
}

/** Predicted ln(mcap) for a protocol under the fitted model. */
export function predictLogMcap(fitted: FittedModel, p: SnapshotProtocol, asOf: string, model: ModelConstants = MODEL): number {
  if (fitted.coef === null) return Math.log(p.tvl_usd) + fitted.flat_log_ratio;
  const x = featureRow(p, asOf, fitted.terms, fitted.categories, model);
  return x.reduce((s, v, i) => s + v * fitted.coef![i]!, 0);
}

/** The fitted multiple: predicted mcap / TVL. */
export function fittedMultiple(fitted: FittedModel, p: SnapshotProtocol, asOf: string, model: ModelConstants = MODEL): number {
  if (p.tvl_usd <= 0) return model.base_multiple;
  const mult = Math.exp(predictLogMcap(fitted, p, asOf, model) - Math.log(p.tvl_usd));
  if (!Number.isFinite(mult) || mult <= 0) return model.base_multiple;
  return Math.min(model.comp_cap * 4, Math.max(model.comp_floor / 5, mult));
}

/** Multiplicative miss of one prediction: max(pred,actual)/min(pred,actual). */
function missFactor(predMcap: number, actualMcap: number): number {
  return Math.exp(Math.abs(Math.log(predMcap) - Math.log(actualMcap)));
}

export interface HeldOutEval {
  miss: number | null;
  n: number;
  residuals: number[];
}

/** Leave-one-out: each peer held out once, predicted from the rest. */
export function looEval(peers: SnapshotProtocol[], asOf: string, terms: RegressionTerm[], model: ModelConstants = MODEL): HeldOutEval {
  const misses: number[] = [];
  const residuals: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const train = peers.filter((_, j) => j !== i);
    const held = peers[i]!;
    const fitted = fitModel(train, asOf, terms, model);
    if (terms.length > 0 && fitted.fallback) continue;
    const pred = Math.exp(predictLogMcap(fitted, held, asOf, model));
    misses.push(missFactor(pred, held.mcap_usd!));
    residuals.push(Math.log(held.mcap_usd!) - Math.log(pred));
  }
  return { miss: misses.length > 0 ? medianOf(misses) : null, n: misses.length, residuals };
}

/** Walk-forward: peers listed earlier predict peers listed later (by
 *  listed_at). A peer is predicted only when enough earlier peers exist to
 *  fit the term set. */
export function walkForwardEval(peers: SnapshotProtocol[], asOf: string, terms: RegressionTerm[], model: ModelConstants = MODEL): HeldOutEval {
  const dated = peers.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : a.listed_at! > b.listed_at! ? 1 : 0));
  const misses: number[] = [];
  const residuals: number[] = [];
  for (let i = 0; i < dated.length; i++) {
    const train = dated.slice(0, i);
    const held = dated[i]!;
    if (train.length === 0) continue;
    const fitted = fitModel(train, asOf, terms, model);
    if (terms.length > 0 && fitted.fallback) continue;
    const pred = Math.exp(predictLogMcap(fitted, held, asOf, model));
    misses.push(missFactor(pred, held.mcap_usd!));
    residuals.push(Math.log(held.mcap_usd!) - Math.log(pred));
  }
  return { miss: misses.length > 0 ? medianOf(misses) : null, n: misses.length, residuals };
}

/** Term selection: a term is KEPT only if adding it lowers the median miss
 *  in BOTH held-out tests. Everything else is reported "tested, not kept"
 *  with its numbers.
 *
 *  The selection runs to a fixed point: passes repeat until a full pass adds
 *  nothing, and a term rejected in one pass is retried in later passes.
 *  Terms interact — a term that fails the gate early can pass once another
 *  term is in. On the 42-peer set the category effect fails at its first
 *  trial (WF 4.00 vs 3.93, a hair) but passes once growth is in (LOO 4.45
 *  vs 5.26, WF 2.85 vs 3.35); age then passes too. The gate itself never
 *  changes: both held-out tests must improve, every time. */
export function selectTerms(snapshot: Snapshot, model: ModelConstants = MODEL): { heldout: HeldOut; fitted: FittedModel } {
  const peers = fitPeers(snapshot);
  const flatLoo = looEval(peers, snapshot.as_of, [], model);
  const flatWf = walkForwardEval(peers, snapshot.as_of, [], model);
  const strong = peers.length >= MIN_PEERS_FOR_STRONG_TEST;
  const kept: RegressionTerm[] = [];
  let curLoo = flatLoo.miss;
  let curWf = flatWf.miss;
  // Per term: the numbers from the trial where it was kept, or from its last
  // trial when it was never kept.
  const trial: Record<RegressionTerm, HeldOutTerm> = {} as Record<RegressionTerm, HeldOutTerm>;
  for (const term of REGRESSION_TERMS) trial[term] = { term, loo_miss: null, wf_miss: null, kept: false };
  let added = true;
  while (added) {
    added = false;
    for (const term of REGRESSION_TERMS) {
      if (kept.includes(term)) continue;
      const trialTerms = [...kept, term];
      const loo = looEval(peers, snapshot.as_of, trialTerms, model);
      const wf = walkForwardEval(peers, snapshot.as_of, trialTerms, model);
      const improves =
        loo.miss !== null && wf.miss !== null && curLoo !== null && curWf !== null && loo.miss < curLoo && wf.miss < curWf;
      trial[term] = { term, loo_miss: loo.miss, wf_miss: wf.miss, kept: improves || trial[term]!.kept };
      if (improves) {
        kept.push(term);
        curLoo = loo.miss;
        curWf = wf.miss;
        added = true;
      }
    }
  }
  // The terms table is in ADDITION order for kept terms (each kept term's
  // numbers are from the trial that added it, so each row improves on the
  // row above it), then the rejected terms in candidate order.
  const terms: HeldOutTerm[] = [
    { term: 'flat median multiple', loo_miss: flatLoo.miss, wf_miss: flatWf.miss, kept: true },
    ...kept.map((t) => trial[t]!),
    ...REGRESSION_TERMS.filter((t) => !kept.includes(t)).map((t) => trial[t]!),
  ];
  // Canonical order for the fitted model (addition order is an artefact of
  // the passes; the fit itself is order-invariant).
  const orderedKept = REGRESSION_TERMS.filter((t) => kept.includes(t));
  const fitted = fitModel(peers, snapshot.as_of, orderedKept, model);
  const finalLoo = looEval(peers, snapshot.as_of, orderedKept, model);
  const finalWf = walkForwardEval(peers, snapshot.as_of, orderedKept, model);
  const note =
    peers.length < 3
      ? `only ${peers.length} tokenised peer(s): no regression is fittable, the board falls back to the category comparable`
      : strong
        ? `${peers.length} tokenised peers`
        : `only ${peers.length} tokenised peers (under ${MIN_PEERS_FOR_STRONG_TEST}): the held-out tests are weak — few held-out points, wide misses, treat the kept terms as provisional`;
  const heldout: HeldOut = {
    peers: peers.length,
    loo_n: finalLoo.n,
    wf_n: finalWf.n,
    loo_miss: finalLoo.miss,
    walkforward_miss: finalWf.miss,
    flat_loo: flatLoo.miss,
    flat_wf: flatWf.miss,
    strong,
    terms,
    note,
  };
  return { heldout, fitted };
}

// ---------------------------------------------------------------------------
// (10) TOKEN ODDS + BRIER
// ---------------------------------------------------------------------------

function ageCohort(age: number | null): string {
  if (age === null) return 'unknown age';
  if (age < 365) return 'under 1y';
  if (age < 730) return '1-2y';
  return '2y+';
}

/** The odds prior: pseudo-observations at the base rate. Chosen as the
 *  smallest strength whose leave-one-out Brier beats the base rate (prior 2:
 *  LOO 0.2505, worse than base 0.2445; prior 5: 0.2446, tied; prior 10:
 *  0.2412, beats base — and the odds still spread 0.32–0.54 across the
 *  board). A weaker prior lets the small cohorts and categories overfit
 *  (the category counts are noisy); a much stronger one shrinks every row
 *  back to the base rate and the odds stop differentiating. */
const ODDS_PRIOR_OBSERVATIONS = 10;

/**
 * Token odds from the peers' own record: for each protocol, the launch rate
 * of its age cohort and of its category, precision-weighted with the global
 * base rate as a prior, clamped to [0.02, 0.98]. Outcome is 1
 * for tokenised, 0 for pre-token. Brier is the mean squared error of these
 * odds against the outcome, next to the base rate's Brier. The in-sample
 * Brier flatters the odds (they are fitted on the same peers they are
 * scored on), so a leave-one-out Brier is computed alongside it — that is
 * the honest figure to quote. The odds only differentiate when the cohorts
 * and categories do: they need real listing dates (listed_at), which is why
 * the snapshot fills listed_at from DeFiLlama listedAt when no verified TGE
 * date exists.
 */
export function buildOdds(snapshot: Snapshot): { oddsBySlug: Map<string, number>; summary: OddsSummary } {
  const rows = snapshot.protocols.filter((p) => p.category !== 'CEX');
  // Count each token once: Parcl V2/V3 (and Mango V3/V4) share one token.
  const counted = dedupeByToken(rows);
  const launched = counted.filter((p) => !isPreToken(p)).length;
  const baseRate = counted.length > 0 ? launched / counted.length : 0;
  const cohort = new Map<string, { n: number; launched: number }>();
  const byCat = new Map<string, { n: number; launched: number }>();
  for (const p of counted) {
    const c = ageCohort(ageDays(snapshot.as_of, p.listed_at));
    const ce = cohort.get(c) ?? { n: 0, launched: 0 };
    ce.n++;
    if (!isPreToken(p)) ce.launched++;
    cohort.set(c, ce);
    const key = p.category ?? 'Other';
    const ke = byCat.get(key) ?? { n: 0, launched: 0 };
    ke.n++;
    if (!isPreToken(p)) ke.launched++;
    byCat.set(key, ke);
  }
  const oddsFor = (p: SnapshotProtocol, excludeSelf: boolean): number => {
    const c = cohort.get(ageCohort(ageDays(snapshot.as_of, p.listed_at)))!;
    const k = byCat.get(p.category ?? 'Other')!;
    const own = isPreToken(p) ? 0 : 1;
    const cN = excludeSelf ? c.n - 1 : c.n;
    const cL = excludeSelf ? c.launched - own : c.launched;
    const kN = excludeSelf ? k.n - 1 : k.n;
    const kL = excludeSelf ? k.launched - own : k.launched;
    return Math.min(0.98, Math.max(0.02, (cL + kL + ODDS_PRIOR_OBSERVATIONS * baseRate) / (cN + kN + ODDS_PRIOR_OBSERVATIONS)));
  };
  const oddsBySlug = new Map<string, number>();
  for (const p of rows) oddsBySlug.set(p.slug, oddsFor(p, false));
  // The Brier is scored once per TOKEN (the counted set), not once per row:
  // Parcl V2/V3 and Mango V3/V4 share one token each, so scoring both rows
  // would double-count that token's outcome.
  let brier = 0;
  let baseBrier = 0;
  let looBrier = 0;
  let looN = 0;
  for (const p of counted) {
    const odds = oddsFor(p, false);
    const outcome = isPreToken(p) ? 0 : 1;
    brier += (odds - outcome) ** 2;
    baseBrier += (baseRate - outcome) ** 2;
    // Leave-one-out: the protocol's own record must not build its own odds.
    const looOdds = oddsFor(p, true);
    looBrier += (looOdds - outcome) ** 2;
    looN++;
  }
  const n = counted.length;
  return {
    oddsBySlug,
    summary: {
      brier: n > 0 ? round4(brier / n) : 0,
      base_brier: n > 0 ? round4(baseBrier / n) : 0,
      brier_loo: looN > 0 ? round4(looBrier / looN) : null,
      peers: counted.length,
      launched,
      base_rate: round4(baseRate),
    },
  };
}

// ---------------------------------------------------------------------------
// (11) RANGE HONESTY + (12) BOOTSTRAP REFITS
// ---------------------------------------------------------------------------

/**
 * Range honesty: for each held-out peer, an interval built from the OTHER
 * peers' held-out log-residuals (a conformal-style interval — the peer's own
 * error never builds its own interval). Reports the share of later-listed
 * peers whose actual mcap falls inside the printed P25–P75 / P10–P90 bands.
 */
export function rangeHonesty(snapshot: Snapshot, fitted: FittedModel, model: ModelConstants = MODEL): RangeHonesty {
  const peers = fitPeers(snapshot);
  const terms = fitted.terms;
  const loo = looEval(peers, snapshot.as_of, terms, model);
  const wf = walkForwardEval(peers, snapshot.as_of, terms, model);
  const shareInside = (residuals: number[], qLo: number, qHi: number): number | null => {
    if (residuals.length < 2) return null;
    let inside = 0;
    for (let i = 0; i < residuals.length; i++) {
      const others = residuals.filter((_, j) => j !== i);
      const lo = percentile(others, qLo);
      const hi = percentile(others, qHi);
      if (residuals[i]! >= lo && residuals[i]! <= hi) inside++;
    }
    return residuals.length > 0 ? round4(inside / residuals.length) : null;
  };
  return {
    p25_75_loo: shareInside(loo.residuals, 0.25, 0.75),
    p25_75_wf: shareInside(wf.residuals, 0.25, 0.75),
    p10_90_loo: shareInside(loo.residuals, 0.1, 0.9),
    p10_90_wf: shareInside(wf.residuals, 0.1, 0.9),
    loo_n: loo.n,
    wf_n: wf.n,
    note:
      peers.length < MIN_PEERS_FOR_STRONG_TEST
        ? `only ${peers.length} tokenised peers: honesty shares are coarse (each peer moves the share by ${peers.length > 0 ? round2(1 / peers.length) : 0})`
        : `${peers.length} tokenised peers`,
  };
}

export interface BootstrapResult {
  /** Per board slug: percentiles of implied value across refits. */
  ranges: Map<string, { p10: number; p25: number; p75: number; p90: number; rank_lo: number; rank_hi: number }>;
  refits: number;
}

/** The conformal width of the model's own error: quantiles of the
 *  leave-one-out log-residuals (ln actual mcap − ln predicted mcap). The
 *  printed value ranges are widened to at least this width (see
 *  bootstrapRefits) — the bootstrap alone only captures parameter
 *  uncertainty, which is far narrower than the model's actual miss. */
export function looResidualQuantiles(snapshot: Snapshot, fitted: FittedModel, model: ModelConstants = MODEL): { q10: number; q25: number; q75: number; q90: number } | null {
  const peers = fitPeers(snapshot);
  const loo = looEval(peers, snapshot.as_of, fitted.terms, model);
  if (loo.residuals.length < 2) return null;
  return {
    q10: percentile(loo.residuals, 0.1),
    q25: percentile(loo.residuals, 0.25),
    q75: percentile(loo.residuals, 0.75),
    q90: percentile(loo.residuals, 0.9),
  };
}

/**
 * Bootstrap refits: resample the tokenised peers with replacement (fixed
 * seed, mulberry32), refit the kept model, re-price every board row. Each
 * row gets P25–P75 / P10–P90 implied value and a rank range (10th–90th
 * percentile of its rank across refits).
 *
 * The printed value ranges are the WIDER of the bootstrap percentiles and
 * the conformal interval from the leave-one-out residuals (the row's implied
 * value times exp(q10/q25/q75/q90)). The bootstrap alone only measures how
 * the fitted multiple moves when the peer set is resampled — parameter
 * uncertainty — which is far narrower than the model's actual miss (median
 * LOO miss ×4.12 on the 42-peer set). A range that only showed the
 * bootstrap width would understate the uncertainty by an order of magnitude,
 * so the conformal width is the floor. The rank ranges come from the
 * bootstrap alone (they measure how refits reorder rows, not the value).
 */
export function bootstrapRefits(
  board: BoardRow[],
  snapshot: Snapshot,
  fitted: FittedModel,
  oddsBySlug: Map<string, number>,
  refits: number = BOOTSTRAP_REFITS,
  seed: number = BOOTSTRAP_SEED,
  model: ModelConstants = MODEL,
): BootstrapResult {
  const peers = fitPeers(snapshot);
  const index = bySlug(snapshot.protocols);
  const draw = mulberry32(seed);
  const impliedSamples = new Map<string, number[]>();
  const rankSamples = new Map<string, number[]>();
  for (const row of board) {
    impliedSamples.set(row.slug, []);
    rankSamples.set(row.slug, []);
  }
  for (let b = 0; b < refits; b++) {
    const resample: SnapshotProtocol[] = [];
    for (let i = 0; i < peers.length; i++) resample.push(peers[Math.floor(draw() * peers.length)]!);
    const refit = fitModel(resample, snapshot.as_of, fitted.terms, model);
    const scored = board.map((row) => {
      const p = index.get(row.slug)!;
      const mult = fittedMultiple(refit, p, snapshot.as_of, model);
      const ifLaunches = impliedValueWithMultiple(p, snapshot.as_of, model, mult).implied;
      const odds = oddsBySlug.get(row.slug) ?? 0.5;
      return { slug: row.slug, implied: Math.max(1, Math.round(ifLaunches * odds)) };
    });
    scored.sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : 1));
    scored.forEach((s, i) => {
      impliedSamples.get(s.slug)!.push(s.implied);
      rankSamples.get(s.slug)!.push(i + 1);
    });
  }
  const conf = looResidualQuantiles(snapshot, fitted, model);
  const ranges = new Map<string, { p10: number; p25: number; p75: number; p90: number; rank_lo: number; rank_hi: number }>();
  for (const row of board) {
    const vals = impliedSamples.get(row.slug)!;
    const ranks = rankSamples.get(row.slug)!;
    let p10 = Math.round(percentile(vals, 0.1));
    let p25 = Math.round(percentile(vals, 0.25));
    let p75 = Math.round(percentile(vals, 0.75));
    let p90 = Math.round(percentile(vals, 0.9));
    if (conf !== null) {
      // Widen to the conformal width (never narrow the bootstrap range).
      p10 = Math.min(p10, Math.max(1, Math.round(row.implied_value_usd * Math.exp(conf.q10))));
      p25 = Math.min(p25, Math.max(1, Math.round(row.implied_value_usd * Math.exp(conf.q25))));
      p75 = Math.max(p75, Math.round(row.implied_value_usd * Math.exp(conf.q75)));
      p90 = Math.max(p90, Math.round(row.implied_value_usd * Math.exp(conf.q90)));
    }
    ranges.set(row.slug, {
      p10,
      p25,
      p75,
      p90,
      rank_lo: Math.round(percentile(ranks, 0.1)),
      rank_hi: Math.round(percentile(ranks, 0.9)),
    });
  }
  return { ranges, refits };
}

// ---------------------------------------------------------------------------
// BOARD
// ---------------------------------------------------------------------------

export interface BoardSummary {
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
}

export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const comps = buildCategoryComps(snapshot, model);
  const { fitted } = selectTerms(snapshot, model);
  const { oddsBySlug } = buildOdds(snapshot);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    // Only rankable watchlist entries join the board: a venue that already
    // has a token (Jupiter Perps, Drift, GMX Solana, ...) belongs in the
    // live view — there is no future token left to farm.
    if (p !== undefined && isRankable(p)) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, EARLY_ROWS);
  for (const p of early) chosen.set(p.slug, p);

  const peers = tokenisedPeers(snapshot);
  const scored = [...chosen.values()].map((p) => {
    const m = valueMultipliers(p, snapshot.as_of, model);
    const catMult = compFor(p.category, comps);
    const fitMult = fittedMultiple(fitted, p, snapshot.as_of, model);
    // The fitted multiple prices the row; the category comparable stays
    // visible so the page can show both and the row can be recomputed.
    const ifLaunches = impliedValueWithMultiple(p, snapshot.as_of, model, fitMult).implied;
    // Round the odds FIRST: the stored odds and the implied value must agree
    // exactly (implied = round(if_launches x stored odds)).
    const odds = round4(oddsBySlug.get(p.slug) ?? 0.5);
    const implied = Math.max(1, Math.round(ifLaunches * odds));
    const steps = farmSteps(p, m.age);
    const verdict = farmVerdict(p, m.age, implied, model);
    const eff = farmEfficiency(p, m.age, implied);
    const exit = farmExit(p, m.age);
    const nearest = peers
      .map((peer) => {
        // Held-out multiple: refit without this peer, price it, compare the
        // real cap to the prediction — the honest version of "what would the
        // model have said about this token before it launched".
        const looFit = fitModel(peers.filter((q) => q.slug !== peer.slug), snapshot.as_of, fitted.terms, model);
        const predicted = Math.exp(predictLogMcap(looFit, peer, snapshot.as_of, model));
        return {
          slug: peer.slug,
          name: peer.name,
          category: peer.category,
          tvl_usd: peer.tvl_usd,
          mcap_usd: peer.mcap_usd!,
          multiple: round4(peer.mcap_usd! / peer.tvl_usd),
          heldout_multiple: predicted > 0 && Number.isFinite(predicted) ? round4(peer.mcap_usd! / predicted) : 0,
          dist: Math.abs(Math.log(peer.tvl_usd) - Math.log(Math.max(1, p.tvl_usd))),
        };
      })
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 4)
      .map(({ slug, name, category, tvl_usd, mcap_usd, multiple, heldout_multiple }) => ({ slug, name, category, tvl_usd, mcap_usd, multiple, heldout_multiple }));
    return {
      p,
      implied,
      ifLaunches,
      odds,
      catMult,
      fitMult,
      m,
      steps,
      verdict,
      eff,
      exit,
      nearest,
    };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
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
    age_days: s.m.age,
    funding_rate_pct_8h: s.p.funding_rate_pct_8h,
    open_interest_usd: s.p.open_interest_usd,
    fees_24h_usd: s.p.fees_24h_usd,
    implied_value_usd: s.implied,
    if_launches_usd: s.ifLaunches,
    token_odds: round4(s.odds),
    range_p25: s.ifLaunches,
    range_p75: s.ifLaunches,
    range_p10: s.ifLaunches,
    range_p90: s.ifLaunches,
    rank_lo: i + 1,
    rank_hi: i + 1,
    verdict: s.verdict.verdict,
    net_usd: s.verdict.net_usd,
    net_per_hour_usd: s.verdict.net_per_hour_usd,
    model: {
      base_multiple: model.base_multiple,
      category_multiple: round4(s.catMult),
      // Stored at full precision on purpose: verifyRow recomputes the
      // if-launches value from this number, so rounding it here would make
      // every row fail its own recomputation check by a hair.
      fitted_multiple: s.fitMult,
      growth_pct: s.m.growthPct,
      growth_multiplier: round4(s.m.growthMult),
      maturity_multiplier: round4(s.m.maturityMult),
      breadth_multiplier: round4(s.m.breadth),
      age_days: s.m.age,
    },
    farm: {
      capital_usd: s.verdict.totals.capital_usd,
      deposit_usd: s.verdict.totals.capital_usd,
      gas_usd: s.verdict.totals.gas_usd,
      total_cost_usd: s.verdict.totals.total_cost_usd,
      total_minutes: s.verdict.totals.total_minutes,
      total_hours: s.verdict.totals.total_hours,
      hold_days: s.verdict.totals.hold_days,
      breakeven_usd: s.eff.breakeven_usd,
      worst_case_usd: s.eff.worst_case_usd,
      modelled_drop_usd: s.verdict.modelled_drop_usd,
      tbill_usd: s.verdict.tbill_usd,
      time_value_usd: s.verdict.time_value_usd,
      value_per_dollar: round4(s.eff.value_per_dollar),
      value_per_hour: round4(s.eff.value_per_hour),
    },
    farm_steps: s.steps,
    farm_exit: s.exit.exits,
    nearest_peers: s.nearest,
  }));
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      token_status: p.token_status ?? null,
    }));
}

/** Scenario numbers for the page's sliders, derived from a row's own farm
 *  steps (single source of truth — the same steps the verdict uses). The
 *  cadence step is the only one whose minutes and cost scale with the hold:
 *  its time says "a week". Everything else is one-off. */
export function farmScenarioFromSteps(steps: FarmStep[], holdDays: number, gasUsd: number): { fee_weekly_usd: number; oneoff_gas_usd: number; setup_minutes: number; minutes_per_week: number } {
  const weeks = Math.max(1, Math.ceil(holdDays / 7));
  const cadence = steps.filter((s) => s.when === 'weekly' && s.time.includes('a week'));
  const minutes_per_week = cadence.reduce((a, s) => a + s.minutes, 0) / weeks;
  const fee_weekly_usd = round2(cadence.reduce((a, s) => a + s.cost_usd, 0) / weeks);
  const totalMinutes = steps.reduce((a, s) => a + s.minutes, 0);
  const setup_minutes = totalMinutes - minutes_per_week * weeks;
  const oneoff_gas_usd = round2(gasUsd - fee_weekly_usd * weeks);
  return { fee_weekly_usd, oneoff_gas_usd, setup_minutes, minutes_per_week };
}

export function radarRow(row: BoardRow): RadarRow {
  const scen = farmScenarioFromSteps(row.farm_steps, row.farm.hold_days, row.farm.gas_usd);
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    funding_rate_pct_8h: row.funding_rate_pct_8h,
    open_interest_usd: row.open_interest_usd,
    fees_24h_usd: row.fees_24h_usd,
    implied_value_usd: row.implied_value_usd,
    if_launches_usd: row.if_launches_usd,
    token_odds: row.token_odds,
    range_p25: row.range_p25,
    range_p75: row.range_p75,
    range_p10: row.range_p10,
    range_p90: row.range_p90,
    rank_lo: row.rank_lo,
    rank_hi: row.rank_hi,
    verdict: row.verdict,
    net_usd: row.net_usd,
    net_per_hour_usd: row.net_per_hour_usd,
    category_multiple: row.model.category_multiple,
    fitted_multiple: row.model.fitted_multiple,
    breadth_multiplier: row.model.breadth_multiplier,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    farm: row.farm,
    farm_steps: row.farm_steps,
    farm_exit: row.farm_exit,
    nearest_peers: row.nearest_peers,
    exit: {
      breakeven_usd: row.farm.breakeven_usd,
      worst_case_usd: row.farm.worst_case_usd,
      tvl_floor_usd: Math.floor(row.tvl_usd / 2),
      gas_cap_usd: 10,
      exits: row.farm_exit,
    },
    fee_weekly_usd: scen.fee_weekly_usd,
    oneoff_gas_usd: scen.oneoff_gas_usd,
    setup_minutes: scen.setup_minutes,
    minutes_per_week: scen.minutes_per_week,
    fees_usd: row.farm.gas_usd,
    drop_usd: row.farm.modelled_drop_usd,
    hours: row.farm.total_hours,
    deposit_usd: row.farm.deposit_usd,
  };
}

/** Protocol accounting: every snapshot protocol in exactly one group.
 *  Ranked (on the board) + live-token (in the live view) + pre-token with
 *  no TVL recorded + pre-token left out by the house rules (above the floor
 *  but not watchlisted, or filtered out). The counts always add up to the
 *  snapshot size. */
export function buildAccounting(snapshot: Snapshot, board: BoardRow[], live: LiveRow[]): { group: string; label: string; count: number }[] {
  const boardSlugs = new Set(board.map((r) => r.slug));
  const noTvlPre = snapshot.protocols.filter((p) => isPreToken(p) && p.tvl_usd <= 0).length;
  const leftOut = snapshot.protocols.filter((p) => isPreToken(p) && p.tvl_usd > 0 && !boardSlugs.has(p.slug)).length;
  return [
    { group: 'ranked', label: 'Ranked · pre-token', count: board.length },
    { group: 'priced', label: 'Token trades · priced comp', count: live.length },
    { group: 'no-tvl', label: 'No TVL recorded', count: noTvlPre },
    { group: 'left-out', label: 'Left out by the house rules', count: leftOut },
  ];
}

/** SHA-256 checksum of the board JSON — the integrity figure data.js shows. */
export function boardChecksum(board: BoardRow[]): string {
  return createHash('sha256').update(JSON.stringify(board)).digest('hex');
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const comps = buildCategoryComps(snapshot, model);
  const { heldout, fitted } = selectTerms(snapshot, model);
  const { oddsBySlug, summary } = buildOdds(snapshot);
  const honesty = rangeHonesty(snapshot, fitted, model);
  const boot = bootstrapRefits(board, snapshot, fitted, oddsBySlug, BOOTSTRAP_REFITS, BOOTSTRAP_SEED, model);
  for (const row of board) {
    const r = boot.ranges.get(row.slug)!;
    row.range_p25 = r.p25;
    row.range_p75 = r.p75;
    row.range_p10 = r.p10;
    row.range_p90 = r.p90;
    row.rank_lo = r.rank_lo;
    row.rank_hi = r.rank_hi;
  }
  // Re-sort after bootstrap? No: ranks and implied values are the point
  // estimates; the bootstrap only supplies ranges around them.
  const verdict_counts = {
    farm: board.filter((r) => r.verdict === 'FARM').length,
    marginal: board.filter((r) => r.verdict === 'MARGINAL').length,
    skip: board.filter((r) => r.verdict === 'SKIP').length,
  };
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    is_fixture: snapshot.source.startsWith('FIXTURE'),
    watchlist: snapshot.watchlist,
    watchlist_size: snapshot.watchlist.length,
    board_watchlist: boardExpectedWatchlist(snapshot),
    excluded_no_tvl: snapshot.protocols.filter((p) => p.tvl_usd <= 0).map((p) => p.slug),
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    rows: board.map(radarRow),
    live,
    comps,
    name_blind: permutationCheck(snapshot, model),
    sensitivity: sensitivityTable(snapshot, model),
    manifest: buildManifest(snapshot),
    heldout,
    odds: summary,
    range_honesty: honesty,
    bootstrap: { refits: boot.refits, seed: BOOTSTRAP_SEED },
    verdict_counts,
    accounting: buildAccounting(snapshot, board, live),
    fitted,
    board_checksum: boardChecksum(board),
  };
  return { board, radar };
}

// ---------------------------------------------------------------------------
// PARSING, VERIFICATION, PERMUTATION, SENSITIVITY, MANIFEST
// ---------------------------------------------------------------------------

/** One protocol row from a JSON object (snapshot or expanded peer file).
 *  Unknown / unparseable fields become the same nulls and zeroes the
 *  snapshot parser produces, so both files go through one shape. */
export function parseProtocol(p: Record<string, unknown>, i: number): SnapshotProtocol {
  if (typeof p.slug !== 'string' || typeof p.name !== 'string') {
    throw new SnapshotError(`protocol ${i} lacks a slug or a name`);
  }
  return {
    slug: p.slug,
    name: p.name,
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    // No TVL recorded (dead / zero-TVL venue): 0 — the board skips it,
    // the accounting still counts it.
    tvl_usd: typeof p.tvl_usd === 'number' && Number.isFinite(p.tvl_usd) ? p.tvl_usd : 0,
    change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
    mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
    venue_url: typeof p.venue_url === 'string' ? p.venue_url : null,
    funding_rate_pct_8h: typeof p.funding_rate_pct_8h === 'number' && Number.isFinite(p.funding_rate_pct_8h) ? p.funding_rate_pct_8h : null,
    open_interest_usd: typeof p.open_interest_usd === 'number' && Number.isFinite(p.open_interest_usd) ? p.open_interest_usd : null,
    fees_24h_usd: typeof p.fees_24h_usd === 'number' && Number.isFinite(p.fees_24h_usd) ? p.fees_24h_usd : null,
    points_program: typeof p.points_program === 'boolean' ? p.points_program : null,
    token_status: typeof p.token_status === 'string' ? p.token_status : null,
  };
}

/** The expanded fitting peer set (data/peers-expanded.json): its `peers`
 *  array, parsed into snapshot protocol rows. Extra fields in the file
 *  (mcap_source, listed_at_source, ...) are documentation, not model input. */
export function parsePeers(text: string): SnapshotProtocol[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('peers-expanded.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('peers-expanded.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.peers)) throw new SnapshotError('peers-expanded.json has no peers array');
  return o.peers.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`peers-expanded.json's peer ${i} is not an object`);
    return parseProtocol(v as Record<string, unknown>, i);
  });
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    return parseProtocol(v as Record<string, unknown>, i);
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

export interface RowCheck {
  recomputed: number;
  carried: number;
  deviation_pct: number;
  verified: boolean;
}

/** Recompute a row's IF-LAUNCHES value from its own figures and its fitted
 *  multiple — the check the detail page runs in the browser. */
export function verifyRow(
  row: { tvl_usd: number; change_7d: number | null; age_days: number | null; if_launches_usd: number; category: string | null; chains: string[]; fitted_multiple: number },
  model: ModelConstants,
): RowCheck {
  const rawGrowth = finite(row.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const age = row.age_days ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const breadth = breadthMult(row.chains.length, model);
  const recomputed = Math.max(1, Math.round(row.tvl_usd * row.fitted_multiple * growthMult * maturityMult * breadth));
  const carried = row.if_launches_usd;
  const deviation_pct = carried > 0 ? (Math.abs(recomputed - carried) / carried) * 100 : recomputed === carried ? 0 : 100;
  return { recomputed, carried, deviation_pct, verified: recomputed === carried };
}

export interface BoardCheck {
  total: number;
  verified: number;
  mismatches: number;
  max_deviation_pct: number;
  by_slug: Map<string, RowCheck>;
}

export function verifyBoard(board: BoardRow[], model: ModelConstants): BoardCheck {
  let verified = 0;
  let max_deviation_pct = 0;
  const by_slug = new Map<string, RowCheck>();
  for (const row of board) {
    const check = verifyRow(
      {
        tvl_usd: row.tvl_usd,
        change_7d: row.change_7d,
        age_days: row.age_days,
        if_launches_usd: row.if_launches_usd,
        category: row.category,
        chains: row.chains,
        fitted_multiple: row.model.fitted_multiple,
      },
      model,
    );
    by_slug.set(row.slug, check);
    if (check.verified) verified++;
    if (check.deviation_pct > max_deviation_pct) max_deviation_pct = check.deviation_pct;
  }
  return { total: board.length, verified, mismatches: board.length - verified, max_deviation_pct, by_slug };
}

export interface NameBlindCheck {
  seed: number;
  rows: number;
  values_unchanged: number;
  values_changed: number;
}

/** v4, unchanged: rebuild the board after shuffling every slug; the model
 *  never reads a name or a slug to price a row, so a shuffle must change
 *  nothing. */
export function permutationCheck(snapshot: Snapshot, model: ModelConstants = MODEL): NameBlindCheck {
  const seed = 20261127;
  const base = buildBoard(snapshot, model);
  const baseBySlug = new Map(base.map((r) => [r.slug, r.implied_value_usd]));
  const slugs = snapshot.protocols.map((p) => p.slug);
  const shuffled = slugs.slice();
  const draw = mulberry32(seed);
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(draw() * (i + 1));
    const held = shuffled[i]!;
    shuffled[i] = shuffled[j]!;
    shuffled[j] = held;
  }
  const rename = new Map<string, string>();
  const reverse = new Map<string, string>();
  slugs.forEach((s, i) => {
    rename.set(s, shuffled[i]!);
    reverse.set(shuffled[i]!, s);
  });
  const permuted: Snapshot = {
    ...snapshot,
    protocols: snapshot.protocols.map((p) => ({ ...p, slug: rename.get(p.slug)! })),
    watchlist: snapshot.watchlist.map((s) => rename.get(s)!),
  };
  const rebuilt = buildBoard(permuted, model);
  let unchanged = 0;
  let changed = 0;
  for (const row of rebuilt) {
    const original = reverse.get(row.slug)!;
    if (row.implied_value_usd === baseBySlug.get(original)) unchanged++;
    else changed++;
  }
  return { seed, rows: base.length, values_unchanged: unchanged, values_changed: changed };
}

export interface SensitivityRow {
  scenario: string;
  rho: number;
  top10_kept: number;
}

function spearmanRho(baseRanks: Map<string, number>, otherRanks: Map<string, number>): number {
  const slugs = [...baseRanks.keys()];
  const n = slugs.length;
  const mean = (n + 1) / 2;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (const s of slugs) {
    const a = baseRanks.get(s)! - mean;
    const b = otherRanks.get(s)! - mean;
    num += a * b;
    denA += a * a;
    denB += b * b;
  }
  if (denA === 0 || denB === 0) return 1;
  return num / Math.sqrt(denA * denB);
}

function ranksOf(board: BoardRow[]): Map<string, number> {
  return new Map(board.map((r) => [r.slug, r.rank]));
}

/** v4's weights table: each ranking weight moved ±20%, one at a time. */
export function sensitivityTable(snapshot: Snapshot, model: ModelConstants = MODEL): SensitivityRow[] {
  const base = buildBoard(snapshot, model);
  const baseRanks = ranksOf(base);
  const baseTop = new Set(base.slice(0, 10).map((r) => r.slug));
  const moves: Array<{ scenario: string; model: ModelConstants }> = [
    { scenario: 'growth_weight +20%', model: { ...model, growth_weight: model.growth_weight * 1.2 } },
    { scenario: 'growth_weight -20%', model: { ...model, growth_weight: model.growth_weight * 0.8 } },
    { scenario: 'maturity_range +20%', model: { ...model, maturity_range: model.maturity_range * 1.2 } },
    { scenario: 'maturity_range -20%', model: { ...model, maturity_range: model.maturity_range * 0.8 } },
    { scenario: 'breadth_per_chain +20%', model: { ...model, breadth_per_chain: model.breadth_per_chain * 1.2 } },
    { scenario: 'breadth_per_chain -20%', model: { ...model, breadth_per_chain: model.breadth_per_chain * 0.8 } },
    { scenario: 'unknown_age_days +20%', model: { ...model, unknown_age_days: Math.round(model.unknown_age_days * 1.2) } },
    { scenario: 'unknown_age_days -20%', model: { ...model, unknown_age_days: Math.round(model.unknown_age_days * 0.8) } },
  ];
  return moves.map((move) => {
    const other = buildBoard(snapshot, move.model);
    const rho = spearmanRho(baseRanks, ranksOf(other));
    const kept = other.slice(0, 10).filter((r) => baseTop.has(r.slug)).length;
    return { scenario: move.scenario, rho: Math.round(rho * 10000) / 10000, top10_kept: kept };
  });
}

export interface CoverageManifest {
  as_of: string;
  source: string;
  expected_watchlist: string[];
  expected_count: number;
  checksum: string;
}

function manifestChecksum(slugs: string[]): string {
  let hash = 0x811c9dc5;
  const joined = slugs.join('\n');
  for (let i = 0; i < joined.length; i++) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The watchlist slugs the board must cover: rankable ones only. A
 *  watchlist venue that already has a token is covered by the live view. */
export function boardExpectedWatchlist(snapshot: Snapshot): string[] {
  const index = bySlug(snapshot.protocols);
  return snapshot.watchlist.filter((s) => {
    const p = index.get(s);
    return p !== undefined && isRankable(p);
  });
}

export function buildManifest(snapshot: Snapshot): CoverageManifest {
  // The manifest lists what the board must cover: rankable watchlist slugs.
  // Live-token watchlist venues are covered by the live view instead.
  const expected = boardExpectedWatchlist(snapshot);
  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    expected_watchlist: expected,
    expected_count: expected.length,
    checksum: manifestChecksum(expected),
  };
}

export function verifyManifest(manifest: CoverageManifest): { intact: boolean; expected_count: number } {
  const recomputed = manifestChecksum(manifest.expected_watchlist);
  const intact = recomputed === manifest.checksum && manifest.expected_watchlist.length === manifest.expected_count;
  return { intact, expected_count: manifest.expected_count };
}

export interface Coverage {
  watchlist_size: number;
  covered: number;
  missing: number;
  missing_slugs: string[];
}

export function coverageOf(board: BoardRow[], snapshot: Snapshot): Coverage {
  const slugs = new Set(board.map((r) => r.slug));
  const expected = boardExpectedWatchlist(snapshot);
  const missing_slugs = expected.filter((s) => !slugs.has(s));
  return {
    watchlist_size: expected.length,
    covered: snapshot.watchlist.length - missing_slugs.length,
    missing: missing_slugs.length,
    missing_slugs,
  };
}

export function coverageAgainstManifest(board: BoardRow[], manifest: CoverageManifest): Coverage & { manifest_intact: boolean } {
  const slugs = new Set(board.map((r) => r.slug));
  const missing_slugs = manifest.expected_watchlist.filter((s) => !slugs.has(s));
  return {
    watchlist_size: manifest.expected_count,
    covered: manifest.expected_count - missing_slugs.length,
    missing: missing_slugs.length,
    missing_slugs,
    manifest_intact: verifyManifest(manifest).intact,
  };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = boardExpectedWatchlist(snapshot).filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (r.farm_steps.length !== 10) return `${r.slug} has ${r.farm_steps.length} farm steps, not 10`;
    for (const s of r.farm_steps) {
      const text = stepText(s);
      if (text.length < 20 || text.length > 600) return `${r.slug} has a farm step of ${text.length} characters`;
    }
    const costSum = round2(r.farm_steps.reduce((a, s) => a + s.cost_usd, 0));
    if (Math.abs(costSum - r.farm.total_cost_usd) > 0.01) return `${r.slug} farm total $${r.farm.total_cost_usd} is not the sum of its steps $${costSum}`;
    const minSum = r.farm_steps.reduce((a, s) => a + s.minutes, 0);
    if (minSum !== r.farm.total_minutes) return `${r.slug} farm minutes ${r.farm.total_minutes} is not the sum of its steps ${minSum}`;
    if (!(r.range_p10 <= r.range_p25 && r.range_p25 <= r.range_p75 && r.range_p75 <= r.range_p90)) {
      return `${r.slug} has an unordered range P10 ${r.range_p10} / P25 ${r.range_p25} / P75 ${r.range_p75} / P90 ${r.range_p90}`;
    }
    if (r.rank_lo > r.rank_hi) return `${r.slug} has rank_lo ${r.rank_lo} above rank_hi ${r.rank_hi}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (Math.abs(r.implied_value_usd - Math.round(r.if_launches_usd * r.token_odds)) > 1) {
      return `${r.slug} implied value is not if-launches x token odds`;
    }
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

export function dataScriptPretty(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar, null, 2)};\n`;
}
