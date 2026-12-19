#!/usr/bin/env node
/**
 * Shift-left mechanical pre-flight verifier for Silan offline HTML prototypes.
 * Checks:
 *  1. Static gates: 0 vh/dvh/svh/lvh units, 0 external CDN URLs, 0 banned brand terms.
 *  2. Headless Chromium 6-matrix check (1280x800, 728x780, 390x844 x light/dark):
 *     0 console errors, 0 page errors, 0 external requests, 0 horizontal overflow.
 *  3. Mobile drawer clickability hit-test via document.elementFromPoint when #mobileMenuBtn exists.
 *
 * Usage: node scripts/verify-prototype.mjs <path/to/prototype.html> [...]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";

const BANNED_BRAND_TERMS = [
  "活笔记", "活对象", "活剧本", "活文件夹", "待拍板", "拍板",
  "实名溯源", "隐私掌控", "分身委派", "剧本", "擦除",
  "旁注提醒", "多 AI 中继", "做完了", "没做成", "张总", "陈总", "渠道返点",
];

const CHROME_CANDIDATES = [
  process.env.SILAN_CHROME_BIN,
  "/home/ubuntu/.cache/ms-playwright/chromium-1248/chrome-linux-arm64/chrome",
  "/home/ubuntu/.cache/ms-playwright/chromium-1248/chrome-linux/chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
].filter(Boolean);

function findChrome() {
  for (const p of CHROME_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`No headless Chromium binary found. Set SILAN_CHROME_BIN. Checked: ${CHROME_CANDIDATES.join(", ")}`);
}

function runStaticChecks(filePath) {
  const html = fs.readFileSync(filePath, "utf8");
  const errors = [];

  const vhMatches = html.match(/\b\d+(?:\.\d+)?(?:d|s|l)?vh\b/gi) ?? [];
  if (vhMatches.length > 0) {
    errors.push(`Found ${vhMatches.length} forbidden viewport-height unit(s): ${[...new Set(vhMatches)].slice(0, 5).join(", ")}`);
  }

  const extRefs = [
    ...(html.match(/<(?:script|link|img|iframe)[^>]+(?:src|href)=["']https?:\/\/[^"']+["']/gi) ?? []),
    ...(html.match(/@import\s+url\(\s*["']?https?:\/\/[^)"']+/gi) ?? []),
  ];
  if (extRefs.length > 0) {
    errors.push(`Found ${extRefs.length} external CDN/network tag(s): ${extRefs[0].slice(0, 120)}`);
  }

  const bannedRx = new RegExp(BANNED_BRAND_TERMS.join("|"), "g");
  const bannedHits = html.match(bannedRx) ?? [];
  if (bannedHits.length > 0) {
    errors.push(`Found banned brand terms: ${[...new Set(bannedHits)].join(", ")}`);
  }

  return errors;
}

async function launchChrome(chromeBin) {
  const proc = spawn(
    chromeBin,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timer = setTimeout(() => reject(new Error(`Chrome startup timed out:\n${stderr}`)), 15000);
    proc.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}):\n${stderr}`));
    });
  });

  const httpBase = wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
  return { proc, httpBase };
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || "Runtime.evaluate exception");
    }
    return res.result?.value;
  }

  close() {
    this.ws.close();
  }
}

async function openTargetSession(httpBase) {
  const list = await (await fetch(`${httpBase}/json/list`)).json();
  const page = list.find((t) => t.type === "page");
  if (!page?.webSocketDebuggerUrl) throw new Error("No page target found in headless Chromium");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.once("open", res);
    ws.once("error", rej);
  });
  return new CdpSession(ws);
}

async function runBrowserMatrix(filePath, httpBase) {
  const errors = [];
  const fileUrl = `file://${path.resolve(filePath)}`;
  const viewports = [
    { width: 1280, height: 800 },
    { width: 728, height: 780 },
    { width: 390, height: 844 },
  ];
  const themes = ["light", "dark"];

  const cdp = await openTargetSession(httpBase);
  try {
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");

    let consoleErrors = [];
    let pageErrors = [];
    let externalRequests = [];

    cdp.on("Runtime.consoleAPICalled", (p) => {
      if (p.type === "error") consoleErrors.push(p.args?.map((a) => a.value ?? a.description).join(" ") ?? "console.error");
    });
    cdp.on("Runtime.exceptionThrown", (p) => {
      pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || "pageerror");
    });
    cdp.on("Network.requestWillBeSent", (p) => {
      const url = p.request?.url || "";
      if (/^https?:\/\//i.test(url)) externalRequests.push(url);
    });

    for (const vp of viewports) {
      for (const theme of themes) {
        consoleErrors = [];
        pageErrors = [];
        externalRequests = [];

        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: 1,
          mobile: vp.width <= 420,
        });
        await cdp.send("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-color-scheme", value: theme }],
        });

        const loadPromise = new Promise((res) => {
          const handler = () => res();
          cdp.on("Page.loadEventFired", handler);
        });
        await cdp.send("Page.navigate", { url: fileUrl });
        await Promise.race([loadPromise, new Promise((r) => setTimeout(r, 4000))]);
        await new Promise((r) => setTimeout(r, 120));

        await cdp.eval(`(() => {
          const btn = document.querySelector('[data-theme="${theme}"]');
          if (btn) btn.click();
          else document.documentElement.setAttribute('data-theme', '${theme}');
        })()`);
        await new Promise((r) => setTimeout(r, 80));

        const metrics = await cdp.eval(`(() => {
          const sw = document.documentElement.scrollWidth;
          const cw = document.documentElement.clientWidth;
          return { scrollWidth: sw, clientWidth: cw, overflowX: sw > cw };
        })()`);

        const tag = `${vp.width}x${vp.height}/${theme}`;
        if (metrics.overflowX) errors.push(`[${tag}] Horizontal overflow: scrollWidth=${metrics.scrollWidth} > clientWidth=${metrics.clientWidth}`);
        if (consoleErrors.length) errors.push(`[${tag}] Console errors (${consoleErrors.length}): ${consoleErrors[0]}`);
        if (pageErrors.length) errors.push(`[${tag}] Page errors (${pageErrors.length}): ${pageErrors[0]}`);
        if (externalRequests.length) errors.push(`[${tag}] External requests (${externalRequests.length}): ${externalRequests[0]}`);

        // Mobile drawer clickability hit-test (prevents scrim z-index overlay regressions)
        if (vp.width <= 420 && theme === "light") {
          const opened = await cdp.eval(`(() => {
            const menuBtn = document.querySelector('#mobileMenuBtn');
            if (!menuBtn || getComputedStyle(menuBtn).display === 'none') return false;
            menuBtn.click();
            return true;
          })()`);
          if (opened) {
            await new Promise((r) => setTimeout(r, 320));
            const drawerCheck = await cdp.eval(`(() => {
              const target = document.querySelector('.sidebar [data-select-space], .sidebar button, .sidebar a');
              if (!target) return { ok: true };
              const r = target.getBoundingClientRect();
              const cx = r.left + r.width / 2;
              const cy = r.top + r.height / 2;
              const hit = document.elementFromPoint(cx, cy);
              const ok = !!hit && (target.contains(hit) || hit.closest('.sidebar') !== null);
              return { ok, cx: Math.round(cx), cy: Math.round(cy), hitTag: hit?.tagName || 'null', hitId: hit?.id || '', hitClass: hit?.className || '' };
            })()`);
            if (!drawerCheck.ok) {
              errors.push(`[${tag}] Mobile drawer blocked at (${drawerCheck.cx},${drawerCheck.cy})! elementFromPoint hit <${drawerCheck.hitTag}> #${drawerCheck.hitId} .${drawerCheck.hitClass}`);
            }
          }
        }
      }
    }
  } finally {
    cdp.close();
  }
  return errors;
}

async function main() {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error("Usage: node scripts/verify-prototype.mjs <prototype.html> [...]");
    process.exit(2);
  }

  const chromeBin = findChrome();
  const { proc, httpBase } = await launchChrome(chromeBin);
  let failed = 0;

  try {
    for (const rawFile of files) {
      const absFile = path.resolve(rawFile);
      const relFile = path.relative(process.cwd(), absFile);
      const staticErrors = runStaticChecks(absFile);
      const browserErrors = await runBrowserMatrix(absFile, httpBase);
      const allErrors = [...staticErrors, ...browserErrors];

      if (allErrors.length === 0) {
        console.log(`PASS  ${relFile} (static + 6 viewport/theme matrices + mobile hit-test)`);
      } else {
        failed++;
        console.error(`FAIL  ${relFile}`);
        for (const err of allErrors) console.error(`  - ${err}`);
      }
    }
  } finally {
    proc.kill("SIGKILL");
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
