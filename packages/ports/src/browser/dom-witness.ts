import crypto from "node:crypto";
import type { Locator, Page } from "playwright-core";
import type { DomWitness, DomWitnessField } from "../../../contracts/src/index.ts";
import { scrubSecretPatterns, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import { canonicalizeDomWitness } from "./risk-gate.ts";

export interface TargetLocatorSpec {
  selector?: string;
  elementLabel?: string;
  ref?: string;
}

export interface InspectedTargetMeta {
  canonicalUrl: string;
  pageOrigin: string;
  ariaRole: string;
  accessibleName: string;
  locatorSignature: string;
  targetType: string;
  targetAutocomplete: string;
  targetFieldName: string;
  formAction: string;
  formMethod: string;
  isFormSubmit: boolean;
}

export function resolveTargetLocator(page: Page, spec: TargetLocatorSpec): Locator {
  if (spec.selector) return page.locator(spec.selector).first();
  if (spec.elementLabel) {
    return page.getByRole("button", { name: spec.elementLabel }).or(page.getByText(spec.elementLabel)).first();
  }
  if (spec.ref) return page.locator(`[data-silan-ref="${spec.ref}"], [aria-label="${spec.ref}"]`).first();
  return page.locator("body");
}

function scrubFieldValue(value: string, redactor?: OutputRedactor, scanner?: PreSendSecretScanner): string {
  let out = value;
  if (redactor && redactor.size() > 0) out = redactor.redactText(out);
  out = scrubSecretPatterns(out, scanner);
  return out.slice(0, 500);
}

/**
 * Extracts live DOM target metadata for deterministic `classifyBrowserAction(...)`.
 * Never extracts raw password/OTP/card values.
 */
export async function inspectTargetMetadata(page: Page, spec: TargetLocatorSpec): Promise<InspectedTargetMeta> {
  const locator = resolveTargetLocator(page, spec);
  const count = await locator.count();
  const pageUrl = new URL(page.url() || "about:blank");
  const canonicalUrl = `${pageUrl.origin}${pageUrl.pathname}`;
  if (count === 0) {
    return {
      canonicalUrl,
      pageOrigin: pageUrl.origin,
      ariaRole: "",
      accessibleName: spec.elementLabel ?? "",
      locatorSignature: spec.selector ?? spec.elementLabel ?? "",
      targetType: "",
      targetAutocomplete: "",
      targetFieldName: "",
      formAction: "none",
      formMethod: "none",
      isFormSubmit: false,
    };
  }

  const raw = await locator.evaluate((el) => {
    const cleanId = (id: string) =>
      /^(?:radix-:r\d+:|:r[a-z0-9]+:|headlessui-|react-aria-|mui-\d+)/i.test(id) ? "" : id;
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute("role") || (tag === "button" ? "button" : tag === "a" ? "link" : tag);
    const ariaLabel = el.getAttribute("aria-label") || "";
    const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200);
    const valAttr = tag === "input" && (el as HTMLInputElement).type === "submit" ? (el as HTMLInputElement).value : "";
    const accessibleName = (ariaLabel || valAttr || text || el.getAttribute("placeholder") || "").trim();
    const stableId = cleanId(el.id || "");
    const nameAttr = el.getAttribute("name") || "";
    const typeAttr = (el.getAttribute("type") || "").toLowerCase();
    const acAttr = (el.getAttribute("autocomplete") || "").toLowerCase();
    const formEl = el.closest("form") || (el.getAttribute("form") ? document.getElementById(el.getAttribute("form")!) : null);
    let formAction = "none";
    let formMethod = "none";
    if (formEl && formEl.tagName.toLowerCase() === "form") {
      const f = formEl as HTMLFormElement;
      const resolvedAction = f.getAttribute("action") ? new URL(f.getAttribute("action")!, window.location.href) : new URL(window.location.href);
      formAction = `${resolvedAction.origin}${resolvedAction.pathname}`;
      formMethod = (f.getAttribute("method") || "GET").toUpperCase();
    }
    const isFormSubmit =
      (tag === "button" && (!typeAttr || typeAttr === "submit") && Boolean(formEl)) ||
      (tag === "input" && typeAttr === "submit") ||
      Boolean(formEl && el.hasAttribute("data-submit"));
    const locatorSignature = [tag, role, stableId ? `#${stableId}` : "", nameAttr ? `[name=${nameAttr}]` : ""].filter(Boolean).join("|");
    return {
      ariaRole: role,
      accessibleName,
      locatorSignature,
      targetType: typeAttr,
      targetAutocomplete: acAttr,
      targetFieldName: `${nameAttr} ${stableId} ${ariaLabel}`.trim(),
      formAction,
      formMethod,
      isFormSubmit,
    };
  });
  return { canonicalUrl, pageOrigin: pageUrl.origin, ...raw };
}

/**
 * Extracts decoupled 5-dimension anti-tamper DOM witness (`B-2`):
 * - Structurally excludes `input[type="hidden"]` & volatile CSRF/nonce/timestamp fields
 * - Unconditionally masks sensitive inputs (`password`, `cc-*`, `*-password`, `one-time-code`, `otp`/`cvv`/`card`/`pin`)
 *   as `"[MASKED_SENSITIVE_INPUT]"` INSIDE the DOM before returning (zero raw chars ever leave DOM!)
 * - Computes Dim 5 strictly from `targetLocator.screenshot({ animations: "disabled", caret: "hide" })` SHA-256
 *   + click-center `elementFromPoint` top-hit identity & visibility signature
 * - Captures masked full-viewport review screenshot SEPARATELY (not hashed into `domWitnessSha256`)
 */
export async function extractLiveDomWitness(
  page: Page,
  spec: TargetLocatorSpec,
  opts: { redactor?: OutputRedactor; scanner?: PreSendSecretScanner; includeReviewScreenshot?: boolean } = {},
): Promise<{ witness: DomWitness; reviewScreenshotBase64?: string }> {
  const locator = resolveTargetLocator(page, spec);
  const count = await locator.count();
  if (count === 0) throw new Error("DomWitnessTargetNotFound: target interactive element is no longer present");

  const meta = await inspectTargetMetadata(page, spec);
  const box = await locator.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error("DomWitnessTargetHidden: target interactive element has zero visible bounding box");
  }

  const domExtract = await locator.evaluate((el, coords) => {
    const VOLATILE_KEY_RX = /(?:csrf|xsrf|nonce|_token|timestamp|authenticity_token|__viewstate)/i;
    const SENSITIVE_KEY_RX = /password|passwd|otp|totp|cvv|cvc|card|pin/i;
    const SENSITIVE_AC_RX = /^(?:cc-|.*-password|one-time-code)/i;
    const cleanId = (id: string) =>
      /^(?:radix-:r\d+:|:r[a-z0-9]+:|headlessui-|react-aria-|mui-\d+)/i.test(id) ? "" : id;

    const formEl = el.closest("form") || (el.getAttribute("form") ? document.getElementById(el.getAttribute("form")!) : null);
    const scopeRoot: ParentNode = formEl && formEl.tagName.toLowerCase() === "form" ? formEl : document;

    const fields: Array<{ key: string; value: string; sensitiveMasked: boolean }> = [];
    const inputs = scopeRoot.querySelectorAll("input, select, textarea");
    for (const node of Array.from(inputs)) {
      const inp = node as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      const type = (inp.getAttribute("type") || "").toLowerCase();
      if (type === "hidden" || type === "submit" || type === "button" || type === "reset") continue;
      const name = inp.getAttribute("name") || "";
      const id = cleanId(inp.id || "");
      const aria = inp.getAttribute("aria-label") || "";
      const ac = (inp.getAttribute("autocomplete") || "").toLowerCase();
      const key = (name || id || aria || type || "field").trim().slice(0, 120);
      if (VOLATILE_KEY_RX.test(key)) continue;

      const isSensitive = type === "password" || SENSITIVE_AC_RX.test(ac) || SENSITIVE_KEY_RX.test(`${name} ${id} ${aria}`);
      if (isSensitive) {
        fields.push({ key, value: "[MASKED_SENSITIVE_INPUT]", sensitiveMasked: true });
      } else {
        const rawVal =
          type === "checkbox" || type === "radio"
            ? String((inp as HTMLInputElement).checked)
            : String((inp as HTMLInputElement).value ?? "");
        fields.push({ key, value: rawVal.trim().slice(0, 400), sensitiveMasked: false });
      }
    }

    // Also include explicit critical display summary elements (price/total/amount/recipient/target) inside enclosing form
    if (formEl) {
      const summaryNodes = formEl.querySelectorAll("[data-witness-field], [data-price], [data-amount], [data-total], [data-recipient]");
      for (const sn of Array.from(summaryNodes)) {
        const key =
          sn.getAttribute("data-witness-field") ||
          (sn.hasAttribute("data-price") ? "display:price" : sn.hasAttribute("data-amount") ? "display:amount" : sn.hasAttribute("data-total") ? "display:total" : "display:recipient");
        const val = (sn.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200);
        fields.push({ key, value: val, sensitiveMasked: false });
      }
    }

    // Click-center elementFromPoint top-hit & visibility anti-clickjacking signature
    const topHit = document.elementFromPoint(coords.cx, coords.cy);
    const style = window.getComputedStyle(el);
    const topIsSelfOrChild = Boolean(topHit && (topHit === el || el.contains(topHit)));
    const topTag = topHit ? topHit.tagName.toLowerCase() : "none";
    const topRole = topHit ? topHit.getAttribute("role") || "" : "";
    const topText = topHit ? (topHit.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80) : "";
    const topHitSignature = [
      `hit=${topIsSelfOrChild ? "target" : `occluded:${topTag}`}`,
      `role=${topRole}`,
      `text=${topText}`,
      `vis=${style.visibility}`,
      `op=${style.opacity}`,
      `pe=${style.pointerEvents}`,
    ].join("|");

    return { fields, topHitSignature };
  }, { cx: box.x + box.width / 2, cy: box.y + box.height / 2 });

  const maskedFields: DomWitnessField[] = domExtract.fields.map((f) =>
    f.sensitiveMasked
      ? { key: f.key, value: "[MASKED_SENSITIVE_INPUT]", sensitiveMasked: true }
      : { key: f.key, value: scrubFieldValue(f.value, opts.redactor, opts.scanner), sensitiveMasked: false },
  );

  const cropPng = await locator.screenshot({ animations: "disabled", caret: "hide" });
  const controlCropSha256 = crypto.createHash("sha256").update(cropPng).digest("hex");

  const witness = canonicalizeDomWitness({
    canonicalUrl: meta.canonicalUrl,
    ariaRole: meta.ariaRole,
    accessibleName: scrubFieldValue(meta.accessibleName, opts.redactor, opts.scanner),
    locatorSignature: meta.locatorSignature,
    formAction: meta.formAction,
    formMethod: meta.formMethod,
    maskedFields,
    controlCropSha256,
    topHitSignature: scrubFieldValue(domExtract.topHitSignature, opts.redactor, opts.scanner),
  });

  let reviewScreenshotBase64: string | undefined;
  if (opts.includeReviewScreenshot) {
    const sensitiveMask = page.locator(
      'input[type="password"], input[autocomplete^="cc-"], input[autocomplete$="-password"], input[autocomplete="one-time-code"]',
    );
    const reviewPng = await page.screenshot({ animations: "disabled", caret: "hide", mask: [sensitiveMask] });
    reviewScreenshotBase64 = reviewPng.toString("base64");
  }

  return { witness, reviewScreenshotBase64 };
}
