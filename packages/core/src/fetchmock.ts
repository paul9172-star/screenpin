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

/** GET endpoints a component's file requests, with the response schema its code declares. */
export function fetchEndpoints(sf: SourceFile): FetchEndpoint[] {
  const found = new Map<string, FetchEndpoint>();
  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isIdentifier(callee) || callee.getText() !== 'fetch') continue;
    const [urlArg, init] = call.getArguments();
    const prefix = urlPrefix(urlArg);
    if (!prefix || found.has(prefix) || methodOf(init) !== 'GET') continue;
    const scope = call.getFirstAncestor((a) => FUNCTION_KINDS.has(a.getKind()));
    if (!scope) continue;
    const type = jsonTypeAfter(scope, call.getStart());
    if (!type) continue;
    const schema = typeToSchema(type, call);
    if (schema.type !== 'object' && schema.type !== 'array') continue;
    found.set(prefix, { prefix, schema, typeName: type.getText(call).slice(0, 60) });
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
