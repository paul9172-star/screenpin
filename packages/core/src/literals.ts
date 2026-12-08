import { Node as N, type Node, SyntaxKind } from 'ts-morph';
import type { JsonSchema } from './schema';

/**
 * String values a component actually compares its props against:
 *   status === 'pending'   switch (status) { case 'paid': }   ['a', 'b'].includes(kind)   LABELS[status]
 * A `status: string` prop mocked as "진행 중" matches none of them and renders nothing; one of these renders.
 */
export function literalHints(fn: Node | undefined): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!fn || !(N.isFunctionDeclaration(fn) || N.isArrowFunction(fn) || N.isFunctionExpression(fn))) return out;
  const param = fn.getParameters()[0];
  if (!param) return out;

  // local name → prop name: `{ status, kind: k }` destructuring, or `props.status`
  const locals = new Map<string, string>();
  const binding = param.getNameNode();
  let propsName: string | null = null;
  if (N.isObjectBindingPattern(binding)) {
    for (const el of binding.getElements()) {
      const prop = el.getPropertyNameNode()?.getText() ?? el.getName();
      locals.set(el.getName(), prop);
    }
  } else propsName = binding.getText();

  const propOf = (e: Node | undefined): string | null => {
    if (!e) return null;
    if (N.isParenthesizedExpression(e) || N.isAsExpression(e) || N.isNonNullExpression(e) || N.isSatisfiesExpression(e))
      return propOf(e.getExpression());
    if (N.isIdentifier(e)) return locals.get(e.getText()) ?? null;
    if (N.isPropertyAccessExpression(e) && propsName && e.getExpression().getText() === propsName) return e.getName();
    return null;
  };
  const add = (prop: string | null, value: string) => {
    if (!prop || !value || value.length > 60) return;
    out[prop] ??= [];
    const list = out[prop];
    if (!list.includes(value) && list.length < 12) list.push(value);
  };
  const str = (e: Node | undefined) =>
    e && (N.isStringLiteral(e) || N.isNoSubstitutionTemplateLiteral(e)) ? e.getLiteralText() : null;

  for (const node of fn.getDescendants()) {
    if (N.isBinaryExpression(node)) {
      const op = node.getOperatorToken().getKind();
      if (
        op !== SyntaxKind.EqualsEqualsEqualsToken &&
        op !== SyntaxKind.EqualsEqualsToken &&
        op !== SyntaxKind.ExclamationEqualsEqualsToken &&
        op !== SyntaxKind.ExclamationEqualsToken
      )
        continue;
      const [l, r] = [node.getLeft(), node.getRight()];
      const lv = str(l);
      const rv = str(r);
      if (rv !== null) add(propOf(l), rv);
      else if (lv !== null) add(propOf(r), lv);
    } else if (N.isSwitchStatement(node)) {
      const prop = propOf(node.getExpression());
      if (!prop) continue;
      for (const clause of node.getClauses())
        if (N.isCaseClause(clause)) {
          const v = str(clause.getExpression());
          if (v !== null) add(prop, v);
        }
    } else if (N.isCallExpression(node)) {
      // ['a', 'b'].includes(x)
      const callee = node.getExpression();
      if (!N.isPropertyAccessExpression(callee) || callee.getName() !== 'includes') continue;
      const arr = callee.getExpression();
      const prop = propOf(node.getArguments()[0]);
      if (prop && N.isArrayLiteralExpression(arr))
        for (const el of arr.getElements()) {
          const v = str(el);
          if (v !== null) add(prop, v);
        }
    } else if (N.isElementAccessExpression(node)) {
      // LABELS[status] where LABELS is an object literal in this file
      const prop = propOf(node.getArgumentExpression());
      const target = node.getExpression();
      if (!prop || !N.isIdentifier(target)) continue;
      const decl = target.getSymbol()?.getDeclarations()[0];
      let init = decl && N.isVariableDeclaration(decl) ? decl.getInitializer() : undefined;
      while (init && (N.isAsExpression(init) || N.isSatisfiesExpression(init))) init = init.getExpression();
      if (init && N.isObjectLiteralExpression(init))
        for (const p of init.getProperties())
          if (N.isPropertyAssignment(p) || N.isShorthandPropertyAssignment(p)) {
            const name = p.getNameNode();
            add(prop, N.isStringLiteral(name) ? name.getLiteralText() : name.getText());
          }
    }
  }
  return out;
}

/** Give plain `string` props the values the component compares them against, as an enum (first one is used). */
export function applyLiteralHints(schema: JsonSchema, hints: Record<string, string[]>): JsonSchema {
  if (!schema.properties || !Object.keys(hints).length) return schema;
  const properties = { ...schema.properties };
  for (const [prop, values] of Object.entries(hints)) {
    const s = properties[prop];
    if (!s || s.enum || s['x-artifact']) continue;
    const t = Array.isArray(s.type) ? s.type : [s.type];
    if (!t.includes('string')) continue;
    properties[prop] = { ...s, enum: values };
  }
  return { ...schema, properties };
}
