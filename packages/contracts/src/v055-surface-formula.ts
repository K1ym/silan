import { z } from "zod";

// ============================================================================
// Pure Safe Formula Lexer, Parser, Allowlist Validator & Deterministic AST Evaluator
// Zero eval, zero new Function, zero property/member access, bounded length & depth.
// ============================================================================

const FORMULA_CONTROL_CHAR_RX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export const SAFE_SURFACE_FORMULA_MAX_LENGTH = 512;
export const SAFE_SURFACE_FORMULA_MAX_DEPTH = 12;
export const SAFE_SURFACE_FORMULA_MAX_TOKENS = 128;

export const SAFE_SURFACE_FORMULA_FUNCTIONS = [
  "min",
  "max",
  "round",
  "floor",
  "ceil",
  "abs",
  "clamp",
] as const;
export type SafeSurfaceFormulaFunction = (typeof SAFE_SURFACE_FORMULA_FUNCTIONS)[number];

const ALLOWED_MATH_FUNCTIONS = new Set<string>(SAFE_SURFACE_FORMULA_FUNCTIONS);

export const FORBIDDEN_SURFACE_IDENTIFIERS: ReadonlySet<string> = new Set([
  "__proto__",
  "prototype",
  "constructor",
  "eval",
  "Function",
  "globalThis",
  "window",
  "self",
  "global",
  "process",
  "require",
  "import",
  "exports",
  "module",
  "Reflect",
  "Proxy",
  "Object",
  "Array",
  "Math",
  "JSON",
  "Date",
  "RegExp",
  "Promise",
  "Symbol",
  "Error",
  "Buffer",
  "fetch",
  "setTimeout",
  "setInterval",
  "this",
  "super",
  "new",
  "delete",
  "void",
  "typeof",
  "instanceof",
  "in",
  "of",
  "with",
  "class",
  "function",
  "return",
  "throw",
  "try",
  "catch",
  "finally",
  "var",
  "let",
  "const",
  "async",
  "await",
  "yield",
  "arguments",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

const FORMULA_IDENT_RX = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export function isForbiddenSurfaceIdentifier(name: string): boolean {
  return name.startsWith("__") || FORBIDDEN_SURFACE_IDENTIFIERS.has(name);
}

export const FormulaIdentifierSchema = z
  .string()
  .trim()
  .regex(FORMULA_IDENT_RX, "Expected identifier matching [A-Za-z_][A-Za-z0-9_]{0,63}")
  .refine((v) => !isForbiddenSurfaceIdentifier(v), "Forbidden identifier in formula context")
  .refine((v) => !ALLOWED_MATH_FUNCTIONS.has(v), "Identifier collides with reserved math function");

type FormulaTokenKind =
  | "number"
  | "ident"
  | "op"
  | "cmp"
  | "lparen"
  | "rparen"
  | "comma"
  | "question"
  | "colon";

interface FormulaToken {
  kind: FormulaTokenKind;
  value: string;
}

type FormulaAstNode =
  | { kind: "number"; value: number }
  | { kind: "ident"; name: string }
  | { kind: "unary"; op: "+" | "-"; arg: FormulaAstNode }
  | {
      kind: "binary";
      op: "+" | "-" | "*" | "/" | "%" | "<" | "<=" | ">" | ">=" | "==" | "!=";
      left: FormulaAstNode;
      right: FormulaAstNode;
    }
  | { kind: "ternary"; cond: FormulaAstNode; thenBranch: FormulaAstNode; elseBranch: FormulaAstNode }
  | { kind: "call"; fn: SafeSurfaceFormulaFunction; args: FormulaAstNode[] };

export interface SafeSurfaceFormulaValidationResult {
  ok: boolean;
  identifiers: string[];
  error?: string;
}

interface ParsedFormulaInternal {
  ok: true;
  ast: FormulaAstNode;
  identifiers: string[];
}

interface ParsedFormulaFailure {
  ok: false;
  error: string;
}

function tokenizeSurfaceFormula(expr: string): { ok: true; tokens: FormulaToken[] } | ParsedFormulaFailure {
  if (typeof expr !== "string") return { ok: false, error: "Formula must be a string" };
  if (expr.length === 0 || expr.trim().length === 0) return { ok: false, error: "Formula must be non-empty" };
  if (expr.length > SAFE_SURFACE_FORMULA_MAX_LENGTH) {
    return { ok: false, error: `Formula exceeds max length of ${SAFE_SURFACE_FORMULA_MAX_LENGTH} characters` };
  }
  if (FORMULA_CONTROL_CHAR_RX.test(expr)) {
    return { ok: false, error: "Formula contains forbidden control characters" };
  }

  const tokens: FormulaToken[] = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }

    if (tokens.length >= SAFE_SURFACE_FORMULA_MAX_TOKENS) {
      return { ok: false, error: `Formula exceeds max token count (${SAFE_SURFACE_FORMULA_MAX_TOKENS})` };
    }

    if (
      ch === "." ||
      ch === "[" ||
      ch === "]" ||
      ch === "{" ||
      ch === "}" ||
      ch === "`" ||
      ch === "'" ||
      ch === '"' ||
      ch === ";"
    ) {
      return { ok: false, error: `Forbidden syntax character '${ch}' in formula` };
    }

    if (ch >= "0" && ch <= "9") {
      let j = i;
      while (j < expr.length && expr[j] >= "0" && expr[j] <= "9") j += 1;
      if (j < expr.length && expr[j] === ".") {
        if (j + 1 >= expr.length || expr[j + 1] < "0" || expr[j + 1] > "9") {
          return { ok: false, error: "Forbidden trailing decimal or member access '.' in numeric literal" };
        }
        j += 1;
        while (j < expr.length && expr[j] >= "0" && expr[j] <= "9") j += 1;
      }
      if (j < expr.length && (expr[j] === "." || /[A-Za-z_]/.test(expr[j]))) {
        return { ok: false, error: "Malformed numeric literal or forbidden member access" };
      }
      const rawNum = expr.slice(i, j);
      const parsedNum = Number(rawNum);
      if (!Number.isFinite(parsedNum)) {
        return { ok: false, error: `Non-finite numeric literal '${rawNum}'` };
      }
      tokens.push({ kind: "number", value: rawNum });
      i = j;
      continue;
    }

    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
      let j = i + 1;
      while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j])) j += 1;
      const ident = expr.slice(i, j);
      if (ident.length > 64) {
        return { ok: false, error: `Identifier '${ident.slice(0, 24)}...' exceeds 64 chars` };
      }
      if (isForbiddenSurfaceIdentifier(ident)) {
        return { ok: false, error: `Forbidden identifier '${ident}' in formula` };
      }
      tokens.push({ kind: "ident", value: ident });
      i = j;
      continue;
    }

    const two = expr.slice(i, i + 2);
    if (two === "<=" || two === ">=" || two === "==" || two === "!=") {
      if (expr[i + 2] === "=") {
        return { ok: false, error: `Unsupported operator '${two}=' in formula` };
      }
      tokens.push({ kind: "cmp", value: two });
      i += 2;
      continue;
    }

    if (ch === "=") {
      return { ok: false, error: "Assignment '=' is forbidden in formula (use '==' for equality)" };
    }
    if (ch === "<" || ch === ">") {
      tokens.push({ kind: "cmp", value: ch });
      i += 1;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%") {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen", value: ch });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", value: ch });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma", value: ch });
      i += 1;
      continue;
    }
    if (ch === "?") {
      tokens.push({ kind: "question", value: ch });
      i += 1;
      continue;
    }
    if (ch === ":") {
      tokens.push({ kind: "colon", value: ch });
      i += 1;
      continue;
    }

    return { ok: false, error: `Unsupported character '${ch}' in formula` };
  }

  return { ok: true, tokens };
}

function checkFunctionArity(fn: SafeSurfaceFormulaFunction, argCount: number): string | null {
  switch (fn) {
    case "abs":
    case "floor":
    case "ceil":
      return argCount === 1 ? null : `Function '${fn}' expects exactly 1 argument, got ${argCount}`;
    case "round":
      return argCount === 1 || argCount === 2 ? null : `Function 'round' expects 1 or 2 arguments, got ${argCount}`;
    case "clamp":
      return argCount === 3 ? null : `Function 'clamp' expects exactly 3 arguments, got ${argCount}`;
    case "min":
    case "max":
      return argCount >= 2 && argCount <= 8 ? null : `Function '${fn}' expects 2..8 arguments, got ${argCount}`;
  }
}

function parseSurfaceFormulaInternal(
  expr: string,
  allowedIdentifiers?: ReadonlySet<string> | readonly string[],
): ParsedFormulaInternal | ParsedFormulaFailure {
  const lexed = tokenizeSurfaceFormula(expr);
  if (!lexed.ok) return lexed;
  const { tokens } = lexed;
  if (tokens.length === 0) return { ok: false, error: "Formula must be non-empty" };

  const allowedSet =
    allowedIdentifiers === undefined
      ? null
      : allowedIdentifiers instanceof Set
        ? allowedIdentifiers
        : new Set<string>(allowedIdentifiers);

  let pos = 0;
  const usedIdentifiers = new Set<string>();

  const peek = (): FormulaToken | undefined => tokens[pos];
  const consume = (): FormulaToken => tokens[pos++];

  const parseExpr = (depth: number): FormulaAstNode => parseTernary(depth);

  const parseTernary = (depth: number): FormulaAstNode => {
    if (depth > SAFE_SURFACE_FORMULA_MAX_DEPTH) {
      throw new Error(`Formula exceeds max nesting depth of ${SAFE_SURFACE_FORMULA_MAX_DEPTH}`);
    }
    const cond = parseComparison(depth);
    if (peek()?.kind === "question") {
      consume();
      const thenBranch = parseExpr(depth + 1);
      if (peek()?.kind !== "colon") {
        throw new Error("Expected ':' in ternary expression");
      }
      consume();
      const elseBranch = parseExpr(depth + 1);
      return { kind: "ternary", cond, thenBranch, elseBranch };
    }
    return cond;
  };

  const parseComparison = (depth: number): FormulaAstNode => {
    const left = parseAdditive(depth);
    const next = peek();
    if (next?.kind === "cmp") {
      consume();
      const right = parseAdditive(depth);
      if (peek()?.kind === "cmp") {
        throw new Error("Chained comparison operators are not permitted");
      }
      return {
        kind: "binary",
        op: next.value as "<" | "<=" | ">" | ">=" | "==" | "!=",
        left,
        right,
      };
    }
    return left;
  };

  const parseAdditive = (depth: number): FormulaAstNode => {
    let node = parseMultiplicative(depth);
    while (peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume().value as "+" | "-";
      const right = parseMultiplicative(depth);
      node = { kind: "binary", op, left: node, right };
    }
    return node;
  };

  const parseMultiplicative = (depth: number): FormulaAstNode => {
    let node = parseUnary(depth);
    while (peek()?.kind === "op" && (peek()?.value === "*" || peek()?.value === "/" || peek()?.value === "%")) {
      const op = consume().value as "*" | "/" | "%";
      const right = parseUnary(depth);
      node = { kind: "binary", op, left: node, right };
    }
    return node;
  };

  const parseUnary = (depth: number): FormulaAstNode => {
    if (depth > SAFE_SURFACE_FORMULA_MAX_DEPTH) {
      throw new Error(`Formula exceeds max nesting depth of ${SAFE_SURFACE_FORMULA_MAX_DEPTH}`);
    }
    if (peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume().value as "+" | "-";
      const arg = parseUnary(depth + 1);
      return { kind: "unary", op, arg };
    }
    return parsePrimary(depth);
  };

  const parsePrimary = (depth: number): FormulaAstNode => {
    if (depth > SAFE_SURFACE_FORMULA_MAX_DEPTH) {
      throw new Error(`Formula exceeds max nesting depth of ${SAFE_SURFACE_FORMULA_MAX_DEPTH}`);
    }
    const tok = peek();
    if (!tok) throw new Error("Unexpected end of formula");

    if (tok.kind === "number") {
      consume();
      return { kind: "number", value: Number(tok.value) };
    }

    if (tok.kind === "lparen") {
      consume();
      const inner = parseExpr(depth + 1);
      if (peek()?.kind !== "rparen") {
        throw new Error("Expected closing ')'");
      }
      consume();
      return inner;
    }

    if (tok.kind === "ident") {
      consume();
      if (peek()?.kind === "lparen") {
        if (!ALLOWED_MATH_FUNCTIONS.has(tok.value)) {
          throw new Error(`Function '${tok.value}' is not in the pure math allowlist`);
        }
        const fn = tok.value as SafeSurfaceFormulaFunction;
        consume();
        const args: FormulaAstNode[] = [];
        if (peek()?.kind !== "rparen") {
          args.push(parseExpr(depth + 1));
          while (peek()?.kind === "comma") {
            consume();
            args.push(parseExpr(depth + 1));
          }
        }
        if (peek()?.kind !== "rparen") {
          throw new Error(`Expected closing ')' for function '${fn}'`);
        }
        consume();
        const arityErr = checkFunctionArity(fn, args.length);
        if (arityErr) throw new Error(arityErr);
        return { kind: "call", fn, args };
      }

      if (ALLOWED_MATH_FUNCTIONS.has(tok.value)) {
        throw new Error(`Reserved math function '${tok.value}' cannot be used as a bare identifier`);
      }
      if (allowedSet && !allowedSet.has(tok.value)) {
        throw new Error(`Identifier '${tok.value}' is not declared in parameter_tuner inputs`);
      }
      usedIdentifiers.add(tok.value);
      return { kind: "ident", name: tok.value };
    }

    throw new Error(`Unexpected token '${tok.value}' in formula`);
  };

  try {
    const ast = parseExpr(0);
    if (pos !== tokens.length) {
      return { ok: false, error: `Unexpected trailing token '${tokens[pos].value}' in formula` };
    }
    return { ok: true, ast, identifiers: [...usedIdentifiers] };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid formula" };
  }
}

/**
 * Pure syntactic + identifier allowlist validator for declarative `parameter_tuner` formulas.
 * Zero `eval`, zero `new Function`, zero property/member access, bounded length (512) & nesting depth (12).
 */
export function validateSafeSurfaceFormula(
  expr: string,
  allowedIdentifiers?: ReadonlySet<string> | readonly string[],
): SafeSurfaceFormulaValidationResult {
  const res = parseSurfaceFormulaInternal(expr, allowedIdentifiers);
  if (!res.ok) return { ok: false, identifiers: [], error: res.error };
  return { ok: true, identifiers: res.identifiers };
}

function evalAstNode(node: FormulaAstNode, vars: Readonly<Record<string, number>>): number {
  switch (node.kind) {
    case "number":
      return node.value;
    case "ident":
      return Object.prototype.hasOwnProperty.call(vars, node.name) ? vars[node.name] : Number.NaN;
    case "unary": {
      const v = evalAstNode(node.arg, vars);
      return node.op === "-" ? -v : +v;
    }
    case "binary": {
      const l = evalAstNode(node.left, vars);
      const r = evalAstNode(node.right, vars);
      if (!Number.isFinite(l) || !Number.isFinite(r)) return Number.NaN;
      switch (node.op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          return r === 0 ? Number.NaN : l / r;
        case "%":
          return r === 0 ? Number.NaN : l % r;
        case "<":
          return l < r ? 1 : 0;
        case "<=":
          return l <= r ? 1 : 0;
        case ">":
          return l > r ? 1 : 0;
        case ">=":
          return l >= r ? 1 : 0;
        case "==":
          return l === r ? 1 : 0;
        case "!=":
          return l !== r ? 1 : 0;
      }
    }
    case "ternary": {
      const c = evalAstNode(node.cond, vars);
      if (!Number.isFinite(c)) return Number.NaN;
      return c !== 0 ? evalAstNode(node.thenBranch, vars) : evalAstNode(node.elseBranch, vars);
    }
    case "call": {
      const vals = node.args.map((a) => evalAstNode(a, vars));
      if (vals.some((v) => !Number.isFinite(v))) return Number.NaN;
      switch (node.fn) {
        case "min":
          return Math.min(...vals);
        case "max":
          return Math.max(...vals);
        case "abs":
          return Math.abs(vals[0]);
        case "floor":
          return Math.floor(vals[0]);
        case "ceil":
          return Math.ceil(vals[0]);
        case "round": {
          if (vals.length === 1) return Math.round(vals[0]);
          const decimals = Math.min(8, Math.max(0, Math.trunc(vals[1])));
          const factor = 10 ** decimals;
          return Math.round(vals[0] * factor) / factor;
        }
        case "clamp": {
          const [v, lo, hi] = vals;
          const low = Math.min(lo, hi);
          const high = Math.max(lo, hi);
          return Math.min(high, Math.max(low, v));
        }
      }
    }
  }
}

/** Pure deterministic AST evaluator for validated formulas (returns `null` on invalid formula or non-finite result). */
export function evaluateSafeSurfaceFormula(expr: string, values: Readonly<Record<string, number>>): number | null {
  const safeVars: Record<string, number> = Object.create(null) as Record<string, number>;
  const allowedKeys = new Set<string>();
  for (const [k, v] of Object.entries(values)) {
    if (
      FORMULA_IDENT_RX.test(k) &&
      !isForbiddenSurfaceIdentifier(k) &&
      !ALLOWED_MATH_FUNCTIONS.has(k) &&
      Number.isFinite(v)
    ) {
      safeVars[k] = v;
      allowedKeys.add(k);
    }
  }
  const parsed = parseSurfaceFormulaInternal(expr, allowedKeys);
  if (!parsed.ok) return null;
  const out = evalAstNode(parsed.ast, safeVars);
  return Number.isFinite(out) ? (out === 0 ? 0 : out) : null;
}
