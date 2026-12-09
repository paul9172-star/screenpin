import { Node, type SourceFile, SyntaxKind, type Type } from 'ts-morph';
import { type JsonSchema, typeToSchema } from './schema';

/**
 * Components that load their own data (`fetch('/api/jobs')` in an effect) render only a skeleton when every
 * request hangs. When the code says what the response is (`(await res.json()) as Payload`,
 * `const data: Payload = await res.json()`), that type is enough to answer the request with mock data.
 */
export type FetchEndpoint = { prefix: string; schema: JsonSchema; typeName: string };

const FUNCTION_KINDS = new Set([
  SyntaxKind.ArrowFunction,
  SyntaxKind.FunctionExpression,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.MethodDeclaration,
]);

/** `/api/jobs?x=${a}` → `/api/jobs`; template heads keep their static part. Null for non-path URLs. */
function urlPrefix(arg: Node | undefined): string | null {
  if (!arg) return null;
  let text: string | null = null;
  if (Node.isStringLiteral(arg) || Node.isNoSubstitutionTemplateLiteral(arg)) text = arg.getLiteralValue();
  else if (Node.isTemplateExpression(arg)) text = arg.getHead().getLiteralText();
  if (text == null) return null;
  const prefix = text.split(/[?#]/)[0]!.replace(/\/+$/, '');
  if (!/^(\/|https?:\/\/)/.test(prefix) || prefix.length < 2) return null;
  return prefix;
}

function methodOf(init: Node | undefined): string {
  if (!init || !Node.isObjectLiteralExpression(init)) return 'GET';
  const p = init.getProperty('method');
  const v = p && Node.isPropertyAssignment(p) ? p.getInitializer() : undefined;
  return v && Node.isStringLiteral(v) ? v.getLiteralValue().toUpperCase() : 'GET';
}

/** The declared type of the first `.json()` result after `from` in the same function. */
function jsonTypeAfter(scope: Node, from: number): Type | null {
  const hits: { pos: number; type: Type }[] = [];
  for (const call of scope.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'json' || call.getArguments().length) continue;
    if (call.getStart() < from) continue;
    // (await res.json()) as T  /  res.json() as Promise<T>
    let node: Node = call;
    while (
      node.getParent() &&
      (Node.isAwaitExpression(node.getParent()) || Node.isParenthesizedExpression(node.getParent()))
    )
      node = node.getParent()!;
    const parent = node.getParent();
    let typeNode: Node | undefined;
    if (parent && Node.isAsExpression(parent)) typeNode = parent.getTypeNode();
    else if (parent && Node.isVariableDeclaration(parent)) typeNode = parent.getTypeNode();
    if (!typeNode) continue;
    let type = typeNode.getType();
    if (type.getSymbol()?.getName() === 'Promise') type = type.getTypeArguments()[0] ?? type;
    if (type.isAny() || type.isUnknown()) continue;
    hits.push({ pos: call.getStart(), type });
  }
  hits.sort((a, b) => a.pos - b.pos);
  return hits[0]?.type ?? null;
}

const unwrapPromise = (t: Type): Type => (t.getSymbol()?.getName() === 'Promise' ? (t.getTypeArguments()[0] ?? t) : t);
const useful = (t: Type | undefined | null): t is Type =>
  Boolean(t) && !t!.isAny() && !t!.isUnknown() && !/^(void|undefined|Response|never)$/.test(t!.getText());

/** `async function getJobs(): Promise<Job[]> { const r = await fetch(...); return r.json() }` → Job[] */
function returnTypeOf(scope: Node): Type | null {
  if (
    !(
      Node.isFunctionDeclaration(scope) ||
      Node.isArrowFunction(scope) ||
      Node.isFunctionExpression(scope) ||
      Node.isMethodDeclaration(scope)
    )
  )
    return null;
  const t = unwrapPromise(scope.getReturnType());
  return useful(t) ? t : null;
}

function addEndpoint(found: Map<string, FetchEndpoint>, prefix: string, type: Type, at: Node) {
  if (found.has(prefix)) return;
  const schema = typeToSchema(type, at);
  if (schema.type !== 'object' && schema.type !== 'array') return;
  found.set(prefix, { prefix, schema, typeName: type.getText(at).slice(0, 60) });
}

/** fetch() calls and SWR keys inside one scope (a file, or a function another file exports). */
function endpointsIn(scope: Node, found: Map<string, FetchEndpoint>) {
  for (const call of scope.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isIdentifier(callee)) continue;
    const name = callee.getText();
    if (name === 'fetch') {
      const [urlArg, init] = call.getArguments();
      const prefix = urlPrefix(urlArg);
      if (!prefix || found.has(prefix) || methodOf(init) !== 'GET') continue;
      const fn = call.getFirstAncestor((a) => FUNCTION_KINDS.has(a.getKind()));
      if (!fn) continue;
      // the response type the code states: `as T` / `const x: T =` on .json(), else the function's return type
      const type = jsonTypeAfter(fn, call.getStart()) ?? returnTypeOf(fn);
      if (useful(type)) addEndpoint(found, prefix, type, call);
    } else if (/^use(Suspense)?(Infinite)?Query$/.test(name)) {
      // useQuery<Item[]>({ queryFn: () => fetch(`/api/cart/${id}`).then((r) => r.json()) })
      const typeArg = call.getTypeArguments()[0]?.getType();
      if (!useful(typeArg)) continue;
      const inner = call
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .find((c) => Node.isIdentifier(c.getExpression()) && c.getExpression().getText() === 'fetch');
      const prefix = urlPrefix(inner?.getArguments()[0]);
      if (prefix && inner && methodOf(inner.getArguments()[1]) === 'GET') addEndpoint(found, prefix, typeArg, call);
    } else if (/^useSWR(Immutable)?$/.test(name)) {
      // useSWR<Payload>('/api/jobs', fetcher): the key is the URL the fetcher requests
      const prefix = urlPrefix(call.getArguments()[0]);
      const typeArg = call.getTypeArguments()[0]?.getType();
      if (prefix && useful(typeArg)) addEndpoint(found, prefix, typeArg, call);
    }
  }
}

/** Functions and hooks this scope calls or passes on (`queryFn: getJobs`) that live in other project files. */
function importedCallees(scope: Node): Node[] {
  const out = new Set<Node>();
  const own = scope.getSourceFile();
  const seenNames = new Set<string>();
  for (const id of scope.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const name = id.getText();
    if (seenNames.has(name) || !/^[a-z_$]/i.test(name)) continue;
    const parent = id.getParent();
    // only values: calls, arguments, property values, JSX expressions — not declarations or type names
    if (!parent || Node.isImportSpecifier(parent) || Node.isTypeReference(parent) || Node.isPropertySignature(parent))
      continue;
    let sym = id.getSymbol();
    if (sym?.isAlias()) sym = sym.getAliasedSymbol() ?? sym;
    const decls = sym?.getDeclarations() ?? [];
    if (!decls.length) continue;
    seenNames.add(name);
    for (const d of decls) {
      const file = d.getSourceFile();
      if (file === own || file.isInNodeModules() || file.isDeclarationFile()) continue;
      const body = Node.isVariableDeclaration(d) ? d.getInitializer() : d;
      if (body && FUNCTION_KINDS.has(body.getKind())) out.add(body);
    }
  }
  return [...out];
}

/**
 * GET endpoints a component's file requests, with the response schema its code declares. Follows calls into
 * the project's own modules two levels deep (`useJobs()` → `getJobs()` → fetch), so data hooks
 * (React Query's queryFn, SWR fetchers, custom hooks) are covered when they end in a typed fetch.
 */
export function fetchEndpoints(sf: SourceFile, depth = 2): FetchEndpoint[] {
  const found = new Map<string, FetchEndpoint>();
  endpointsIn(sf, found);
  const seen = new Set<Node>();
  let frontier: Node[] = [sf];
  for (let level = 0; level < depth; level++) {
    const next: Node[] = [];
    for (const scope of frontier)
      for (const fn of importedCallees(scope)) {
        if (seen.has(fn)) continue;
        seen.add(fn);
        endpointsIn(fn, found);
        next.push(fn);
      }
    frontier = next;
  }
  return [...found.values()];
}

/** Mock values travel as JSON: markers made for props (dates, handlers, elements) become plain data. */
export function jsonSafe(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.__sp_date === 'string') return v.__sp_date;
    if (v.__sp_fn || v.__sp_comp) return null;
    if (typeof v.__sp_el === 'string') return typeof v.text === 'string' ? v.text : '';
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  }
  return value;
}
