// Token launch radar entrypoint (Node 22, standard library only).
// Reads the sealed snapshot, ranks every eligible pre-token protocol with the
// validated model in lib/model.ts, writes board.json + dashboard data, copies
// dashboard/ and screenshots/, and writes dossier.json last via the vendored
// make.fun library so the scorer can rebuild it byte for byte.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
};

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue) {
  process.stderr.write(`token radar: board refused: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
// Screenshots are stored as base64 text (the repository was pushed through a
// text-only connector) and decoded here to the exact PNG bytes captured.
const shots: string[] = [];
{
  const from = join(here, 'screenshots'), to = join(out, 'screenshots');
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    if (name.endsWith('.png.b64')) {
      const png = name.slice(0, -4);
      writeFileSync(join(to, png), Buffer.from(readFileSync(path, 'utf8').replace(/\s/g, ''), 'base64'));
      if (!shots.includes(png)) shots.push(png);
    } else if (name.endsWith('.png') && !shots.includes(name)) {
      copyFileSync(path, join(to, name));
      shots.push(name);
    }
  }
}
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length}, needs 3\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/.test(name)) {
    process.stderr.write(`token radar: bad screenshot name ${name}\n`);
    process.exit(1);
  }
}

writeFileSync(join(out, 'dossier.json'), buildDossier(out, {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
}));

const a = radar.accounting, v = radar.validation;
process.stdout.write(
  `token radar: ${a.total} protocols accounted for = ${a.ranked} ranked + ${a.token_recorded} token recorded + ${a.excluded_pretoken} excluded pre-token; watchlist ${a.watchlist} covered\n` +
  `token radar: odds CV AUC ${v.odds_cv_auc} Brier ${v.odds_cv_brier}; size-curve slope ${v.curve_slope}, held-out median |log error| ${v.heldout_median_abs_log_error}; ${v.bootstrap_draws} bootstrap draws\n` +
  `token radar: wrote board.json (${board.length} rows), data.js, dashboard/, screenshots/ (${shots.length}) and dossier.json to ${out}\n`,
);
