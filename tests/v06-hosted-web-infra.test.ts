import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildPublicRuntimeConfig,
  deriveClerkIssuerFromPublishableKey,
  handleHostedWebRequest,
  sanitizePublicClerkPublishableKey,
} from "../infra/web/src/worker.ts";
import {
  parseWranglerJsonc,
  stageHostedWebAssets,
  validateHeadersContent,
} from "../infra/web/scripts/prepare-assets.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("HOSTED-INFRA-1: infra/web wrangler.jsonc & _headers match live Cloudflare Workers Static Assets requirements", () => {
  const wranglerRaw = fs.readFileSync(path.join(ROOT, "infra/web/wrangler.jsonc"), "utf8");
  const config = parseWranglerJsonc(wranglerRaw) as {
    $schema?: string;
    name?: string;
    main?: string;
    workers_dev?: boolean;
    assets?: {
      directory?: string;
      binding?: string;
      not_found_handling?: string;
      run_worker_first?: string[];
    };
    vars?: Record<string, string>;
    routes?: Array<{ pattern?: string; custom_domain?: boolean }>;
    env?: {
      preview?: {
        name?: string;
        workers_dev?: boolean;
        preview_urls?: boolean;
        routes?: unknown[];
        vars?: Record<string, string>;
      };
    };
  };

  assert.match(config.$schema ?? "", /wrangler@4/);
  assert.equal(config.name, "silan-app");
  assert.equal(config.main, "./src/worker.ts");
  assert.equal(config.workers_dev, false);
  assert.equal(config.assets?.directory, "./dist");
  assert.equal(config.assets?.binding, "ASSETS");
  assert.equal(config.assets?.not_found_handling, "single-page-application");
  assert.ok(config.assets?.run_worker_first?.includes("/healthz"));
  assert.ok(config.assets?.run_worker_first?.includes("/runtime-config.json"));
  assert.deepStrictEqual(config.routes, [{ pattern: "app.silan.io", custom_domain: true }]);

  // Preview environment must stay isolated from production app.silan.io custom domain
  assert.equal(config.env?.preview?.name, "silan-app-preview");
  assert.equal(config.env?.preview?.workers_dev, true);
  assert.equal(config.env?.preview?.preview_urls, true);
  assert.deepStrictEqual(config.env?.preview?.routes, []);
  assert.equal(config.env?.preview?.vars?.SILAN_WEB_ENV, "preview");

  // Never commit secrets or live secret keys in wrangler.jsonc
  assert.equal(/sk_live_|sk_test_|CLOUDFLARE_API_TOKEN/i.test(wranglerRaw), false);

  const headersRaw = fs.readFileSync(path.join(ROOT, "infra/web/_headers"), "utf8");
  validateHeadersContent(headersRaw);
  assert.match(headersRaw, /Cache-Control:\s*public,\s*max-age=31536000,\s*immutable/);
});

test("HOSTED-INFRA-2: infra/web/src/worker.ts serves /healthz, safe public /runtime-config.json, and enforces cache/security headers", async () => {
  const encodedHost = Buffer.from("clerk.silan.io$", "utf8").toString("base64");
  const validPk = `pk_live_${encodedHost}`;
  assert.equal(sanitizePublicClerkPublishableKey(validPk), validPk);
  assert.equal(deriveClerkIssuerFromPublishableKey(validPk), "https://clerk.silan.io");

  // Secret keys MUST fail closed and never reflect on /runtime-config.json
  assert.equal(sanitizePublicClerkPublishableKey("sk_live_super_secret_key_123456"), null);

  const cfg = buildPublicRuntimeConfig(
    {
      SILAN_WEB_ENV: "production",
      CLERK_PUBLISHABLE_KEY: "sk_live_should_never_leak_999999",
      SILAN_RELAY_URL: "https://relay.silan.io/",
    },
    new URL("https://app.silan.io/runtime-config.json"),
  );
  assert.equal(cfg.clerkPublishableKey, null);
  assert.equal(cfg.relayUrl, "https://relay.silan.io");

  // /healthz GET + 405 on POST
  const healthRes = await handleHostedWebRequest(
    new Request("https://app.silan.io/healthz"),
    { SILAN_WEB_ENV: "production", CLERK_PUBLISHABLE_KEY: validPk },
  );
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.headers.get("cache-control"), "no-store");
  assert.equal(healthRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(healthRes.headers.get("x-frame-options"), "DENY");
  const healthJson = (await healthRes.json()) as { ok: boolean; hosted: boolean; clerkConfigured: boolean };
  assert.deepStrictEqual(
    { ok: healthJson.ok, hosted: healthJson.hosted, clerkConfigured: healthJson.clerkConfigured },
    { ok: true, hosted: true, clerkConfigured: true },
  );

  const badMethod = await handleHostedWebRequest(
    new Request("https://app.silan.io/healthz", { method: "POST" }),
    {},
  );
  assert.equal(badMethod.status, 405);

  // /runtime-config.json with valid publishable key
  const runtimeRes = await handleHostedWebRequest(
    new Request("https://app.silan.io/runtime-config.json"),
    { SILAN_WEB_ENV: "preview", CLERK_PUBLISHABLE_KEY: validPk },
  );
  assert.equal(runtimeRes.status, 200);
  assert.equal(runtimeRes.headers.get("cache-control"), "no-store");
  const runtimeJson = (await runtimeRes.json()) as Record<string, unknown>;
  assert.equal(runtimeJson.hosted, true);
  assert.equal(runtimeJson.environment, "preview");
  assert.equal(runtimeJson.clerkPublishableKey, validPk);
  assert.equal(runtimeJson.clerkIssuer, "https://clerk.silan.io");
  assert.equal(runtimeJson.clerkJwtTemplate, "silan-relay");

  // Static asset delegation: immutable for /assets/*, no-cache for SPA fallback
  const fakeAssets = {
    async fetch(req: Request): Promise<Response> {
      const p = new URL(req.url).pathname;
      if (p.startsWith("/assets/")) {
        return new Response("console.log('ok');", {
          status: 200,
          headers: { "Content-Type": "application/javascript" },
        });
      }
      return new Response("<!doctype html><html></html>", {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    },
  };

  const assetRes = await handleHostedWebRequest(
    new Request("https://app.silan.io/assets/app-1234.js"),
    { ASSETS: fakeAssets },
  );
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(assetRes.headers.get("x-content-type-options"), "nosniff");

  const spaRes = await handleHostedWebRequest(
    new Request("https://app.silan.io/spaces/sp_1"),
    { ASSETS: fakeAssets },
  );
  assert.equal(spaRes.status, 200);
  assert.equal(spaRes.headers.get("cache-control"), "no-cache");
  assert.equal(spaRes.headers.get("x-frame-options"), "DENY");
});

test("HOSTED-INFRA-3: prepare-assets.mjs stages apps/web/dist cleanly without mutating source or leaking secrets", () => {
  const tmpRoot = makeTempDir("silan-hosted-stage-");
  const sourceDir = path.join(tmpRoot, "web-dist");
  const outDir = path.join(tmpRoot, "staged-dist");

  try {
    fs.mkdirSync(path.join(sourceDir, "assets"), { recursive: true });
    fs.mkdirSync(path.join(sourceDir, ".vite"), { recursive: true });
    fs.writeFileSync(path.join(sourceDir, "index.html"), "<!doctype html><title>Silan</title>\n", "utf8");
    fs.writeFileSync(path.join(sourceDir, "assets", "main-abc123.js"), "export {};\n", "utf8");
    fs.writeFileSync(path.join(sourceDir, ".vite", "manifest.json"), "{}\n", "utf8");

    const summary = stageHostedWebAssets({ sourceDir, outDir, env: "preview" });
    assert.equal(summary.ok, true);
    assert.equal(summary.environment, "preview");
    assert.equal(summary.immutableAssetCount, 1);
    assert.equal(fs.existsSync(path.join(outDir, "index.html")), true);
    assert.equal(fs.existsSync(path.join(outDir, "assets", "main-abc123.js")), true);
    assert.equal(fs.existsSync(path.join(outDir, "_headers")), true);
    assert.equal(fs.existsSync(path.join(outDir, ".vite")), false, ".vite metadata must be excluded");

    // Source apps/web/dist must remain untouched (no _headers injected into local daemon dist)
    assert.equal(fs.existsSync(path.join(sourceDir, "_headers")), false);
    assert.equal(fs.existsSync(path.join(sourceDir, ".vite", "manifest.json")), true);

    // Must fail closed if outDir === sourceDir
    assert.throws(
      () => stageHostedWebAssets({ sourceDir, outDir: sourceDir }),
      /UnsafeStageTarget/,
    );

    // Must fail closed if secret files sneak into dist
    fs.writeFileSync(path.join(sourceDir, ".env.production"), "SECRET=oops\n", "utf8");
    assert.throws(
      () => stageHostedWebAssets({ sourceDir, outDir }),
      /ForbiddenSecretAsset/,
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("HOSTED-INFRA-4: .github/workflows/release.yml preserves existing jobs and gates deploy-hosted-web cleanly", () => {
  const workflowRaw = fs.readFileSync(path.join(ROOT, ".github/workflows/release.yml"), "utf8");

  // Existing jobs preserved intact
  assert.match(workflowRaw, /^\s{2}verify-and-package:/m);
  assert.match(workflowRaw, /^\s{2}github-release:/m);
  assert.match(workflowRaw, /^\s{2}publish-npm:/m);

  // Additive optional hosted web inputs with safe defaults
  assert.match(workflowRaw, /^\s{6}deploy_web:\n(?:[\s\S]*?)^\s{8}default:\s*false\n\s{8}type:\s*boolean/m);
  assert.match(workflowRaw, /^\s{6}web_env:\n(?:[\s\S]*?)^\s{8}default:\s*"preview"\n\s{8}type:\s*choice\n\s{8}options:\n\s{10}-\s*preview\n\s{10}-\s*production/m);

  // deploy-hosted-web job strictly gated on dry_run != 'true' && deploy_web == 'true'
  assert.match(workflowRaw, /^\s{2}deploy-hosted-web:/m);
  assert.match(
    workflowRaw,
    /deploy-hosted-web:\n\s+needs:\s*verify-and-package\n\s+if:\s*needs\.verify-and-package\.outputs\.dry_run != 'true' && needs\.verify-and-package\.outputs\.deploy_web == 'true'/,
  );

  // Verifies CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID and invokes prepare-assets + wrangler@4
  assert.match(workflowRaw, /secrets\.CLOUDFLARE_API_TOKEN/);
  assert.match(workflowRaw, /secrets\.CLOUDFLARE_ACCOUNT_ID/);
  assert.match(workflowRaw, /node infra\/web\/scripts\/prepare-assets\.mjs --env "\$WEB_ENV"/);
  assert.match(workflowRaw, /npx --yes wrangler@4/);
});
