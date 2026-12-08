#!/usr/bin/env node
/**
 * Screenproof measurement corpus.
 *
 * Clones each repo in repos.json at a pinned commit, installs it once, simulates a PR that touches every
 * component file, runs `screenproof run --dry-run`, and reports per repo:
 *   render-ok rate (default state renders with styles, excluding intended server-only fallbacks),
 *   pieces that need a parent, unstyled renders, bundle failures, crashes, time and output size.
 * With a baseline it marks regressions, so a fix for one repo cannot quietly break another.
 *
 *   node tools/corpus/run.mjs                      # all repos
 *   node tools/corpus/run.mjs --only taxonomy,platforms
 *   node tools/corpus/run.mjs --group validation
 *   node tools/corpus/run.mjs --baseline tools/corpus/baseline.json --check   # exit 1 on regression
 *   node tools/corpus/run.mjs --save-baseline
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = path.dirname(fileURLToPath(import.meta.url));
const spRoot = path.resolve(here, '../..');
const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    group: { type: 'string' },
    dir: { type: 'string', default: process.env.SP_CORPUS_DIR ?? '/tmp/sp-corpus' },
    repos: { type: 'string', default: path.join(here, 'repos.json') },
    baseline: { type: 'string', default: path.join(here, 'baseline.json') },
    out: { type: 'string', default: path.join(here, 'results') },
    max: { type: 'string', default: '30' },
    check: { type: 'boolean', default: false },
    'save-baseline': { type: 'boolean', default: false },
    // copy tools/corpus/configs/<id>/ into the repo first: measures "after a 5-minute config"
    'with-config': { type: 'boolean', default: false },
  },
});

const cfg = JSON.parse(fs.readFileSync(values.repos, 'utf8'));
const exclude = new RegExp(cfg.exclude ?? '$^', 'i');
let repos = cfg.repos;
if (values.only) {
  const ids = new Set(values.only.split(','));
  repos = repos.filter((r) => ids.has(r.id));
}
if (values.group) repos = repos.filter((r) => r.group === values.group);
fs.mkdirSync(values.dir, { recursive: true });

// measure what users run: the bundled CLI on plain node (tsx's hooks change how projects load their config)
const built = spawnSync('node', ['cli/build.mjs'], { cwd: spRoot, encoding: 'utf8' });
if (built.status !== 0) {
  console.error(`CLI 빌드 실패:\n${built.stderr}`);
  process.exit(1);
}

const sh = (cmd, cwd, timeoutMs = 600_000) =>
  spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
const git = (args, cwd) => sh(`git ${args}`, cwd, 300_000);
const du = (p) => {
  const r = sh(`du -sk ${JSON.stringify(p)} 2>/dev/null | cut -f1`, '/');
  return Number(r.stdout.trim() || 0) / 1024;
};

/** Clone at the pinned commit (once), install (once), then reset and simulate a PR touching every component. */
function prepare(r) {
  const dir = path.join(values.dir, r.id);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    fs.mkdirSync(dir, { recursive: true });
    const steps = [
      'git init -q',
      `git remote add origin https://github.com/${r.repo}`,
      `git fetch -q --depth 1 origin ${r.commit}`,
      'git checkout -q FETCH_HEAD',
    ];
    for (const s of steps) {
      const res = sh(s, dir, 300_000);
      if (res.status !== 0) return { error: `clone: ${(res.stderr || res.stdout).trim().split('\n').pop()}` };
    }
  }
  const root = path.join(dir, r.root ?? '.');
  const marker = path.join(dir, '.sp-installed');
  if (!fs.existsSync(marker)) {
    const res = sh(r.install, root, 900_000);
    if (res.status !== 0) return { error: `install: ${(res.stderr || res.stdout).trim().split('\n').pop()}` };
    fs.writeFileSync(marker, new Date().toISOString());
  }
  // back to the pinned commit with a clean tree (node_modules is ignored and stays)
  for (const s of [
    `checkout -q -f ${r.commit}`,
    'clean -fdq',
    'config user.email corpus@screenproof.local',
    'config user.name corpus',
    `tag -f sp-base ${r.commit}`,
  ]) {
    const res = git(s, dir);
    if (res.status !== 0) return { error: `git ${s}: ${res.stderr.trim()}` };
  }
  const files = git('ls-files', root)
    .stdout.split('\n')
    .filter((f) => /\.(tsx|jsx)$/.test(f) && !exclude.test(`/${f}`));
  for (const f of files) fs.appendFileSync(path.join(root, f), '\n// sp\n');
  const commit = git('commit -qam sp-head --no-verify', dir);
  if (commit.status !== 0) return { error: `commit: ${commit.stderr.trim()}` };
  git('tag -f sp-head', dir);
  const cfgDir = path.join(here, 'configs', r.id);
  const withConfig = values['with-config'] && fs.existsSync(cfgDir);
  if (withConfig) fs.cpSync(cfgDir, root, { recursive: true });
  return { root, touched: files.length, withConfig };
}

function measure(r) {
  const t0 = Date.now();
  const prep = prepare(r);
  if (prep.error) return { id: r.id, status: 'setup_failed', error: prep.error };
  const out = path.join(values.dir, `${r.id}.out`);
  fs.rmSync(out, { recursive: true, force: true });
  const start = Date.now();
  const res = spawnSync(
    'node',
    [
      'cli/bin/screenproof.mjs',
      'run',
      '--root',
      prep.root,
      '--base',
      'sp-base',
      '--head',
      'sp-head',
      '--max',
      values.max,
      '--out',
      out,
      '--dry-run',
    ],
    { cwd: spRoot, encoding: 'utf8', timeout: 1_200_000, maxBuffer: 64 * 1024 * 1024 },
  );
  const seconds = (Date.now() - start) / 1000;
  fs.writeFileSync(path.join(values.dir, `${r.id}.log`), `${res.stdout}\n${res.stderr}`);
  const manifestFile = path.join(out, 'manifest.json');
  if (res.status !== 0 || !fs.existsSync(manifestFile))
    return {
      id: r.id,
      status: 'crash',
      seconds,
      error: (res.stderr || res.stdout || String(res.error ?? ''))
        .trim()
        .split('\n')
        .slice(-3)
        .join(' / ')
        .slice(0, 300),
    };
  const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const comps = m.components;
  const intended = comps.filter((x) => x.status === 'fallback' && x.classify === 'needs_app_shell');
  const bundleFail = comps.filter((x) => x.status === 'fallback' && x.classify !== 'needs_app_shell');
  const ready = comps.filter((x) => x.status === 'ready');
  const defaultOk = (x) => x.render?.states?.some((s) => s.state === 'default' && s.status === 'ok');
  const ok = ready.filter((x) => defaultOk(x) && !x.needs_parent && !x.unstyled);
  const failures = [
    ...bundleFail.map((x) => ({ name: x.display_name, kind: 'bundle', why: x.error?.code ?? '' })),
    ...ready
      .filter((x) => !ok.includes(x))
      .map((x) => {
        const bad = x.render?.states?.find((s) => s.state === 'default' && s.status !== 'ok');
        const kind = x.needs_parent ? 'needs_parent' : x.unstyled ? 'unstyled' : (bad?.status ?? 'render');
        const why = x.needs_parent ? x.needs_parent : (bad?.message ?? '').split('\n')[0].slice(0, 90);
        return { name: x.display_name, kind, why };
      }),
  ];
  const denom = comps.length - intended.length;
  return {
    id: r.id,
    status: 'ok',
    withConfig: Boolean(prep.withConfig),
    detected: comps.length,
    intendedFallback: intended.length,
    bundleFail: bundleFail.length,
    renderOk: ok.length,
    needsParent: ready.filter((x) => x.needs_parent).length,
    unstyled: ready.filter((x) => x.unstyled).length,
    wrapped: ready.filter((x) => x.wrapped_by).length,
    rate: denom ? ok.length / denom : null,
    seconds,
    timings: m.timings,
    outputMB: Number(du(out).toFixed(1)),
    bundleMB: Number((ready.reduce((n, x) => n + (x.bundle?.bytes ?? 0), 0) / 1024 / 1024).toFixed(1)),
    wallSeconds: (Date.now() - t0) / 1000,
    failures,
  };
}

const pct = (v) => (v == null ? '—' : `${(v * 100).toFixed(1)}%`);
const baseline = fs.existsSync(values.baseline) ? JSON.parse(fs.readFileSync(values.baseline, 'utf8')) : null;
const results = [];
for (const r of repos) {
  process.stdout.write(`▸ ${r.id} … `);
  const res = measure(r);
  results.push(res);
  process.stdout.write(
    res.status === 'ok'
      ? `${pct(res.rate)} (${res.renderOk}/${res.detected - res.intendedFallback}) · ${res.seconds.toFixed(0)}s · ${res.outputMB}MB\n`
      : `${res.status}: ${res.error}\n`,
  );
}

// compare with the baseline: fewer renders or a new crash in any repo is a regression
const regressions = [];
for (const res of results) {
  const before = baseline?.results?.find((b) => b.id === res.id);
  if (!before) continue;
  if (res.status !== 'ok' && before.status === 'ok')
    regressions.push(`${res.id}: ${res.status} (이전 ${pct(before.rate)})`);
  else if (res.status === 'ok' && before.status === 'ok' && res.renderOk < before.renderOk)
    regressions.push(`${res.id}: 렌더 정상 ${before.renderOk} → ${res.renderOk}`);
}

const okRows = results.filter((r) => r.status === 'ok');
const sum = (k) => okRows.reduce((n, r) => n + (r[k] ?? 0), 0);
const totalDenom = okRows.reduce((n, r) => n + r.detected - r.intendedFallback, 0);
const summary = {
  generated_at: new Date().toISOString(),
  screenproof: git('rev-parse --short HEAD', spRoot).stdout.trim(),
  repos: results.length,
  crashes: results.filter((r) => r.status === 'crash').length,
  setupFailed: results.filter((r) => r.status === 'setup_failed').length,
  renderOk: sum('renderOk'),
  denominator: totalDenom,
  rate: totalDenom ? sum('renderOk') / totalDenom : null,
  needsParent: sum('needsParent'),
  unstyled: sum('unstyled'),
  bundleFail: sum('bundleFail'),
  seconds: Number(sum('seconds').toFixed(1)),
  outputMB: Number(sum('outputMB').toFixed(1)),
  regressions,
};

const lines = [
  `# Screenproof 코퍼스 결과 (${summary.generated_at.slice(0, 16).replace('T', ' ')} UTC, ${summary.screenproof})`,
  '',
  `**합계 ${pct(summary.rate)}** (${summary.renderOk}/${summary.denominator}) · 크래시 ${summary.crashes} · 단독 렌더 불가 ${summary.needsParent} · 스타일 미적용 ${summary.unstyled} · 번들 실패 ${summary.bundleFail} · ${summary.seconds}s · ${summary.outputMB}MB`,
  '',
  '| 레포 | 렌더 정상 | 이전 | 부모 필요 | 스타일 X | 번들 실패 | 시간 | 산출물 |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...results.map((r) => {
    const before = baseline?.results?.find((b) => b.id === r.id);
    if (r.status !== 'ok') return `| ${r.id} | ${r.status} | ${before ? pct(before.rate) : '—'} | | | | | |`;
    return `| ${r.id} | ${pct(r.rate)} (${r.renderOk}/${r.detected - r.intendedFallback}) | ${before ? pct(before.rate) : '—'} | ${r.needsParent} | ${r.unstyled} | ${r.bundleFail} | ${r.seconds.toFixed(0)}s | ${r.outputMB}MB |`;
  }),
  '',
  regressions.length ? `## ⚠️ 회귀\n\n${regressions.map((x) => `- ${x}`).join('\n')}` : '회귀 없음',
  '',
  '## 실패 원인 (상위)',
  '',
  ...Object.entries(
    okRows
      .flatMap((r) => r.failures.map((f) => `${f.kind}: ${f.why || '(메시지 없음)'}`))
      .reduce((acc, k) => {
        acc[k] = (acc[k] ?? 0) + 1;
        return acc;
      }, {}),
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([k, n]) => `- ${n}× ${k}`),
];

fs.mkdirSync(values.out, { recursive: true });
const stamp = summary.generated_at.replace(/[:.]/g, '-').slice(0, 19);
const payload = { summary, results };
fs.writeFileSync(path.join(values.out, `${stamp}.json`), JSON.stringify(payload, null, 2));
fs.writeFileSync(path.join(values.out, 'latest.md'), `${lines.join('\n')}\n`);
if (values['save-baseline']) {
  // a partial run (--only/--group) updates just those repos in the baseline
  const kept = (baseline?.results ?? []).filter((b) => !results.some((r) => r.id === b.id));
  const merged = [...kept, ...results].sort(
    (a, b) => cfg.repos.findIndex((r) => r.id === a.id) - cfg.repos.findIndex((r) => r.id === b.id),
  );
  fs.writeFileSync(
    values.baseline,
    JSON.stringify({ summary: { ...summary, note: 'merged' }, results: merged }, null, 2),
  );
}
console.log(`\n${lines.slice(2, 3).join('')}`);
if (regressions.length) console.log(`⚠️ 회귀 ${regressions.length}건:\n  ${regressions.join('\n  ')}`);
console.log(`결과: ${path.relative(process.cwd(), path.join(values.out, 'latest.md'))}`);
if (values.check && regressions.length) process.exit(1);
