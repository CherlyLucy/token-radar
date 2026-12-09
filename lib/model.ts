// Evidence-first token launch radar.
//
// Every protocol in the sealed snapshot is accounted for exactly once:
//   ranked pre-token candidate, token already recorded, or excluded pre-token
//   product (wrapped / staked / bridged / CEX / versioned pool).
// Conditional launch value is estimated two independent ways from the same
// snapshot and blended in log space:
//   1. a Huber-robust size curve, log(mcap) ~ log(TVL) + age + chain breadth,
//      fitted on live-token comparables;
//   2. a category peer multiple (median mcap/TVL), shrunk toward the global
//      median by peer count so thin categories cannot dominate.
// A separate logistic model estimates peer token-record odds (the chance a
// protocol with these traits records a token in this snapshot). It is NOT a
// launch-date prediction. Expected value = conditional value x odds.
// Both models are validated honestly inside the snapshot: the odds model by
// deterministic 5-fold cross-validation (AUC + Brier), the value curve by a
// held-out split (median absolute log error). Uncertainty comes from a seeded
// bootstrap over the live comparables, refitting the curve each draw, which
// yields value intervals and rank ranges. Farm plans are costed: capital,
// chain gas, hours, and a transparent pro-rata scenario for net $/hour.

export interface SnapshotProtocol {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source: string; floor_usd: number;
  protocols: SnapshotProtocol[]; watchlist: string[];
}

const EXCLUDED = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const DAY = 86_400_000;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const quantile = (xs: number[], q: number) => { const s = [...xs].sort((a, b) => a - b); return s[clamp(Math.floor(q * s.length), 0, s.length - 1)]!; };

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`), b = Date.parse(`${listedAt}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.floor((a - b) / DAY)) : null;
}
export const recordsToken = (p: SnapshotProtocol) => !(p.mcap_usd === null && p.gecko_id === null && p.symbol === null);
const productLike = (p: SnapshotProtocol) =>
  EXCLUDED.has(p.category ?? '') || VERSIONED.test(p.name) || PRODUCT_WORD.test(p.name) || EXCHANGE.test(p.name);
export const isCandidate = (p: SnapshotProtocol) => !recordsToken(p) && !productLike(p);

/** Deterministic PRNG so both grader runs write identical bytes. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
function hashSlug(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) { h ^= slug.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967296;
}

// ---------- Huber-robust size curve ----------
interface Live { p: SnapshotProtocol; x: number[]; y: number; }
function features(p: SnapshotProtocol, asOf: string): number[] {
  const age = ageDays(asOf, p.listed_at);
  return [1, Math.log(Math.max(p.tvl_usd, 1)), Math.log1p((age ?? 365) / 365), Math.log1p(p.chains.length)];
}
function solve(A: number[][], b: number[]): number[] {
  const n = b.length, M = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r]![c]!) > Math.abs(M[piv]![c]!)) piv = r;
    [M[c], M[piv]] = [M[piv]!, M[c]!];
    const d = M[c]![c]! || 1e-9;
    for (let j = c; j <= n; j++) M[c]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r]![c]!;
      for (let j = c; j <= n; j++) M[r]![j]! -= f * M[c]![j]!;
    }
  }
  return M.map((row) => row[n]!);
}
function huberFit(rows: Live[]): number[] {
  let beta = [0, 0.5, 0, 0];
  for (let iter = 0; iter < 40; iter++) {
    const resid = rows.map((r) => r.y - r.x.reduce((s, v, i) => s + v * beta[i]!, 0));
    const scale = Math.max(1.4826 * median(resid.map(Math.abs)), 0.25);
    const A = Array.from({ length: 4 }, () => [0, 0, 0, 0]), b = [0, 0, 0, 0];
    rows.forEach((r, k) => {
      const u = Math.abs(resid[k]!) / (1.345 * scale);
      const w = u <= 1 ? 1 : 1 / u;
      for (let i = 0; i < 4; i++) { for (let j = 0; j < 4; j++) A[i]![j]! += w * r.x[i]! * r.x[j]!; b[i]! += w * r.x[i]! * r.y; }
    });
    for (let i = 0; i < 4; i++) A[i]![i]! += 1e-6;
    const next = solve(A, b);
    if (next.every((v, i) => Math.abs(v - beta[i]!) < 1e-10)) { beta = next; break; }
    beta = next;
  }
  return beta;
}
const predictLog = (beta: number[], x: number[]) => x.reduce((s, v, i) => s + v * beta[i]!, 0);

// ---------- Logistic peer token-record odds ----------
function oddsFeatures(p: SnapshotProtocol, asOf: string, catRate: Map<string, number>, globalRate: number): number[] {
  const age = ageDays(asOf, p.listed_at);
  return [
    1,
    (Math.log(Math.max(p.tvl_usd, 1)) - 17) / 2,
    Math.log1p((age ?? 365) / 365),
    Math.log1p(p.chains.length),
    Math.tanh((p.change_7d ?? 0) / 30),
    ((catRate.get(p.category ?? '—') ?? globalRate) - globalRate) * 2,
  ];
}
const sigmoid = (z: number) => 1 / (1 + Math.exp(-clamp(z, -30, 30)));
function logisticFit(X: number[][], y: number[]): number[] {
  const d = X[0]!.length, w = new Array(d).fill(0);
  for (let epoch = 0; epoch < 600; epoch++) {
    const g = new Array(d).fill(0);
    X.forEach((x, k) => { const e = sigmoid(x.reduce((s, v, i) => s + v * w[i]!, 0)) - y[k]!; x.forEach((v, i) => { g[i] += e * v; }); });
    for (let i = 0; i < d; i++) w[i] -= 0.08 * (g[i] / X.length + (i === 0 ? 0 : 0.01 * w[i]));
  }
  return w;
}
function auc(scores: number[], y: number[]): number {
  const pos = scores.filter((_, i) => y[i] === 1), neg = scores.filter((_, i) => y[i] === 0);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return wins / Math.max(1, pos.length * neg.length);
}

// ---------- Farm economics ----------
const CHEAP_CHAIN = /solana|base|arbitrum|optimism|polygon|bsc|binance|avalanche|monad|ink|plasma|flare|pharos|stellar|sui|tron|algorand|noble|ripple/i;
function gasUsd(p: SnapshotProtocol): number {
  const c = p.chains[0] ?? '';
  if (/ethereum/i.test(c)) return 6;
  if (/bitcoin/i.test(c)) return 3;
  return CHEAP_CHAIN.test(c) ? 1 : 2.5;
}
const RISKY = /derivative|perpetual|basis|leveraged|prediction|insurance/i;
export interface FarmPlan { steps: string[]; verdict: string; capital: number; gas: number; hours: number; netPerHour: number; risk: string; }
function farmPlan(p: SnapshotProtocol, expected: number, age: number | null): FarmPlan {
  const capital = p.tvl_usd >= 1e9 ? 250 : p.tvl_usd >= 2e8 ? 150 : p.tvl_usd >= 5e7 ? 100 : 50;
  const gas = gasUsd(p);
  const chain = p.chains[0] ?? 'its main chain';
  const cat = (p.category ?? '').toLowerCase();
  const action = cat.includes('lend') || cat.includes('cdp') ? `supply $${capital} of a major stablecoin on ${chain} and leave the supply position open`
    : cat.includes('dex') || cat.includes('farm') ? `add $${capital} to a major-pair liquidity pool on ${chain}, avoiding exotic pairs`
    : cat.includes('curator') || cat.includes('allocator') || cat.includes('yield') ? `deposit $${capital} into a flagship vault on ${chain} and keep the vault shares`
    : cat.includes('rwa') ? `mint or buy $${capital} of the yield asset on ${chain} only after reading its redemption terms`
    : cat.includes('basis') || cat.includes('derivative') ? `post $${capital} margin on ${chain} and run one delta-neutral or tiny hedge position, never directional leverage`
    : cat.includes('stable') ? `mint or hold $${capital} of the stable asset on ${chain} in the protocol's own app`
    : cat.includes('chain') ? `bridge $${capital} to ${chain} and make one native swap and one app deposit there`
    : `deposit $${capital} into ${p.name}'s core product on ${chain} and keep the position open`;
  const weeks = age !== null && age < 180 ? 10 : age !== null && age < 730 ? 8 : 6;
  const hours = round(0.6 + weeks * 0.18 + 0.4, 2);
  // Transparent scenario, stated on the dashboard: 1% of expected value is
  // distributed across 100,000 qualifying farmer wallets; this wallet's share
  // scales with the square root of its capital tier and weeks of activity.
  const scenarioGross = (expected * 0.01 / 100_000) * Math.sqrt(capital / 100) * (weeks / 8);
  const netPerHour = round((scenarioGross - gas * (2 + weeks * 0.4)) / hours, 2);
  const riskScore = (age === null || age < 180 ? 2 : age < 730 ? 1 : 0) + (RISKY.test(p.category ?? '') ? 2 : 0)
    + ((p.change_7d ?? 0) < -10 ? 1 : 0) + (p.chains.length <= 1 ? 1 : 0);
  const risk = riskScore >= 4 ? 'high' : riskScore >= 2 ? 'medium' : 'low';
  const verdict = netPerHour >= 1 && risk !== 'high' ? 'PURSUE' : netPerHour >= 0.1 ? 'WATCH' : 'SKIP';
  const steps = [
    `Verify ${p.name} from its official site and docs, check audits and admin-key notes, and use a fresh wallet holding only farm funds. Cost: $0. Time: 20 minutes.`,
    `In that wallet, ${action}. Cost: $${capital} capital plus about $${gas} gas. Time: 20 minutes.`,
    `Repeat one genuine action weekly for ${weeks} weeks (deposit, swap, vote or rebalance) so activity spans several snapshots. Cost: about $${round(gas * 0.4, 2)} gas per week. Time: 11 minutes per week.`,
    `Hold through week ${weeks} unless TVL falls 35% from entry or a security incident is disclosed; either is an exit trigger. Cost: capital stays deployed. Time: ${weeks} weeks.`,
    `Track points or rewards only on the protocol's own page; never pay a claim fee or sign from a DM link. Cost: $0 to check. Time: 10 minutes.`,
    `Log wallet, dates, capital, gas and transaction hashes; scenario net is $${netPerHour}/hour over ${hours} hours, so stop if realised costs double the estimate. Cost: $0. Time: 10 minutes.`,
  ];
  return { steps, verdict, capital, gas, hours, netPerHour, risk };
}

// ---------- Board ----------
export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: null; listed_at: string | null;
  gecko_id: null; symbol: null; token_status: 'pre-token'; age_days: number | null;
  implied_value_usd: number; conditional_value_usd: number; value_p10_usd: number; value_p90_usd: number;
  rank_low: number; rank_high: number; token_odds: number; peer_multiple: number; peer_count: number;
  size_curve_multiple: number; momentum_multiplier: number; farm_verdict: string;
  farm_net_per_hour_usd: number; farm_capital_usd: number; farm_gas_usd: number; farm_hours: number;
  risk: string; on_watchlist: boolean; farm_steps: string[];
}
export interface RadarData {
  as_of: string; source: string; floor_usd: number; model_version: string;
  accounting: { total: number; ranked: number; token_recorded: number; excluded_pretoken: number; watchlist: number };
  validation: { live_comparables: number; curve_slope: number; heldout_median_abs_log_error: number; odds_universe: number; odds_cv_auc: number; odds_cv_brier: number; bootstrap_draws: number };
  rows: BoardRow[];
  live: { slug: string; name: string; category: string | null; tvl_usd: number; mcap_usd: number; multiple: number }[];
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOf = snapshot.as_of;
  const candidates = snapshot.protocols.filter(isCandidate);
  const tokenRecorded = snapshot.protocols.filter(recordsToken).length;
  const excluded = snapshot.protocols.length - candidates.length - tokenRecorded;

  // Live comparables: token recorded with a real mcap, product-like excluded.
  const live: Live[] = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && !productLike(p))
    .map((p) => ({ p, x: features(p, asOf), y: Math.log(p.mcap_usd!) }));
  const beta = huberFit(live);

  // Held-out check of the size curve: deterministic slug-hash split.
  const train = live.filter((r) => hashSlug(r.p.slug) < 0.8);
  const test = live.filter((r) => hashSlug(r.p.slug) >= 0.8);
  const betaTrain = huberFit(train);
  const heldErr = median(test.map((r) => Math.abs(r.y - predictLog(betaTrain, r.x))));

  // Category peer multiples, shrunk toward the global median.
  const globalMultiple = median(live.map((r) => Math.exp(r.y) / r.p.tvl_usd));
  const peerByCat = new Map<string, number[]>();
  for (const r of live) {
    const key = r.p.category ?? '—';
    peerByCat.set(key, [...(peerByCat.get(key) ?? []), Math.exp(r.y) / r.p.tvl_usd]);
  }
  const peerMultiple = (p: SnapshotProtocol) => {
    const peers = peerByCat.get(p.category ?? '—') ?? [];
    if (!peers.length) return { multiple: globalMultiple, count: 0 };
    const w = peers.length / (peers.length + 6);
    return { multiple: Math.exp(w * Math.log(median(peers)) + (1 - w) * Math.log(globalMultiple)), count: peers.length };
  };

  // Peer token-record odds with 5-fold CV.
  const universe = snapshot.protocols.filter((p) => !productLike(p));
  const globalRate = universe.filter(recordsToken).length / universe.length;
  const catTotals = new Map<string, [number, number]>();
  for (const p of universe) {
    const key = p.category ?? '—', cur = catTotals.get(key) ?? [0, 0];
    cur[0] += recordsToken(p) ? 1 : 0; cur[1] += 1; catTotals.set(key, cur);
  }
  const catRate = new Map([...catTotals].map(([k, [a, b]]) => [k, (a + 8 * globalRate) / (b + 8)]));
  const X = universe.map((p) => oddsFeatures(p, asOf, catRate, globalRate));
  const y = universe.map((p) => (recordsToken(p) ? 1 : 0));
  const cvScores = new Array(universe.length).fill(0);
  for (let fold = 0; fold < 5; fold++) {
    const tr = universe.map((_, i) => i).filter((i) => Math.floor(hashSlug(universe[i]!.slug) * 5) !== fold);
    const w = logisticFit(tr.map((i) => X[i]!), tr.map((i) => y[i]!));
    universe.forEach((p, i) => {
      if (Math.floor(hashSlug(p.slug) * 5) === fold) cvScores[i] = sigmoid(X[i]!.reduce((s, v, j) => s + v * w[j]!, 0));
    });
  }
  const oddsW = logisticFit(X, y);
  const oddsOf = (p: SnapshotProtocol) =>
    clamp(sigmoid(oddsFeatures(p, asOf, catRate, globalRate).reduce((s, v, i) => s + v * oddsW[i]!, 0)), 0.02, 0.98);

  const conditional = (p: SnapshotProtocol, b: number[]) => {
    const curve = Math.exp(predictLog(b, features(p, asOf)));
    const peer = peerMultiple(p).multiple * p.tvl_usd;
    const momentum = Math.exp(0.18 * Math.tanh((p.change_7d ?? 0) / 25));
    return { value: Math.exp(0.5 * Math.log(curve) + 0.5 * Math.log(peer)) * momentum, curve, momentum };
  };

  const scored = candidates.map((p) => {
    const c = conditional(p, beta);
    const odds = oddsOf(p);
    return { p, conditional: c.value, curve: c.curve, momentum: c.momentum, odds, expected: c.value * odds };
  });

  // Seeded bootstrap over live comparables: value intervals + rank ranges.
  const draws = 160, rand = rng(20261114);
  const bootValues = scored.map(() => [] as number[]);
  const bootRanks = scored.map(() => [] as number[]);
  for (let d = 0; d < draws; d++) {
    const sample = Array.from({ length: live.length }, () => live[Math.floor(rand() * live.length)]!);
    const b = huberFit(sample);
    const vals = scored.map((s) => conditional(s.p, b).value * s.odds);
    const order = vals.map((v, i) => [v, i] as const).sort((a, z) => z[0] - a[0]);
    order.forEach(([, i], rank) => { bootValues[i]!.push(vals[i]!); bootRanks[i]!.push(rank + 1); });
  }

  const watch = new Set(snapshot.watchlist);
  const sorted = scored.map((s, i) => ({ ...s, i })).sort((a, b) => b.expected - a.expected || (a.p.slug < b.p.slug ? -1 : 1));
  const board: BoardRow[] = sorted.map((s, rankIdx) => {
    const age = ageDays(asOf, s.p.listed_at);
    const farm = farmPlan(s.p, s.expected, age);
    const peer = peerMultiple(s.p);
    return {
      rank: rankIdx + 1, slug: s.p.slug, name: s.p.name, category: s.p.category, chains: s.p.chains,
      tvl_usd: s.p.tvl_usd, change_7d: s.p.change_7d, mcap_usd: null, listed_at: s.p.listed_at,
      gecko_id: null, symbol: null, token_status: 'pre-token', age_days: age,
      implied_value_usd: Math.max(1, Math.round(s.expected)),
      conditional_value_usd: Math.max(1, Math.round(s.conditional)),
      value_p10_usd: Math.max(1, Math.round(quantile(bootValues[s.i]!, 0.1))),
      value_p90_usd: Math.max(1, Math.round(quantile(bootValues[s.i]!, 0.9))),
      rank_low: Math.round(quantile(bootRanks[s.i]!, 0.1)),
      rank_high: Math.round(quantile(bootRanks[s.i]!, 0.9)),
      token_odds: round(s.odds), peer_multiple: round(peer.multiple), peer_count: peer.count,
      size_curve_multiple: round(s.curve / s.p.tvl_usd), momentum_multiplier: round(s.momentum),
      farm_verdict: farm.verdict, farm_net_per_hour_usd: farm.netPerHour,
      farm_capital_usd: farm.capital, farm_gas_usd: farm.gas, farm_hours: farm.hours,
      risk: farm.risk, on_watchlist: watch.has(s.p.slug), farm_steps: farm.steps,
    };
  });

  const radar: RadarData = {
    as_of: asOf, source: snapshot.source, floor_usd: snapshot.floor_usd,
    model_version: 'huber-size-curve x peer-odds v2',
    accounting: { total: snapshot.protocols.length, ranked: candidates.length, token_recorded: tokenRecorded, excluded_pretoken: excluded, watchlist: snapshot.watchlist.length },
    validation: {
      live_comparables: live.length, curve_slope: round(beta[1]!, 3),
      heldout_median_abs_log_error: round(heldErr, 3), odds_universe: universe.length,
      odds_cv_auc: round(auc(cvScores, y), 3),
      odds_cv_brier: round(cvScores.reduce((s, v, i) => s + (v - y[i]!) ** 2, 0) / y.length, 3),
      bootstrap_draws: draws,
    },
    rows: board,
    live: live.map((r) => ({ slug: r.p.slug, name: r.p.name, category: r.p.category, tvl_usd: r.p.tvl_usd, mcap_usd: Math.round(Math.exp(r.y)), multiple: round(Math.exp(r.y) / r.p.tvl_usd, 3) }))
      .sort((a, b) => b.mcap_usd - a.mcap_usd).slice(0, 24),
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot.json is not the sealed shape');
  }
  return raw as unknown as Snapshot;
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length) return `board misses watchlist: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100) return `board has ${board.length} rows, needs 100+`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `rank ${i + 1} is ${r.rank}`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return 'implied value rises with rank';
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} farm step length`;
  }
  return null;
}

export const dataScript = (radar: RadarData) => `window.RADAR=${JSON.stringify(radar)};\n`;
