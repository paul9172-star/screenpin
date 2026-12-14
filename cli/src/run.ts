import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ERROR_COPY,
  type FallbackPartial,
  type StateRender,
  bundleComponent,
  layoutProviders,
  loadConfig,
  loadProject,
  openBrowser,
  renderStates,
  serverOnlyDetail,
  tsconfigPaths,
  writeFallback,
} from '@screenpin/bundler';
import {
  type Candidate,
  type Classification,
  DEFAULT_EXCLUDE,
  type Finding,
  type JsonSchema,
  type StateCoverage,
  UI_EXTENSIONS,
  UI_STATES,
  UNNAMED_ROOT,
  applyLiteralHints,
  canonical,
  changedFiles,
  changedRanges,
  classify,
  envValue,
  fetchEndpoints,
  findCandidates,
  findClientChildren,
  findParent,
  generateStates,
  git,
  inferApiMocksDeep,
  isInside,
  literalHints,
  mergeBase,
  parentByPrefix,
  parentFromError,
  propsSchema,
  rankCandidates,
  rankFindings,
  resolveRef,
  runRules,
  toPosix,
  topLevel,
} from '@screenpin/core';
import {
  type CommentComponent,
  GitHubApiError,
  commentsApi,
  renderComment,
  renderNoUiComment,
  upsertComment,
} from '@screenpin/github';
import { Project, type SourceFile, ts } from 'ts-morph';
import { type CacheMeta, cacheKey, restore, store } from './cache';
import { uploadRun } from './upload';

export const VERSION = '0.1.0';

export type RunOptions = {
  root?: string;
  base?: string;
  head?: string;
  pr?: number;
  repo?: string;
  comment: boolean;
  json: boolean;
  dryRun: boolean;
  out?: string;
  max: number;
  timeoutSec: number;
  /** bundles and render checks in flight at once (default: 4, or 2 on a 2-core machine) */
  concurrency?: number;
  keep: boolean;
  /** reuse bundles of components unchanged since the last run (same PR), keyed by content */
  cacheDir?: string;
  previewUrl?: string;
  /** hosted viewer API (apps/viewer); the upload token comes from SCREENPIN_UPLOAD_TOKEN */
  upload?: string;
  /** viewer link life override in days/hours (default: viewer setting) */
  linkDays?: number;
  linkHours?: number;
  /** open each bundle in headless Chrome and check every state (default true) */
  render?: boolean;
};

export type ManifestComponent = {
  id: string;
  file: string;
  export_name: string;
  display_name: string;
  kind: Candidate['kind'];
  status: 'ready' | 'fallback';
  classify: Classification['kind'];
  classify_reason: string;
  /** 폴백 카드에 적힌 구체 사유 (어떤 서버 전용 API/패턴 때문인지) */
  classify_detail?: string;
  providers: string[];
  changed_lines: number;
  file_level: boolean;
  is_new: boolean;
  states: string[];
  state_coverage: StateCoverage[];
  props_schema: JsonSchema;
  bundle: { path: string; bytes: number; ms: number } | null;
  error: { code: string; message: string } | null;
  warnings: string[];
  render: { checked: boolean; states: StateRender[] };
  /** rendered without the app's styles (few CSS rules in a project that has Tailwind or a global stylesheet) */
  unstyled?: boolean;
  /** content hash used for the bundle cache, and whether this run reused it */
  cache_key?: string;
  cached?: boolean;
  /** compound piece rendered inside this parent (e.g. PopoverTrigger inside Popover) */
  wrapped_by?: string;
  /** compound piece that needs a parent we could not supply: shown as "단독 렌더 불가" */
  needs_parent?: string;
  /** 'use client' children bundled on their own and shown under the fallback card (partial reproduction) */
  partial?: { name: string; file: string; export_name: string }[];
};

export type Manifest = {
  schema_version: '1.0';
  tool: { name: 'screenpin'; version: string };
  generated_at: string;
  repo_root: string;
  project_root: string;
  base_sha: string;
  head_sha: string;
  merge_base: string;
  framework: { react: string | null; next: string | null; tailwind: string | null };
  components: ManifestComponent[];
  omitted: { id: string; file: string; changed_lines: number }[];
  checklist: (Omit<Finding, 'file'> & { file: string })[];
  duration_ms: number;
  /** where the time went, ms per phase (diff, bundle, render, rules) */
  timings?: Record<string, number>;
};

function defaultBase(cwd: string): string {
  const candidates = [
    process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : '',
    'origin/main',
    'main',
    'origin/master',
    'master',
  ];
  for (const ref of candidates.filter(Boolean)) {
    try {
      resolveRef(ref, cwd);
      return ref;
    } catch {}
  }
  throw new Error('기준 브랜치를 찾지 못했습니다. --base <sha|branch>로 지정해 주세요.');
}

function openProject(root: string): Project {
  const tsconfig = path.join(root, 'tsconfig.json');
  if (!fs.existsSync(tsconfig))
    return new Project({ compilerOptions: { jsx: ts.JsxEmit.Preserve, allowJs: true, strict: true } });
  // A root tsconfig with only `references` (Vite templates) sets no jsx, and then .tsx imports never resolve:
  // parent lookup and indirect server-code detection silently stop at the first file. Fill in what is missing.
  const extra: ts.CompilerOptions = { jsx: ts.JsxEmit.Preserve, allowJs: true };
  const found = tsconfigPaths(root);
  if (found) Object.assign(extra, { baseUrl: found.base, paths: found.paths });
  return new Project({ tsConfigFilePath: tsconfig, skipAddingFilesFromTsConfig: true, compilerOptions: extra });
}

const safeId = (id: string) => id.replace(/[^\w.-]+/g, '~');
const short = (sha: string) => sha.slice(0, 7);

export async function run(o: RunOptions): Promise<number> {
  // a tool inside a build (e.g. a PostCSS loader) can reject outside our awaits; one bad component must not
  // take down the run and leave the PR without a comment
  const onStray = (e: unknown) => {
    process.stderr.write(`⚠ 처리되지 않은 오류(계속 진행): ${String((e as any)?.message ?? e).split('\n')[0]}\n`);
  };
  process.on('unhandledRejection', onStray);
  try {
    return await runInner(o);
  } finally {
    process.off('unhandledRejection', onStray);
  }
}

async function runInner(o: RunOptions): Promise<number> {
  const t0 = Date.now();
  const CONCURRENCY = Math.max(1, o.concurrency ?? Math.min(4, Math.max(2, os.availableParallelism())));
  const timings: Record<string, number> = {};
  let lapAt = t0;
  /** add the time since the last lap to a phase */
  const lap = (phase: string) => {
    const now = Date.now();
    timings[phase] = (timings[phase] ?? 0) + now - lapAt;
    lapAt = now;
  };
  // write to the stream directly: bundling silences console.log while Vite runs, and builds now overlap
  const out = o.json ? process.stderr : process.stdout;
  const log = (...a: unknown[]) => {
    out.write(`${a.map(String).join(' ')}\n`);
  };
  const projectRoot = canonical(o.root ?? process.cwd());
  const repoTop = topLevel(projectRoot);
  const base = o.base ?? defaultBase(repoTop);
  const head = o.head ?? 'HEAD';
  const baseSha = resolveRef(base, repoTop);
  const headSha = resolveRef(head, repoTop);
  const mb = mergeBase(baseSha, headSha, repoTop);

  log(`▸ screenpin ${VERSION}`);
  log(`▸ base ${short(baseSha)} → head ${short(headSha)} (merge-base ${short(mb)})`);
  if (projectRoot !== repoTop) log(`▸ project ${toPosix(path.relative(repoTop, projectRoot))}`);

  const config = await loadConfig(projectRoot);
  if (config) log(`▸ config: ${path.relative(projectRoot, config.file)}`);
  const all = changedFiles(mb, headSha, repoTop);
  const ui = all.filter((f) => {
    if (f.status === 'D' || !UI_EXTENSIONS.test(f.path)) return false;
    const abs = path.join(repoTop, f.path);
    if (!isInside(abs, projectRoot)) return false;
    const rel = toPosix(path.relative(projectRoot, abs));
    return !DEFAULT_EXCLUDE.some((re) => re.test(rel)) && !(config?.exclude ?? []).some((re) => re.test(rel));
  });
  log(`▸ changed files: ${all.length} (화면 ${ui.length})`);

  const outRoot = path.resolve(o.out ?? path.join(projectRoot, '.pr-artifact'));
  fs.rmSync(path.join(outRoot, 'components'), { recursive: true, force: true });
  fs.mkdirSync(outRoot, { recursive: true });

  const ctx = loadProject(projectRoot);
  ctx.config = config;
  const cacheDir = o.cacheDir ? path.resolve(o.cacheDir) : undefined;
  const keyFor = (c: Candidate, sf: SourceFile) =>
    cacheKey({
      version: VERSION,
      id: c.id,
      exportName: c.exportName,
      sf,
      projectRoot,
      extraFiles: [ctx.globalCss, config?.file, config?.decorator, ...(config?.css ?? [])],
    });
  const manifest: Manifest = {
    schema_version: '1.0',
    tool: { name: 'screenpin', version: VERSION },
    generated_at: new Date().toISOString(),
    repo_root: repoTop,
    project_root: projectRoot,
    base_sha: baseSha,
    head_sha: headSha,
    merge_base: mb,
    framework: { react: ctx.reactVersion, next: ctx.installed('next'), tailwind: ctx.installed('tailwindcss') },
    components: [],
    omitted: [],
    checklist: [],
    duration_ms: 0,
  };

  const repo = o.repo ?? process.env.GITHUB_REPOSITORY;
  if (!ui.length) {
    log('▸ UI 변경 없음');
    manifest.duration_ms = Date.now() - t0;
    fs.writeFileSync(path.join(outRoot, 'manifest.json'), JSON.stringify(manifest, null, 2));
    if (o.comment && o.pr && repo) await postComment(o, repo, renderNoUiComment(repo, o.pr, headSha, VERSION), log);
    if (o.json) process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    log(`✔ done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return 0;
  }

  lap('diff');
  const ranges = changedRanges(mb, headSha, repoTop, ui);
  const project = openProject(projectRoot);
  const files = new Map<string, { sf: SourceFile; isNew: boolean }>();
  for (const f of ui) {
    const abs = path.join(repoTop, f.path);
    files.set(abs, { sf: project.addSourceFileAtPath(abs), isNew: f.status === 'A' });
  }
  project.resolveSourceFileDependencies();

  const found: Candidate[] = [];
  // per component: what the rules need after the render step
  const statesById = new Map<string, ReturnType<typeof generateStates>>();
  const ruleInputs = new Map<string, { c: Candidate; sf: SourceFile; providers: string[] }>();
  for (const f of ui) {
    const abs = path.join(repoTop, f.path);
    found.push(...findCandidates(files.get(abs)!.sf, ranges.get(f.path) ?? [], { maxPerFile: 3 }));
  }
  const { kept, omitted } = rankCandidates(found, o.max);
  manifest.omitted = omitted.map((c) => ({
    id: c.id,
    file: toPosix(path.relative(projectRoot, c.file)),
    changed_lines: c.changedLines,
  }));
  log(`▸ components detected (${kept.length}${omitted.length ? `, ${omitted.length}개 생략` : ''})`);

  // workDir은 Vite가 대상 프로젝트의 node_modules를 해석할 수 있도록 항상 projectRoot 내부에 위치해야 함
  const workRoot = isInside(outRoot, projectRoot)
    ? path.join(outRoot, '.work')
    : path.join(projectRoot, `.screenpin-work-${process.pid}`);

  try {
    const built: ManifestComponent[] = [];
    const flushBundle = orderedLog(log);
    await pool(kept, CONCURRENCY, async (c, i) => {
      const buf: string[] = [];
      const log = (line: string) => {
        buf.push(line);
      };
      const entry = files.get(c.file)!;
      const rel = toPosix(path.relative(projectRoot, c.file));
      const cls = classify(entry.sf, { root: projectRoot });
      const outDir = path.join(outRoot, 'components', safeId(c.id));
      const m: ManifestComponent = {
        id: c.id,
        file: rel,
        export_name: c.exportName,
        display_name: c.displayName,
        kind: c.kind,
        status: 'fallback',
        classify: cls.kind,
        classify_reason: cls.reason,
        classify_detail: cls.detail,
        providers: cls.providers,
        changed_lines: c.changedLines,
        file_level: c.fileLevel,
        is_new: entry.isNew,
        states: [...UI_STATES],
        state_coverage: [],
        props_schema: applyLiteralHints(propsSchema(c.fn), literalHints(c.fn)),
        bundle: null,
        error: null,
        warnings: [],
        render: { checked: false, states: [] },
      };
      log(`  ${i + 1}. ${c.displayName.padEnd(22)} ${rel}${entry.isNew ? ' (new)' : ''}`);
      log(`     ├ classify: ${cls.kind}${cls.kind === 'isolatable' ? '' : ` (${cls.reason})`}`);
      const endpoints = fetchEndpoints(entry.sf);
      const states = generateStates(m.props_schema, cls.providers, inferApiMocksDeep(entry.sf), endpoints);
      if (endpoints.length) log(`     ├ API mock: ${endpoints.map((e) => `${e.prefix} (${e.typeName})`).join(', ')}`);
      statesById.set(c.id, states);
      m.state_coverage = states.coverage;

      const cacheable = Boolean(cacheDir && ctx.reactVersion && cls.kind !== 'needs_app_shell');
      if (cacheable) m.cache_key = keyFor(c, entry.sf);
      const hit: CacheMeta | null = cacheable ? restore(cacheDir!, m.cache_key!, outDir) : null;
      const fallback = (code: string, reason: string, detail?: string, partials?: FallbackPartial[]) => {
        m.error = { code, message: reason };
        if (detail) m.classify_detail = detail;
        writeFallback(outDir, {
          componentName: c.displayName,
          file: rel,
          code,
          reason,
          detail,
          previewUrl: o.previewUrl,
          partials,
        });
        const bytes = fs.statSync(path.join(outDir, 'index.html')).size;
        m.bundle = { path: toPosix(path.relative(outRoot, path.join(outDir, 'index.html'))), bytes, ms: 0 };
      };
      /**
       * Partial reproduction: a server component cannot render without the app, but the
       * 'use client' children it renders can. Bundle each on its own (state fixtures from
       * its own props) and inline them under the fallback card. Children that fail to
       * bundle are skipped; with none left the plain card stays.
       */
      const attemptPartials = async (): Promise<FallbackPartial[]> => {
        const partials: FallbackPartial[] = [];
        for (const child of findClientChildren(entry.sf, { root: projectRoot })) {
          const childStates = generateStates(
            applyLiteralHints(propsSchema(child.fn), literalHints(child.fn)),
            child.providers,
            inferApiMocksDeep(child.sf),
          );
          const res = await bundleComponent(
            { file: child.file, exportName: child.exportName, displayName: child.name },
            ctx,
            {
              outDir: path.join(outDir, 'partial', safeId(child.name)),
              workDir: path.join(workRoot, `${safeId(c.id)}-partial-${safeId(child.name)}`),
              timeoutMs: o.timeoutSec * 1000,
              keepWorkDir: o.keep,
              states: childStates,
            },
          );
          if (!res.ok) {
            log(`     ○ 클라이언트 자식 ${child.name} 부분 번들 실패: ${res.code}`);
            continue;
          }
          partials.push({
            name: child.name,
            file: toPosix(child.relFile),
            html: fs.readFileSync(res.htmlPath, 'utf8'),
          });
          m.partial = [
            ...(m.partial ?? []),
            { name: child.name, file: toPosix(child.relFile), export_name: child.exportName },
          ];
          m.warnings.push(...res.warnings.map((w) => `${child.name}: ${w}`));
        }
        // the partial bundles live inside the card (srcdoc); drop the loose copies
        fs.rmSync(path.join(outDir, 'partial'), { recursive: true, force: true });
        return partials;
      };

      if (!ctx.reactVersion) {
        fallback('E_NOT_REACT', '프로젝트에서 react를 찾지 못했습니다 (v1은 React·Next.js만 지원)');
        log('     └ fallback: React 프로젝트가 아닙니다');
      } else if (cls.kind === 'needs_app_shell') {
        const partials = await attemptPartials();
        fallback('E_SERVER_ONLY', `${ERROR_COPY.E_SERVER_ONLY} (${cls.reason})`, cls.detail, partials);
        log(
          partials.length
            ? `     └ fallback: 폴백 카드 + 클라이언트 경계 부분 렌더 ${partials.map((x) => x.name).join(', ')}`
            : '     └ fallback: 폴백 카드',
        );
      } else if (hit) {
        m.status = 'ready';
        m.cached = true;
        m.bundle = { path: toPosix(path.relative(outRoot, path.join(outDir, 'index.html'))), ...hit.bundle };
        m.warnings = hit.warnings;
        m.render = hit.render as ManifestComponent['render'];
        m.wrapped_by = hit.wrapped_by;
        m.needs_parent = hit.needs_parent;
        m.unstyled = hit.unstyled;
        log('     └ cache ✓ 이전 실행의 번들·렌더 결과 재사용');
      } else {
        const res = await bundleComponent({ file: c.file, exportName: c.exportName, displayName: c.displayName }, ctx, {
          outDir,
          workDir: path.join(workRoot, safeId(c.id)),
          timeoutMs: o.timeoutSec * 1000,
          keepWorkDir: o.keep,
          states,
        });
        if (res.ok) {
          m.status = 'ready';
          m.bundle = { path: toPosix(path.relative(outRoot, res.htmlPath)), bytes: res.bytes, ms: res.ms };
          m.warnings = res.warnings;
          const cov = states.coverage.map((x) => `${x.state} ${x.effective ? '✓' : '✗'}`).join(' ');
          log(`     ├ states: ${cov}`);
          log(`     └ bundle ✓ ${(res.bytes / 1024).toFixed(0)} KB · ${(res.ms / 1000).toFixed(1)}s`);
        } else {
          const partials = res.code === 'E_SERVER_ONLY' ? await attemptPartials() : undefined;
          fallback(
            res.code,
            `${ERROR_COPY[res.code]} ${res.message}`.trim(),
            res.code === 'E_SERVER_ONLY' ? serverOnlyDetail(res.message) : undefined,
            partials,
          );
          if (res.code === 'E_SERVER_ONLY') m.classify = 'needs_app_shell';
          log(`     └ bundle ✗ ${res.code} · ${res.message.slice(0, 120)}`);
        }
      }
      built[i] = m;
      ruleInputs.set(m.id, { c, sf: entry.sf, providers: cls.providers });
      flushBundle(i, buf);
    });
    manifest.components.push(...built);
  } finally {
    if (!o.keep) fs.rmSync(workRoot, { recursive: true, force: true });
  }

  /**
   * A compound piece (`PopoverTrigger` must be used within `Popover`) cannot render alone. Find the parent it
   * names, bundle again inside it, and keep that result when the default state renders; otherwise say so plainly.
   */
  const appProviders = ctx.reactVersion ? layoutProviders(ctx) : [];
  // Tailwind alone emits a few hundred rules; under this the app's CSS almost certainly did not load
  const UNSTYLED_RULES = 20;
  const expectsStyles =
    Boolean(ctx.globalCss) ||
    Boolean(ctx.config?.css.length) ||
    ['tailwindcss', '@tailwindcss/postcss', '@tailwindcss/vite'].some((d) => ctx.has(d));
  const NEEDS_PROVIDER = /(provider|adapter|context)/i;
  /**
   * A piece that needs a parent (`PopoverTrigger` must be used within `Popover`) or an app-wide provider
   * (`nuqs requires an adapter`) cannot render alone. Retry inside the app's layout providers and/or the named
   * parent; keep the first result whose default state renders, otherwise say plainly what it needs.
   */
  const retryInParent = async (
    x: ManifestComponent,
    rb: Exclude<Awaited<ReturnType<typeof openBrowser>>, { error: string }>,
    html: string,
    log: (line: string) => void,
  ) => {
    const first = x.render.states.find((r) => r.state === 'default' && r.status === 'error');
    if (!first) return;
    const parent = parentFromError(first.message);
    if (!parent && !NEEDS_PROVIDER.test(first.message ?? '')) return;
    const input = ruleInputs.get(x.id);
    if (!input) return;
    const own = input.c.exportName === 'default' ? x.display_name : input.c.exportName;
    const ref =
      parent === UNNAMED_ROOT
        ? parentByPrefix(input.sf, own)
        : parent
          ? (findParent(input.sf, parent) ?? parentByPrefix(input.sf, own))
          : null;
    if (parent) x.needs_parent = parent === UNNAMED_ROOT ? (ref?.exportName ?? 'Root') : parent;
    const piece =
      ref && !(ref.from === input.c.file && ref.exportName === input.c.exportName)
        ? [{ from: ref.from, exportName: ref.exportName, open: true }]
        : [];
    const attempts = [...(piece.length ? [piece] : []), ...(appProviders.length ? [[...appProviders, ...piece]] : [])];
    if (!attempts.length) {
      log(`     ○ 단독 렌더 불가: ${parent ? `부모 \`${parent}\`` : '앱 Provider'}를 찾지 못했습니다`);
      if (!parent) x.needs_parent = 'App Provider';
      return;
    }
    const workBase = isInside(outRoot, projectRoot)
      ? path.join(outRoot, '.work')
      : path.join(projectRoot, `.screenpin-work-${process.pid}`);
    for (const [k, wrap] of attempts.entries()) {
      const label = wrap.map((w) => (w.exportName === 'default' ? path.basename(w.from) : w.exportName)).join(' › ');
      const workDir = path.join(workBase, `${safeId(x.id)}-wrap${k}`);
      try {
        const res = await bundleComponent(
          { file: input.c.file, exportName: input.c.exportName, displayName: input.c.displayName, wrap },
          ctx,
          { outDir: path.dirname(html), workDir, timeoutMs: o.timeoutSec * 1000, states: statesById.get(x.id) },
        );
        if (!res.ok) {
          log(`     ○ ${label} 안에서 번들 실패: ${res.code}`);
          continue;
        }
        const again = await renderStates(rb, res.htmlPath, x.states, {
          screenshotDir: path.join(path.dirname(html), 'shots'),
          artifactRoot: outRoot,
        });
        if (again.find((r) => r.state === 'default')?.status !== 'ok') {
          log(`     ○ ${label} 안에서도 렌더되지 않았습니다`);
          continue;
        }
        x.render = { checked: true, states: again };
        x.bundle = {
          path: toPosix(path.relative(outRoot, res.htmlPath)),
          bytes: res.bytes,
          ms: (x.bundle?.ms ?? 0) + res.ms,
        };
        x.wrapped_by = label;
        x.needs_parent = undefined;
        x.warnings.push(`단독으로는 렌더되지 않아 ${label} 안에서 렌더했습니다`);
        log(
          `     ↳ ${label} 안에서 다시 렌더: ${again.map((r) => `${r.state} ${r.status === 'ok' ? '✓' : r.status === 'blank' ? '○' : '✗'}`).join(' ')}`,
        );
        return;
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    }
    if (!parent) x.needs_parent = 'App Provider';
  };

  lap('bundle');
  // Render check: open each bundle once and step through the states (spec FR-04 acceptance)
  let renderNote = { checked: false, text: '--no-render' };
  const toRender = manifest.components.filter((x) => x.status === 'ready' && !x.cached);
  if (o.render !== false && toRender.length) {
    const rb = await openBrowser();
    if ('error' in rb) {
      renderNote = { checked: false, text: rb.error };
      log(`▸ render: 건너뜀 — ${rb.error}`);
    } else {
      renderNote = { checked: true, text: rb.label };
      log(`▸ render: ${rb.label}`);
      try {
        const flushRender = orderedLog(log);
        await pool(toRender, CONCURRENCY, async (x, i) => {
          const buf: string[] = [];
          const log = (line: string) => {
            buf.push(line);
          };
          const html = path.join(outRoot, x.bundle!.path);
          const res = await renderStates(rb, html, x.states, {
            screenshotDir: path.join(path.dirname(html), 'shots'),
            artifactRoot: outRoot,
          });
          x.render = { checked: true, states: res };
          const mark = { ok: '✓', blank: '○', error: '✗' } as const;
          log(`  ${x.display_name.padEnd(22)} ${res.map((r) => `${r.state} ${mark[r.status]}`).join(' ')}`);
          for (const r of res.filter((y) => y.status === 'error'))
            log(`     ✗ ${r.state}: ${(r.message ?? '').slice(0, 140)}`);
          await retryInParent(x, rb, html, log);
          const rules = x.render.states.find((r) => r.status === 'ok')?.styleRules;
          if (rules !== undefined && rules < UNSTYLED_RULES && expectsStyles) {
            x.unstyled = true;
            x.warnings.push(`CSS 규칙이 ${rules}개뿐이라 스타일 없이 그려진 것 같습니다`);
            log(`     ⚠ 스타일 없이 그려진 것 같습니다 (CSS 규칙 ${rules}개)`);
          }
          flushRender(i, buf);
        });
      } finally {
        await rb.browser.close();
      }
    }
  }

  lap('render');
  if (cacheDir)
    for (const x of manifest.components)
      if (x.cache_key && !x.cached && x.status === 'ready' && x.render.checked)
        store(cacheDir, x.cache_key, path.join(outRoot, path.dirname(x.bundle!.path)), {
          bundle: { bytes: x.bundle!.bytes, ms: x.bundle!.ms },
          warnings: x.warnings,
          render: x.render,
          wrapped_by: x.wrapped_by,
          needs_parent: x.needs_parent,
          unstyled: x.unstyled,
        });
  // keyless checklist: static rules on the source plus what the render step saw (spec FR-05)
  const findings: Finding[] = [];
  for (const m of manifest.components) {
    const input = ruleInputs.get(m.id);
    if (!input) continue;
    findings.push(
      ...runRules({
        sf: input.sf,
        fn: input.c.fn,
        component: m.display_name,
        providers: input.providers,
        // state fixtures only mean something for components that actually render in isolation
        coverage: m.status === 'ready' ? m.state_coverage : undefined,
        // a piece that needs a parent we could not supply is a tool limit, not a product bug
        render: m.render.checked && !m.needs_parent ? m.render.states : undefined,
      }),
    );
  }
  const ranked = rankFindings(findings, 10);
  manifest.checklist = ranked.map((f) => ({ ...f, file: toPosix(path.relative(projectRoot, f.file)) }));
  if (ranked.length) {
    const count = (sev: string) => ranked.filter((f) => f.severity === sev).length;
    log(`▸ checklist: ${ranked.length} items (${count('high')} high, ${count('medium')} medium, ${count('low')} low)`);
    for (const f of manifest.checklist) log(`  ${f.severity.padEnd(6)} ${f.file}:${f.line}  ${f.title}`);
  } else log('▸ checklist: 0 items');

  lap('rules');
  const ready = manifest.components.filter((x) => x.status === 'ready');
  manifest.duration_ms = Date.now() - t0;
  manifest.timings = timings;
  log(
    `▸ timings: ${Object.entries(timings)
      .map(([k, v]) => `${k} ${(v / 1000).toFixed(1)}s`)
      .join(' · ')}`,
  );
  fs.writeFileSync(path.join(outRoot, 'manifest.json'), JSON.stringify(manifest, null, 2));
  log(
    `▸ bundle ${ready.length}/${manifest.components.length} ok (${(ready.reduce((n, x) => n + (x.bundle?.bytes ?? 0), 0) / 1024).toFixed(0)} KB)`,
  );
  log(`▸ artifacts → ${outRoot}`);
  for (const x of manifest.components) if (x.bundle) log(`  · ${x.display_name}: ${path.join(outRoot, x.bundle.path)}`);

  // hosted viewer: one link per run instead of "download the artifact zip". A failed upload never fails the run.
  let viewerUrl: string | undefined;
  const uploadToken = envValue('UPLOAD_TOKEN');
  if (o.upload && uploadToken && manifest.components.length) {
    try {
      const up = await uploadRun({
        api: o.upload,
        token: uploadToken,
        repo: repo ?? 'local/repo',
        pr: o.pr ?? 0,
        sha: headSha,
        outRoot,
        manifest,
        linkDays: o.linkDays,
        linkHours: o.linkHours,
        linkPassword: envValue('LINK_PASSWORD'),
      });
      viewerUrl = up.viewerUrl;
      log(
        `▸ viewer: ${up.files}개 파일 (${(up.bytes / 1024 / 1024).toFixed(1)}MB) 업로드 → ${viewerUrl.split('?')[0]}`,
      );
    } catch (e) {
      log(`⚠ 뷰어 업로드를 건너뜁니다: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
    }
  } else if (o.upload && !uploadToken) log('⚠ --upload에는 SCREENPIN_UPLOAD_TOKEN 환경변수가 필요합니다');

  if (o.comment || o.dryRun) {
    const runUrl =
      process.env.GITHUB_RUN_ID && process.env.GITHUB_REPOSITORY
        ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
        : undefined;
    let history: string[] = [];
    try {
      history = git(['log', '--format=%H', '-n', '3', headSha], repoTop).trim().split('\n').filter(Boolean);
    } catch {}
    const components: CommentComponent[] = manifest.components.map((x) => ({
      name: x.display_name,
      file: x.file,
      change: x.is_new
        ? '**신규**'
        : x.file_level
          ? `파일 변경 ${x.changed_lines}줄`
          : `렌더 영역 ${x.changed_lines}줄`,
      status: x.status,
      render: x.render.checked
        ? {
            checked: true,
            failed: x.render.states.filter((r) => r.status === 'error').map((r) => r.state),
            needsParent: x.needs_parent,
            wrappedBy: x.wrapped_by,
            unstyled: x.unstyled,
            blank: x.render.states.filter((r) => r.status === 'blank').map((r) => r.state),
          }
        : undefined,
      reason:
        x.status === 'fallback'
          ? x.classify === 'needs_app_shell'
            ? x.classify_reason
            : (x.error?.code ?? '')
          : undefined,
      states:
        x.status === 'ready' ? x.state_coverage.map((c) => ({ state: c.state, effective: c.effective })) : undefined,
      // route groups put parentheses in ids, which would end a markdown link early
      link: viewerUrl
        ? `${viewerUrl}#c=${encodeURIComponent(x.id).replace(/\(/g, '%28').replace(/\)/g, '%29')}`
        : x.status === 'fallback'
          ? o.previewUrl
          : runUrl,
      linkLabel: viewerUrl
        ? '뷰어에서 보기'
        : x.status === 'fallback'
          ? o.previewUrl
            ? 'Preview에서 보기'
            : undefined
          : runUrl
            ? '아티팩트 받기'
            : undefined,
    }));
    const body = renderComment({
      repo: repo ?? 'local/repo',
      pr: o.pr ?? 0,
      headSha,
      branch: process.env.GITHUB_HEAD_REF,
      baseBranch: process.env.GITHUB_BASE_REF,
      durationMs: Date.now() - t0,
      components,
      omitted: omitted.length,
      artifactsUrl: runUrl,
      history,
      viewerUrl,
      renderNote,
      configFile: ctx.config ? path.relative(projectRoot, ctx.config.file) : undefined,
      checklist: manifest.checklist.map((f) => {
        const fromRepo = toPosix(path.relative(repoTop, path.join(projectRoot, f.file)));
        return {
          severity: f.severity,
          title: f.title,
          location: `${path.basename(f.file)}:${f.line}`,
          locationUrl: repo
            ? `${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repo}/blob/${headSha}/${fromRepo}#L${f.line}`
            : undefined,
          suggestion: f.evidence ? `${f.suggestion} (${f.evidence})` : f.suggestion,
        };
      }),
      version: VERSION,
      issuesUrl: 'https://github.com/paul9172-star/screenpin/issues',
    });
    fs.writeFileSync(path.join(outRoot, 'comment.md'), body);
    if (o.dryRun)
      log(
        `▸ dry-run: 코멘트를 ${toPosix(path.relative(process.cwd(), path.join(outRoot, 'comment.md')))}에 저장했습니다 (게시 안 함)`,
      );
    else if (!o.pr || !repo) log('▸ 코멘트 생략: --pr 번호와 저장소(GITHUB_REPOSITORY 또는 --repo)가 필요합니다');
    else await postComment(o, repo, body, log);
  }

  if (o.json) process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  log(`✔ done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return 0;
}

async function postComment(o: RunOptions, repo: string, body: string, log: (...a: unknown[]) => void) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    log('▸ 코멘트 생략: GITHUB_TOKEN이 없습니다');
    return;
  }
  try {
    const res = await upsertComment(commentsApi({ token, repo, pr: o.pr!, apiUrl: process.env.GITHUB_API_URL }), {
      repo,
      pr: o.pr!,
      body,
    });
    log(`▸ PR comment ${res.action} (id ${res.id})`);
  } catch (e) {
    if (e instanceof GitHubApiError && e.code === 'E_PERMISSION') {
      // fork PRs get a read-only token; the artifacts are still produced, so don't fail the check
      log(
        "▸ E_PERMISSION: PR에 코멘트를 달 권한이 없어요. 워크플로의 'pull-requests: write'를 확인해 주세요. 포크 PR이면 아티팩트만 생성됩니다.",
      );
      log(`  ${e.message}`);
      return;
    }
    throw e;
  }
}

/** Run `fn` over `items` with at most `n` in flight. */
async function pool<T>(items: T[], n: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

/** Print each task's buffered lines in task order, as soon as every earlier task has printed. */
function orderedLog(log: (line: string) => void) {
  const done = new Map<number, string[]>();
  let next = 0;
  return (index: number, lines: string[]) => {
    done.set(index, lines);
    while (done.has(next)) {
      for (const line of done.get(next)!) log(line);
      done.delete(next);
      next++;
    }
  };
}
