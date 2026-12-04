// Pena — Solana Perps Radar build entry (Node 24, standard library only).
//
// Reads a snapshot, scores every pre-token perps protocol with the model in
// lib/model.ts, and writes the ranked board + dashboard dataset.
//
//   node lib/main.ts [--input data/snapshot.json] [--output out]
//
// Input resolution: --input wins; else data/snapshot.json when it exists;
// else data/fixture-snapshot.json (synthetic example data — the build says
// so in its output and in data.js via is_fixture). Output: out/board.json,
// out/data.js (window.RADAR), out/manifest.json, out/summary.json.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildManifest, buildRadar, dataScript, parsePeers, parseSnapshot } from './model.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const root = join(here, '..');

function arg(name: string, fallback: string | null): string | null {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', null);
let inputFile: string;
let fixture = false;
if (inputArg !== null) {
  inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
} else if (existsSync(join(root, 'data', 'snapshot.json'))) {
  inputFile = join(root, 'data', 'snapshot.json');
} else {
  inputFile = join(root, 'data', 'fixture-snapshot.json');
  fixture = true;
}
if (!existsSync(inputFile)) {
  process.stderr.write(`pena: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', join(root, 'out'))!;

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
// The expanded fitting peer set (data/peers-expanded.json) when present:
// the regression, held-out tests, range honesty and bootstrap learn from
// these peers instead of the snapshot's own 9 tokenised peers. Without it
// the model falls back to the snapshot's own peers (fixture snapshots).
const peersFile = join(root, 'data', 'peers-expanded.json');
if (existsSync(peersFile)) {
  snapshot.fit_peers = parsePeers(readFileSync(peersFile, 'utf8'));
}
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`pena: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board, live: radar.live }, null, 2)}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(buildManifest(snapshot), null, 2)}\n`);
const summary = {
  as_of: snapshot.as_of,
  source: snapshot.source,
  is_fixture: fixture,
  input: inputFile,
  protocols: snapshot.protocols.length,
  watchlist: snapshot.watchlist.length,
  board_size: board.length,
  early_size: radar.early_size,
  live_size: radar.live_size,
  heldout: radar.heldout,
  odds: radar.odds,
  range_honesty: radar.range_honesty,
  bootstrap: radar.bootstrap,
  verdict_counts: radar.verdict_counts,
  board_checksum: radar.board_checksum,
  name_blind: radar.name_blind,
};
writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);

const h = radar.heldout;
const fmtMiss = (v: number | null): string => (v === null ? 'n/a' : `x${v.toFixed(2)}`);
process.stdout.write(
  `pena: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows scored (${radar.early_size} early, ${radar.live_size} live set aside)\n` +
    `pena: input ${fixture ? '(FIXTURE — synthetic example data)' : ''} ${inputFile}\n` +
    `pena: held-out LOO miss ${fmtMiss(h.loo_miss)} (flat ${fmtMiss(h.flat_loo)}, n=${h.loo_n}) | walk-forward ${fmtMiss(h.walkforward_miss)} (flat ${fmtMiss(h.flat_wf)}, n=${h.wf_n}) | ${h.peers} tokenised peers — ${h.note}\n` +
    `pena: token odds Brier ${radar.odds.brier} (held-out ${radar.odds.brier_loo ?? '—'}) vs base ${radar.odds.base_brier} (${radar.odds.launched}/${radar.odds.peers} launched, base rate ${radar.odds.base_rate})\n` +
    `pena: range honesty P25-75 LOO ${radar.range_honesty.p25_75_loo ?? 'n/a'} / WF ${radar.range_honesty.p25_75_wf ?? 'n/a'} | P10-90 LOO ${radar.range_honesty.p10_90_loo ?? 'n/a'} / WF ${radar.range_honesty.p10_90_wf ?? 'n/a'}\n` +
    `pena: bootstrap ${radar.bootstrap.refits} refits (seed ${radar.bootstrap.seed}) | verdicts FARM ${radar.verdict_counts.farm} / MARGINAL ${radar.verdict_counts.marginal} / SKIP ${radar.verdict_counts.skip}\n` +
    `pena: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'manifest.json')}, ${join(out, 'summary.json')} | checksum ${radar.board_checksum.slice(0, 16)}…\n`,
);
