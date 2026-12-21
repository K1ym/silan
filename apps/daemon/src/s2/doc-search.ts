import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getCompiledRegexSpec, runRegexExecOverClausesWithBudget, type CompiledPatternSpec } from "../../../../packages/cognition/src/regex-guard.ts";
import { S2_HARD_KERNEL_CEILINGS, type S2DocSearchArgs } from "../../../../packages/contracts/src/index.ts";
import { PathGuard, type ResolvedSafePath } from "../../../../packages/ports/src/index.ts";

export const DEFAULT_DOC_SEARCH_EXCLUDE_DIRS = [".git", "node_modules", "dist", ".silan-data", ".venv", "__pycache__"] as const;

export interface S2DocSearchFileHit {
  readonly path: string;
  readonly line: number;
  readonly snippet: string;
  readonly contextBefore?: readonly string[];
  readonly contextAfter?: readonly string[];
}

export interface S2DocSearchFilesParams {
  args: S2DocSearchArgs;
  mountedFolders: readonly string[];
  secretsDir: string;
  kernelDir: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  redactText: (s: string) => string;
  onProgress?: (delta: string) => void;
  forceEngine?: "rg" | "node";
  rgBinary?: string;
}

export interface S2DocSearchFilesResult {
  readonly engine: "rg" | "node";
  readonly hits: S2DocSearchFileHit[];
  readonly truncated: boolean;
  readonly timedOut?: boolean;
}

interface VerifiedFile { checked: ResolvedSafePath; st: fs.Stats; relPosix: string }
interface EngineCtx {
  params: S2DocSearchFilesParams; pathGuard: PathGuard; excludeDirs: readonly string[]; excludeSet: ReadonlySet<string>;
  limit: number; contextLines: number; timeoutMs: number; deadlineMs: number; reportProgress: (delta: string) => void;
  hits: S2DocSearchFileHit[]; truncated: boolean; timedOut: boolean; stopped: boolean;
}

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const SAFE_ENV_NAMES = new Set([".env.example", ".env.sample", ".env.template"]);
const MAX_FILE_BYTES = 2 * 1024 * 1024, MAX_NODE_ENTRIES = 5_000, BINARY_PROBE_BYTES = 8_192;
const rgAvailabilityCache = new Map<string, boolean>();
const cleanEnv = (): NodeJS.ProcessEnv => ({ PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C.UTF-8" });
const toPosix = (p: string): string => p.split(path.sep).join("/");
const isSensitiveDotfile = (n: string): boolean => { const l = n.toLowerCase(); return l === ".env" || (l.startsWith(".env.") && !SAFE_ENV_NAMES.has(l)); };
const hasExcludedSegment = (relPosix: string, excludeSet: ReadonlySet<string>): boolean => relPosix.split("/").some((s) => s.length > 0 && (excludeSet.has(s) || s.startsWith(".silan-")));
const hasHiddenSegment = (relPosix: string): boolean => relPosix.split("/").some((s) => s.startsWith("."));
export function validateGlobSyntax(glob: string): void {
  if (!glob || CONTROL_CHAR_RX.test(glob) || glob.includes("..")) throw new Error("InvalidGlobPattern: invalid glob");
  let braceDepth = 0;
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!;
    if (ch === "\\") { if (i + 1 >= glob.length) throw new Error("InvalidGlobPattern: trailing escape '\\'"); i++; continue; }
    if (ch === "[") {
      let j = i + 1;
      if (j < glob.length && (glob[j] === "!" || glob[j] === "^")) j++;
      const classStart = j;
      let prevChar: string | null = null, closed = false;
      for (; j < glob.length; j++) {
        let c = glob[j]!;
        if (c === "\\" && j + 1 < glob.length) c = glob[++j]!;
        else if (c === "]" && j > classStart) { closed = true; break; }
        if (c === "-" && prevChar !== null && j + 1 < glob.length && glob[j + 1] !== "]") {
          let endC = glob[++j]!;
          if (endC === "\\" && j + 1 < glob.length) endC = glob[++j]!;
          if (prevChar.charCodeAt(0) > endC.charCodeAt(0)) throw new Error("InvalidGlobPattern: reversed character class range");
          prevChar = null; continue;
        }
        prevChar = c;
      }
      if (!closed) throw new Error("InvalidGlobPattern: unclosed '[' character class");
      i = j; continue;
    }
    if (ch === "{") braceDepth++;
    else if (ch === "}") { if (--braceDepth < 0) throw new Error("InvalidGlobPattern: unmatched '}'"); }
  }
  if (braceDepth !== 0) throw new Error("InvalidGlobPattern: unclosed '{' brace expansion");
}
function adaptJsRegexForRg(pattern: string): string {
  let out = "", inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\" && i + 1 < pattern.length) {
      const n = pattern[++i]!;
      if (inClass) out += n === "w" ? "A-Za-z0-9_" : n === "d" ? "0-9" : `\\${n}`;
      else if (n === "w" || n === "W" || n === "d" || n === "D" || n === "b" || n === "B") out += `(?-u:\\${n})`;
      else out += `\\${n}`;
      continue;
    }
    if (!inClass && ch === "[") inClass = true;
    else if (inClass && ch === "]") inClass = false;
    out += ch;
  }
  return out;
}
const truncateUtf16Safe = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : text.slice(0, text.charCodeAt(maxChars - 1) >= 0xd800 && text.charCodeAt(maxChars - 1) <= 0xdbff ? maxChars - 1 : maxChars);
const formatSnippet = (line: string, redactText: (s: string) => string): string =>
  truncateUtf16Safe(redactText(line.length > 65_536 ? truncateUtf16Safe(line, 65_536) : line), 300);

function isRgAvailable(rgBinary: string): boolean {
  const cached = rgAvailabilityCache.get(rgBinary);
  if (cached !== undefined) return cached;
  let ok = false;
  if (rgBinary && !CONTROL_CHAR_RX.test(rgBinary)) { try { ok = spawnSync(rgBinary, ["--version"], { shell: false, env: cleanEnv(), stdio: "ignore", timeout: 2_000 }).status === 0; } catch { ok = false; } }
  if (rgAvailabilityCache.size >= 16) rgAvailabilityCache.clear();
  rgAvailabilityCache.set(rgBinary, ok);
  return ok;
}
function buildExcludeDirs(extra?: readonly string[]): string[] {
  const merged = new Set<string>(DEFAULT_DOC_SEARCH_EXCLUDE_DIRS);
  for (const raw of extra ?? []) {
    if (!raw || raw === "." || CONTROL_CHAR_RX.test(raw) || raw.includes("/") || raw.includes("\\") || raw.includes("..")) throw new Error(`InvalidExcludeDir: unsafe exclude directory '${raw}'`);
    merged.add(raw);
  }
  return [...merged];
}
function matchesFileGlob(relPosix: string, glob: string): boolean {
  const negated = glob.startsWith("!"), raw = negated ? glob.slice(1) : glob;
  const anchored = raw.startsWith("/"), pattern = anchored ? raw.slice(1) : raw;
  if (!pattern) return !negated;
  const ok = path.posix.matchesGlob(relPosix, pattern) || (!anchored && !pattern.includes("/") && path.posix.matchesGlob(path.posix.basename(relPosix), pattern));
  return negated ? !ok : ok;
}
function splitFileLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}
function extractRgLine(linesObj?: { text?: string; bytes?: string }): string | null {
  if (typeof linesObj?.text === "string") return linesObj.text.replace(/\r?\n$/, "");
  if (typeof linesObj?.bytes !== "string") return null;
  const buf = Buffer.from(linesObj.bytes, "base64");
  return buf.subarray(0, BINARY_PROBE_BYTES).includes(0) ? null : buf.toString("utf8").replace(/\r?\n$/, "");
}
function verifyHitFile(pathGuard: PathGuard, absPath: string, excludeSet: ReadonlySet<string>, targetDir?: string): VerifiedFile | null {
  try {
    const checked = pathGuard.resolveAndValidate(absPath);
    const st = fs.lstatSync(checked.canonicalTarget);
    if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1 || st.size > MAX_FILE_BYTES) return null;
    const relPosix = toPosix(path.relative(checked.mount.canonical, checked.canonicalTarget));
    if (!relPosix || relPosix.startsWith("..") || hasExcludedSegment(relPosix, excludeSet) || isSensitiveDotfile(path.posix.basename(relPosix))) return null;
    if (targetDir) {
      const relTarget = toPosix(path.relative(targetDir, checked.canonicalTarget));
      if (!relTarget || relTarget.startsWith("..") || hasHiddenSegment(relTarget)) return null;
    }
    return { checked, st, relPosix };
  } catch { return null; }
}
function loadVerifiedLines(pathGuard: PathGuard, vf: VerifiedFile, cache: Map<string, string[] | null>): string[] | null {
  const key = `${vf.checked.canonicalTarget}\0${vf.st.dev}\0${vf.st.ino}`;
  if (cache.has(key)) return cache.get(key) ?? null;
  let lines: string[] | null = null;
  try {
    const read = pathGuard.readRegularFileChecked(vf.checked, MAX_FILE_BYTES);
    if (read.existed && !read.content.subarray(0, BINARY_PROBE_BYTES).includes(0)) lines = splitFileLines(read.content.toString("utf8"));
  } catch { lines = null; }
  cache.set(key, lines);
  return lines;
}
function pushHit(ctx: EngineCtx, relPosix: string, lineNum: number, lineText: string, lines: readonly string[] | null): boolean {
  if (ctx.hits.length >= ctx.limit) { ctx.truncated = ctx.stopped = true; return false; }
  const { redactText } = ctx.params;
  const snippet = formatSnippet(lineText, redactText), idx = lineNum - 1, safePath = redactText(relPosix);
  ctx.hits.push(
    ctx.contextLines > 0 && lines
      ? { path: safePath, line: lineNum, snippet, contextBefore: lines.slice(Math.max(0, idx - ctx.contextLines), idx).map((l) => formatSnippet(l, redactText)), contextAfter: lines.slice(idx + 1, idx + 1 + ctx.contextLines).map((l) => formatSnippet(l, redactText)) }
      : { path: safePath, line: lineNum, snippet },
  );
  ctx.reportProgress(`doc_search: ${ctx.hits.length} hits`);
  return true;
}

async function runRgOnTarget(ctx: EngineCtx, rgBinary: string, targetDir: string, linesCache: Map<string, string[] | null>): Promise<void> {
  const remainingMs = ctx.deadlineMs - Date.now();
  if (remainingMs <= 0) { ctx.timedOut = ctx.truncated = ctx.stopped = true; return; }
  const { args, signal } = ctx.params;
  const rgQuery = args.mode === "regex" ? adaptJsRegexForRg(args.query) : args.query;
  const rgArgs = [
    "--no-config", "--no-ignore", "--json", "--crlf", "--line-number", "--color=never", "--no-follow", "--max-filesize", "2M", "--sort", "path",
    ...(args.mode === "literal" ? ["--fixed-strings"] : []), args.ignoreCase ? "--ignore-case" : "--case-sensitive",
    ...(args.glob ? [`--glob=${args.glob}`] : []),
    ...ctx.excludeDirs.flatMap((d) => [`--glob=!**/${d}/**`, `--glob=!**/${d}`]),
    "--glob=!**/.*", "--glob=!**/.*/**", "--glob=!**/.silan-*/**", "--glob=!**/.silan-*", "--glob=!**/.env", "--glob=!**/.env.*", "--", rgQuery, ".",
  ];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(rgBinary, rgArgs, { cwd: targetDir, shell: false, env: cleanEnv(), stdio: ["ignore", "pipe", "pipe"] });
    let settled = false, lineBuf = "", errBuf = "";
    const finish = (err?: Error) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", onAbort); err ? reject(err) : resolve(); };
    const kill = () => { try { if (!child.killed) child.kill("SIGKILL"); } catch { /* exited */ } child.stdout.destroy(); child.stderr.destroy(); finish(); };
    const timer = setTimeout(() => { ctx.timedOut = ctx.truncated = ctx.stopped = true; kill(); }, remainingMs); timer.unref?.();
    const onAbort = () => { ctx.truncated = ctx.stopped = true; kill(); };
    if (signal?.aborted) onAbort(); else signal?.addEventListener("abort", onAbort, { once: true });
    const handleLine = (raw: string) => {
      if (ctx.stopped || !raw) return;
      let evt: { type?: string; data?: { path?: { text?: string }; lines?: { text?: string; bytes?: string }; line_number?: number } };
      try { evt = JSON.parse(raw); } catch { return; }
      if (evt.type !== "match" || typeof evt.data?.path?.text !== "string" || typeof evt.data.line_number !== "number" || evt.data.line_number < 1) return;
      const vf = verifyHitFile(ctx.pathGuard, path.isAbsolute(evt.data.path.text) ? evt.data.path.text : path.resolve(targetDir, evt.data.path.text), ctx.excludeSet, targetDir);
      if (!vf) return;
      const lines = ctx.contextLines > 0 ? loadVerifiedLines(ctx.pathGuard, vf, linesCache) : null;
      if (ctx.contextLines > 0 && !lines) return;
      const text = lines ? (lines[evt.data.line_number - 1] ?? extractRgLine(evt.data.lines)) : extractRgLine(evt.data.lines);
      if (text !== null && !pushHit(ctx, vf.relPosix, evt.data.line_number, text, lines)) kill();
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (ctx.stopped) return;
      lineBuf += chunk;
      for (let nl = lineBuf.indexOf("\n"); nl !== -1 && !ctx.stopped; nl = lineBuf.indexOf("\n")) { handleLine(lineBuf.slice(0, nl)); lineBuf = lineBuf.slice(nl + 1); }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { if (errBuf.length < 1024) errBuf += chunk.slice(0, 1024 - errBuf.length); });
    child.on("error", finish);
    child.on("close", (code) => {
      if (!ctx.stopped && lineBuf) handleLine(lineBuf);
      if (!ctx.stopped && code === 2 && /error parsing glob/i.test(errBuf)) { finish(new Error("InvalidGlobPattern: malformed glob syntax")); return; }
      finish();
    });
  });
}

async function runNodeSearch(ctx: EngineCtx, canonicalTargets: readonly string[], regexSpec: CompiledPatternSpec | null): Promise<void> {
  const { args, signal } = ctx.params;
  const budget = { remainingMs: Math.min(ctx.timeoutMs, 2_000), exhausted: false };
  const needle = args.ignoreCase ? args.query.toLowerCase() : args.query;
  let visited = 0;
  const shouldStop = (): boolean => {
    if (ctx.stopped) return true;
    if (signal?.aborted) return (ctx.truncated = ctx.stopped = true);
    if (Date.now() >= ctx.deadlineMs) return (ctx.timedOut = ctx.truncated = ctx.stopped = true);
    return false;
  };
  const scanFile = (vf: VerifiedFile) => {
    const read = ctx.pathGuard.readRegularFileChecked(vf.checked, MAX_FILE_BYTES);
    if (!read.existed || read.content.subarray(0, BINARY_PROBE_BYTES).includes(0)) return;
    const lines = splitFileLines(read.content.toString("utf8"));
    if (args.mode === "literal") {
      for (let i = 0; i < lines.length; i++) {
        if ((i & 511) === 0 && shouldStop()) return;
        const line = lines[i]!;
        if ((args.ignoreCase ? line.toLowerCase() : line).includes(needle) && !pushHit(ctx, vf.relPosix, i + 1, line, lines)) return;
      }
      return;
    }
    for (let s = 0; s < lines.length; s += 256) {
      if (shouldStop()) return;
      budget.remainingMs = Math.min(budget.remainingMs, Math.max(0, ctx.deadlineMs - Date.now()));
      const matches = runRegexExecOverClausesWithBudget(regexSpec!, lines.slice(s, s + 256), budget);
      if (!matches) { ctx.truncated = ctx.stopped = true; if (budget.exhausted || budget.remainingMs <= 1) ctx.timedOut = true; return; }
      for (let j = 0; j < matches.length; j++) { if (matches[j] && !pushHit(ctx, vf.relPosix, s + j + 1, lines[s + j]!, lines)) return; }
    }
  };
  const walk = async (dir: string, targetRoot: string, depth: number): Promise<void> => {
    if (depth > 64 || shouldStop()) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const d of entries) {
      if (shouldStop()) return;
      if (++visited > MAX_NODE_ENTRIES) { ctx.truncated = ctx.stopped = true; return; }
      if ((visited & 63) === 0) { ctx.reportProgress(`doc_search: scanned ${visited} entries`); await new Promise<void>((r) => setImmediate(r)); if (shouldStop()) return; }
      if (d.isSymbolicLink() || d.name.startsWith(".") || ctx.excludeSet.has(d.name)) continue;
      const child = path.join(dir, d.name);
      let st: fs.Stats; try { st = fs.lstatSync(child); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { try { await walk(ctx.pathGuard.resolveAndValidate(child).canonicalTarget, targetRoot, depth + 1); } catch { continue; } }
      else if (st.isFile() && st.nlink === 1 && st.size <= MAX_FILE_BYTES) {
        if (args.glob && !matchesFileGlob(toPosix(path.relative(targetRoot, child)), args.glob)) continue;
        const vf = verifyHitFile(ctx.pathGuard, child, ctx.excludeSet, targetRoot);
        if (vf) { try { scanFile(vf); } catch { /* skip unreadable */ } }
      }
      if (ctx.stopped) return;
    }
  };
  for (const targetDir of canonicalTargets) { if (!shouldStop()) await walk(targetDir, targetDir, 0); }
}

export function validateDocSearchArgs(args: S2DocSearchArgs): { excludeDirs: string[]; regexSpec: CompiledPatternSpec | null } {
  if (args.query.includes("\u0000")) throw new Error("InvalidQuery: query must not contain NUL bytes");
  if (args.glob !== undefined) validateGlobSyntax(args.glob);
  const excludeDirs = buildExcludeDirs(args.excludeDirs);
  const regexSpec = args.mode === "regex" ? getCompiledRegexSpec(args.query, args.ignoreCase ? "i" : "") : null;
  if (args.mode === "regex" && !regexSpec) throw new Error("UnsafeRegexPattern: regex rejected by ReDoS safety guard");
  return { excludeDirs, regexSpec };
}

export async function searchMountedSpaceFiles(params: S2DocSearchFilesParams): Promise<S2DocSearchFilesResult> {
  const { args } = params;
  const { excludeDirs, regexSpec } = validateDocSearchArgs(args);
  const excludeSet = new Set(excludeDirs);

  const pathGuard = new PathGuard({ mountedFolders: params.mountedFolders, secretsDir: params.secretsDir, preimageDir: path.join(params.kernelDir, "preimages"), kernelDir: params.kernelDir });
  let canonicalTargets: string[] = [];
  if (args.subdir !== undefined) {
    const res = pathGuard.resolveAndValidate(args.subdir, { allowMountRoot: true });
    if (!res.exists && res.canonicalTarget !== res.mount.canonical) return { engine: params.forceEngine ?? "node", hits: [], truncated: false };
    if (res.existingStat && !res.existingStat.isDirectory()) throw new Error("InvalidSubdir: subdir is not a directory");
    const relSubdir = toPosix(path.relative(res.mount.canonical, res.canonicalTarget));
    if (!hasExcludedSegment(relSubdir, excludeSet) && !relSubdir.split("/").some(isSensitiveDotfile)) {
      canonicalTargets = [res.canonicalTarget];
    }
  } else {
    canonicalTargets = [...new Set(params.mountedFolders.map((m) => pathGuard.resolveAndValidate(m, { allowMountRoot: true }).canonicalTarget))];
  }
  const rgBinary = params.rgBinary ?? "rg";
  const engine: "rg" | "node" = params.forceEngine ?? (isRgAvailable(rgBinary) ? "rg" : "node");
  if (engine === "rg" && !isRgAvailable(rgBinary)) throw new Error(`RgUnavailable: ripgrep binary '${rgBinary}' is not available`);
  if (canonicalTargets.length === 0) return { engine, hits: [], truncated: false };
  if (params.signal?.aborted) return { engine, hits: [], truncated: true };

  const rawTimeout = typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs) ? Math.floor(params.timeoutMs) : 5_000;
  const timeoutMs = Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchTimeoutMs, Math.max(500, rawTimeout));
  let lastProgressMs = 0;
  const ctx: EngineCtx = {
    params, pathGuard, excludeDirs, excludeSet, timeoutMs, deadlineMs: Date.now() + timeoutMs,
    limit: Math.max(1, Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxDocSearchLimit, Math.floor(args.limit))),
    contextLines: Math.max(0, Math.min(5, Math.floor(args.contextLines))),
    reportProgress: (delta) => { if (!params.onProgress || Date.now() - lastProgressMs < 200) return; lastProgressMs = Date.now(); try { params.onProgress(delta); } catch { /* best-effort */ } },
    hits: [], truncated: false, timedOut: false, stopped: false,
  };
  if (engine === "rg") { const linesCache = new Map<string, string[] | null>(); for (const t of canonicalTargets) { if (!ctx.stopped) await runRgOnTarget(ctx, rgBinary, t, linesCache); } }
  else await runNodeSearch(ctx, canonicalTargets, regexSpec);
  return { engine, hits: ctx.hits, truncated: ctx.truncated, ...(ctx.timedOut ? { timedOut: true } : {}) };
}
