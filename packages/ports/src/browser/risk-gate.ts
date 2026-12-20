import crypto from "node:crypto";
import { DomWitnessSchema, type BrowserActionKind, type BrowserActionRisk, type DomWitness, type DomWitnessField } from "../../../contracts/src/index.ts";

const PURE_READ_ACTIONS = new Set<BrowserActionKind>([
  "navigate", "snapshot", "screenshot", "scroll", "wait_for", "get_text", "list_tabs", "close_tab",
]);
const IRREVERSIBLE_LABEL_RX =
  /\b(?:submit|pay|payment|checkout|purchase|buy|order|transfer|send|publish|post|share|delete|remove|revoke|confirm|authorize|approve|sign[- ]?out|log[- ]?out)\b|提交|支付|结账|付款|购买|下单|转账|发送|发布|发帖|分享|删除|移除|撤销|确认|授权|退出登录|注销/i;
const SENSITIVE_FIELD_RX = /password|passwd|otp|totp|cvv|cvc|card|pin|bank.?account|oauth|consent|密码|验证码|银行卡|信用卡|授权同意/i;
const SENSITIVE_AC_RX = /^(?:cc-|.*-password|one-time-code)/i;
const EXEC_EXT_RX = /\.(?:exe|msi|dmg|pkg|deb|rpm|appimage|sh|bat|cmd|ps1|scr|jar)$/i;

export interface BrowserRiskInput {
  action: BrowserActionKind;
  targetRole?: string;
  targetName?: string;
  targetType?: string;
  targetAutocomplete?: string;
  targetFieldName?: string;
  formAction?: string;
  formMethod?: string;
  pageOrigin?: string;
  isFormSubmit?: boolean;
  inForm?: boolean;
  downloadFilename?: string;
  key?: string;
  text?: string;
  submit?: boolean;
  hasSecretRef?: boolean;
}

/** Deterministic EN/ZH last-inch browser action classifier (`<= 100 LOC` Silan glue). */
export function classifyBrowserAction(input: BrowserRiskInput): { risk: BrowserActionRisk; reason: string } {
  if (PURE_READ_ACTIONS.has(input.action)) return { risk: "pure_read", reason: `read_action:${input.action}` };
  if (input.action === "file_upload") return { risk: "irreversible", reason: "file_upload_blocked_until_confirm" };
  if (input.downloadFilename && EXEC_EXT_RX.test(input.downloadFilename)) return { risk: "irreversible", reason: "executable_download" };
  const typeLow = (input.targetType ?? "").toLowerCase();
  const acLow = (input.targetAutocomplete ?? "").toLowerCase();
  const roleLow = (input.targetRole ?? "").toLowerCase();
  const fieldHint = `${input.targetFieldName ?? ""} ${input.targetName ?? ""}`;
  if (input.hasSecretRef === true || typeLow === "password" || SENSITIVE_AC_RX.test(acLow) || SENSITIVE_FIELD_RX.test(fieldHint)) {
    return { risk: "irreversible", reason: "sensitive_credential_or_consent_field" };
  }
  if (input.formAction && input.formAction !== "none" && input.pageOrigin) {
    try {
      if (new URL(input.formAction).origin !== input.pageOrigin && (input.formMethod ?? "").toUpperCase() === "POST") {
        return { risk: "irreversible", reason: "cross_origin_form_post" };
      }
    } catch { /* ignore malformed formAction */ }
  }
  const keyLow = (input.key ?? "").toLowerCase();
  const rawTail = keyLow.includes("+") ? keyLow.slice(keyLow.lastIndexOf("+") + 1) : keyLow;
  const baseKey = rawTail === " " ? " " : rawTail.trim();
  const isEnterKey = baseKey === "enter" || baseKey === "numpadenter";
  const isSpaceKey = baseKey === " " || baseKey === "space" || baseKey === "spacebar";
  const isActivatableControl = roleLow === "button" || roleLow === "link" || typeLow === "submit" || typeLow === "button" || typeLow === "image" || input.isFormSubmit === true;
  const typeHasNewline = input.action === "type" && /[\r\n]/.test(input.text ?? "") && roleLow !== "textarea" && (input.inForm === true || input.isFormSubmit === true);
  const typeActivatesControl = input.action === "type" && /[\r\n ]/.test(input.text ?? "") && isActivatableControl;
  const implicitFormSubmit = (input.action === "press_key" && isEnterKey && (input.isFormSubmit === true || input.inForm === true)) || typeHasNewline;
  const keyActivatesControl = (input.action === "press_key" && (isEnterKey || isSpaceKey) && isActivatableControl) || typeActivatesControl;
  if (input.action === "click" || input.submit === true || implicitFormSubmit || keyActivatesControl) {
    if (typeLow === "submit" || input.isFormSubmit || input.submit === true || implicitFormSubmit) {
      return { risk: "irreversible", reason: "form_submit_trigger" };
    }
    if (IRREVERSIBLE_LABEL_RX.test(`${input.targetName ?? ""} ${input.targetRole ?? ""}`)) {
      return { risk: "irreversible", reason: "last_inch_irreversible_control" };
    }
  }
  return { risk: "reversible", reason: `reversible_action:${input.action}` };
}

/** Builds canonical 5-dimension anti-tamper `DomWitness` and deterministic `domWitnessSha256`. */
export function canonicalizeDomWitness(raw: Omit<DomWitness, "domWitnessSha256">): DomWitness {
  const sortedFields: DomWitnessField[] = [...raw.maskedFields]
    .map((f) => ({ key: f.key.trim(), value: f.value, sensitiveMasked: Boolean(f.sensitiveMasked) }))
    .sort((a, b) => a.key.localeCompare(b.key) || a.value.localeCompare(b.value));
  const payload = {
    dim1_canonicalUrl: raw.canonicalUrl.trim(),
    dim2_target: { ariaRole: raw.ariaRole.trim(), accessibleName: raw.accessibleName.trim(), locatorSignature: raw.locatorSignature.trim() },
    dim3_form: { action: raw.formAction.trim() || "none", method: (raw.formMethod.trim() || "none").toUpperCase() },
    dim4_maskedFields: sortedFields,
    dim5_visualHit: { controlCropSha256: raw.controlCropSha256.toLowerCase(), topHitSignature: raw.topHitSignature.trim() },
  };
  const domWitnessSha256 = crypto.createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
  return DomWitnessSchema.parse({
    ...raw, formAction: payload.dim3_form.action, formMethod: payload.dim3_form.method,
    maskedFields: sortedFields, controlCropSha256: payload.dim5_visualHit.controlCropSha256, domWitnessSha256,
  });
}
