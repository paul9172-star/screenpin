import { Node as N, type Node, type Symbol as TsSymbol, type Type } from 'ts-morph';

export type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  format?: string;
  'x-artifact'?: 'richtext' | 'handler' | 'unknown';
  'x-depth-cut'?: true;
};

const MAX_DEPTH = 6;
const REACT_NODE = /\b(ReactNode|ReactElement|ReactChild|ReactPortal|JSX\.Element)\b/;
// React 내장 DOM/ARIA/HTML/SVG 속성 인터페이스에서 상속된 props는 Mock·스키마 오염을 막기 위해 제외
const REACT_DOM_ATTR_INTERFACE = /^(?:.*HTML|.*SVG|DOM|Aria|Ref|Class|AllHTML)?Attributes$/;
const EXTERNAL_REACT_TYPES = /(?:^|\/)(?:@types\/react(?:-dom)?|csstype)\//;

const COMPONENT_TYPE =
  /^(?:ComponentType|ElementType|FunctionComponent|FC|ComponentClass|JSXElementConstructor|ExoticComponent|ForwardRefExoticComponent)$/;

function aliasName(t: Type): string {
  return t.getAliasSymbol()?.getName() ?? t.getSymbol()?.getName() ?? '';
}

/**
 * 프로퍼티의 모든 선언이 React 내장 DOM 속성 인터페이스(.d.ts)에서 온 경우 true.
 * 사용자가 컴포넌트 props에 직접 선언·재선언한 속성은 하나 이상 사용자 파일에 선언되므로 유지된다.
 */
function isBuiltinReactDomProp(prop: TsSymbol): boolean {
  const decls = prop.getDeclarations();
  if (!decls.length) return false;
  return decls.every((d) => {
    const file = d.getSourceFile().getFilePath();
    if (!file.endsWith('.d.ts') && !EXTERNAL_REACT_TYPES.test(file)) return false;
    const parent = d.getParent();
    return Boolean(parent && N.isInterfaceDeclaration(parent) && REACT_DOM_ATTR_INTERFACE.test(parent.getName()));
  });
}

/**
 * Serialise a TypeScript type into JSON Schema (draft 2020-12 subset) for mock generation
 * and the viewer's Props editor. Never throws: anything it cannot read becomes `x-artifact: unknown`.
 */
export function typeToSchema(type: Type, at: Node, depth = 0): JsonSchema {
  try {
    return convert(type, at, depth);
  } catch {
    return { 'x-artifact': 'unknown' };
  }
}

function convert(type: Type, at: Node, depth: number): JsonSchema {
  if (depth > MAX_DEPTH) return { type: 'object', 'x-depth-cut': true };
  if (type.isAny() || type.isUnknown()) return { 'x-artifact': 'unknown' };

  // ReactNode is itself a union, so check it before unions (객체/교차 타입 리터럴 내부 프로퍼티의 ReactNode 언급은 제외)
  const text = type.getText(at);
  if (REACT_NODE.test(aliasName(type)) || (!/[{}]/.test(text) && REACT_NODE.test(text)))
    return { type: 'string', 'x-artifact': 'richtext' };
  // 컴포넌트 타입 prop(`Component?: ComponentType`, `as`)에 객체를 넣으면 React #130이 나므로 비워 기본값이 쓰이게 한다
  if (
    COMPONENT_TYPE.test(aliasName(type)) ||
    (!/[{}]/.test(text) && /^(?:React\.)?(?:ComponentType|ElementType)\b/.test(text))
  )
    return { 'x-artifact': 'unknown' };
  if (type.isBoolean() || type.isBooleanLiteral()) return { type: 'boolean' };
  if (type.isString()) return { type: 'string' };
  if (type.isNumber()) return { type: 'number' };
  if (type.isNull()) return { type: 'null' };
  if (type.isStringLiteral() || type.isNumberLiteral()) return { enum: [type.getLiteralValue()] };

  if (type.isUnion()) {
    let parts = type.getUnionTypes().filter((t) => !t.isUndefined());
    // `boolean` shows up as true | false inside larger unions
    const bools = parts.filter((t) => t.isBooleanLiteral());
    if (bools.length === 2) parts = [...parts.filter((t) => !t.isBooleanLiteral()), bools[0]!];
    if (parts.length && parts.every((t) => t.isStringLiteral() || t.isNumberLiteral())) {
      return { enum: parts.map((t) => t.getLiteralValue()) };
    }
    const list = parts.map((t) => convert(t, at, depth + 1));
    const nullable = list.some((s) => s.type === 'null');
    const rest = list.filter((s) => s.type !== 'null');
    if (!rest.length) return { type: 'null' };
    const one: JsonSchema = rest.length === 1 ? rest[0]! : { anyOf: rest };
    if (!nullable) return one;
    if (one.anyOf) return { anyOf: [...one.anyOf, { type: 'null' }] };
    const t = one.type === undefined ? [] : Array.isArray(one.type) ? one.type : [one.type];
    return t.length ? { ...one, type: [...t, 'null'] } : { anyOf: [one, { type: 'null' }] };
  }

  if (type.isArray() || type.isReadonlyArray?.()) {
    const el = type.getArrayElementType() ?? type.getTypeArguments()[0];
    return { type: 'array', items: el ? convert(el, at, depth + 1) : {} };
  }
  if (type.isTuple())
    return { type: 'array', items: { anyOf: type.getTupleElements().map((t) => convert(t, at, depth + 1)) } };
  if (aliasName(type) === 'Date') return { type: 'string', format: 'date-time' };
  // CSSProperties는 수백 개 CSS 키를 펼쳐 번들 크기와 스타일을 망가뜨리므로 unknown으로 축약
  if (aliasName(type) === 'CSSProperties') return { 'x-artifact': 'unknown' };
  if (type.getCallSignatures().length && !type.getProperties().length) return { 'x-artifact': 'handler' };

  const index = type.getStringIndexType();
  if (index && !type.getProperties().length) {
    return { type: 'object', additionalProperties: convert(index, at, depth + 1) };
  }
  if (type.isObject() || type.isIntersection()) {
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    for (const p of type.getProperties()) {
      const key = p.getName();
      if (key.startsWith('__') || isBuiltinReactDomProp(p)) continue;
      const pType = p.getTypeAtLocation(at);
      const optional = p.isOptional();
      properties[key] = convert(optional ? pType.getNonNullableType() : pType, at, depth + 1);
      if (!optional) required.push(key);
    }
    return { type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) };
  }
  return { 'x-artifact': 'unknown' };
}

/** Props schema for a component function: the type of its first parameter. */
export function propsSchema(fn: Node | undefined): JsonSchema {
  if (!fn || !(N.isFunctionDeclaration(fn) || N.isArrowFunction(fn) || N.isFunctionExpression(fn))) {
    return { type: 'object', properties: {} };
  }
  const param = fn.getParameters()[0];
  if (!param) return { type: 'object', properties: {} };
  return typeToSchema(param.getType(), param);
}
