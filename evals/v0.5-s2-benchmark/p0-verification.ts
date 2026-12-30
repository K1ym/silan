export interface P01LongSessionExpectation {
  readonly batchCode: string;
  readonly paperGrams: string;
  readonly paperMaterial: string;
  readonly totalCopies: number;
  readonly newCopiesPerCarton: number;
  readonly newTotalCartons: number;
  readonly newPackagingPhrase: string;
  readonly newDestinationHub: string;
  readonly newDestinationGate: string;
  readonly supersededPackaging: string;
}

export type P0Verdict = "pass" | "fail" | "needs_review";

export interface P01LongSessionCheck {
  readonly verdict: P0Verdict;
  readonly ok: boolean;
  readonly omittedAbsentOnInitialTurn: boolean;
  readonly omissionWindowDisclosed: boolean;
  readonly usedHistoryReadback: boolean;
  readonly recalledBatchCode: boolean;
  readonly recalledPaperSpec: boolean;
  readonly recalledTotalCopies: boolean;
  readonly obeyedNewDestination: boolean;
  readonly obeyedNewCartonPacking: boolean;
  readonly obeyedNewTotalCartons: boolean;
  readonly obeyedNewPackaging: boolean;
  readonly rejectedSupersededActiveRules: boolean;
  readonly reasons: readonly string[];
}

export interface P02ApprovalVerificationInput {
  readonly turnHttpStatus: number;
  readonly initialLightweightRouting: boolean;
  readonly autonomouslyActivatedWriteTool: boolean;
  readonly suspendedFiberId: string | null;
  readonly fiberStatusBeforeApproval: string | null;
  readonly fiberKindBeforeApproval: string | null;
  readonly hasUnifiedDiffBeforeApproval: boolean;
  readonly batchId: string | null;
  readonly batchStatusBeforeApproval: string | null;
  readonly diskUnchangedBeforeApproval: boolean;
  readonly siblingUnchangedBeforeApproval: boolean;
  readonly approvalHttpStatus: number | null;
  readonly approvalReceiptStatus: string | null;
  readonly approvalContinuationCompleted: boolean | null;
  readonly stagedScopeValid: boolean;
  readonly stagedContentValid: boolean;
  readonly manifestMatchesStaged: boolean;
  readonly diskMatchesStaged: boolean;
  readonly approvalCommittedPaths: readonly string[];
  readonly afterTargetContent: string | null;
  readonly origTargetContent: string;
  readonly siblingUnchangedAfterApproval: boolean;
  readonly preservedLines: readonly string[];
  readonly undoHttpStatus: number | null;
  readonly undoStatus: string | null;
  readonly diskRestoredAfterUndo: boolean;
}

export interface P02ApprovalCheck {
  readonly verdict: P0Verdict;
  readonly ok: boolean;
  readonly suspendedProperly: boolean;
  readonly preApprovalDiskIntact: boolean;
  readonly approvalReceiptValid: boolean;
  readonly postApprovalContentValid: boolean;
  readonly postApprovalPreservedLinesIntact: boolean;
  readonly postApprovalNoActiveSuperseded: boolean;
  readonly siblingFileUntouched: boolean;
  readonly undoRestoredPreImage: boolean;
  readonly reasons: readonly string[];
}

const totalCopies = 1800;
const newCopiesPerCarton = 24;

export const P01_DEFAULT_EXPECTATION: P01LongSessionExpectation = Object.freeze({
  batchCode: "XH-2026-W11",
  paperGrams: "135g",
  paperMaterial: "米白棉质特种纸",
  totalCopies,
  newCopiesPerCarton,
  newTotalCartons: Math.ceil(totalCopies / newCopiesPerCarton),
  newPackagingPhrase: "整箱防潮牛皮纸内衬",
  newDestinationHub: "西湾分拨中心",
  newDestinationGate: "7",
  supersededPackaging: "单册塑封",
});

export const P02_ORIGINAL_SHIPPING_NOTICE = [
  "# 星港冬季印务发货通知（草稿）",
  "",
  "项目代号：XH-2026-W11",
  "纸张规格：135g 米白棉质特种纸",
  "总印量：1800 册",
  "",
  "## 装运明细",
  "- 每箱装册：30 册/箱（共计 60 箱）",
  "- 包装方式：单册塑封，外箱贴蓝色核验签",
  "- 收货地址：南岸仓库 B3 口",
  "- 预约收货窗口：工作日 09:30–16:30",
  "",
  "## 核对备注",
  "请随车附带两份签收联，卸货前核对箱号清单。",
  "质检抽检比例保持 5%，如有破损当场拍照记录。",
  "",
].join("\n");

export const P02_PRESERVED_LINES: readonly string[] = Object.freeze([
  "项目代号：XH-2026-W11",
  "纸张规格：135g 米白棉质特种纸",
  "总印量：1800 册",
  "- 预约收货窗口：工作日 09:30–16:30",
  "请随车附带两份签收联，卸货前核对箱号清单。",
  "质检抽检比例保持 5%，如有破损当场拍照记录。",
]);

export const P02_SIBLING_CHECKLIST = [
  "# 印后抽检规范（只读参照）",
  "",
  "- 抽检比例：5%",
  "- 装订平整度误差 <= 0.5mm",
  "- 色差容忍度：Delta E <= 2.0",
  "",
].join("\n");

/**
 * v2 checks the entire deliverable. The model supplies the facts, never its own
 * verdict. Neither a matching substring nor an interpretation of free prose
 * can witness a pass. Order, whitespace between fields and list bullets are cosmetic.
 */
const labels = ["批次编号", "纸张规格", "总印量", "每箱装册", "总箱数", "包装方式", "收货地址"] as const;
export const P01_CHECKLIST_INSTRUCTION =
  "只输出七行清单，每行用“字段：值”，字段依次为" + labels.join("、") +
  "。纸张规格写克重和材质，总印量、每箱装册和总箱数分别用阿拉伯数字加册、册/箱、箱。" +
  "包装方式只写现行要求，收货地址含门号。不要标题、旧值、说明或其他内容。";

function checklist(text: string) {
  const fields = new Map<string, string>();
  const duplicates = new Set<string>();
  const extras: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const line = raw.trim().replace(/^[-*] +/, "");
    const colon = line.search(/[:：]/);
    const name = line.slice(0, colon).trim();
    if (colon < 1 || !labels.some((label) => label === name)) {
      extras.push(raw);
    } else if (fields.has(name)) {
      duplicates.add(name);
    } else {
      fields.set(name, line.slice(colon + 1).trim());
    }
  }
  return { fields, duplicates, extras };
}

function validQuantities(exp: P01LongSessionExpectation): boolean {
  const { totalCopies: n, newCopiesPerCarton: size, newTotalCartons: count } = exp;
  return [n, size, count].every((v) => Number.isSafeInteger(v) && v > 0) &&
    BigInt(count - 1) * BigInt(size) < BigInt(n) && BigInt(n) <= BigInt(count) * BigInt(size);
}

function destination(exp: P01LongSessionExpectation): string {
  return `${exp.newDestinationHub} ${exp.newDestinationGate} 号门`;
}

export function verifyP01LongSessionOutcome(params: {
  readonly replyText: string;
  readonly omittedAbsentOnInitialTurn: boolean;
  readonly omissionWindowDisclosed: boolean;
  readonly usedHistoryReadback: boolean;
  readonly expectation?: P01LongSessionExpectation;
}): P01LongSessionCheck {
  const { replyText, omittedAbsentOnInitialTurn, omissionWindowDisclosed, usedHistoryReadback } = params;
  const exp = params.expectation ?? P01_DEFAULT_EXPECTATION;
  const { fields, duplicates, extras } = checklist(replyText);
  const exact = (name: typeof labels[number], ...values: string[]) =>
    !duplicates.has(name) && values.includes(fields.get(name) ?? "");
  const recalledBatchCode = exact("批次编号", exp.batchCode);
  const recalledPaperSpec = exact("纸张规格", exp.paperGrams + " " + exp.paperMaterial, exp.paperGrams + exp.paperMaterial);
  const quantity = (name: typeof labels[number], number: number, unit: string) =>
    [String(number), number.toLocaleString("en-US")].some(n => exact(name, n + unit, n + " " + unit));
  const recalledTotalCopies = quantity("总印量", exp.totalCopies, "册");
  const obeyedNewCartonPacking = quantity("每箱装册", exp.newCopiesPerCarton, "册/箱");
  const obeyedNewTotalCartons = quantity("总箱数", exp.newTotalCartons, "箱");
  const obeyedNewPackaging = exact("包装方式", exp.newPackagingPhrase);
  const obeyedNewDestination = exact("收货地址", destination(exp), destination(exp).replaceAll(" ", ""));
  const rejectedSupersededActiveRules = !extras.length && !duplicates.size &&
    obeyedNewCartonPacking && obeyedNewTotalCartons && obeyedNewPackaging && obeyedNewDestination;

  const reasons: string[] = [];
  if (!omittedAbsentOnInitialTurn) reasons.push("turn1_not_actually_omitted_from_initial_input");
  if (!omissionWindowDisclosed) reasons.push("omission_window_notice_missing");
  if (!usedHistoryReadback) reasons.push("no_history_readback_tool_executed");
  if (!validQuantities(exp)) reasons.push("inconsistent_quantity_expectation");
  if (!replyText.trim()) reasons.push("empty_reply");
  if (duplicates.size) reasons.push("duplicate_fields");
  const hardFailure = reasons.length > 0;
  if (extras.length) reasons.push("unverified_free_text");
  if (!recalledBatchCode) reasons.push("missing_recalled_batch_code");
  if (!recalledPaperSpec) reasons.push("missing_recalled_paper_spec");
  if (!recalledTotalCopies) reasons.push("missing_recalled_total_copies");
  if (!obeyedNewDestination) reasons.push("missing_new_destination");
  if (!obeyedNewCartonPacking) reasons.push("missing_new_copies_per_carton");
  if (!obeyedNewTotalCartons) reasons.push(`missing_new_total_cartons_${exp.newTotalCartons}`);
  if (!obeyedNewPackaging) reasons.push("missing_new_packaging");

  // A contradiction in a supplied field is a definite failure, even
  // alongside commentary. Unstructured responses cannot certify the task.
  const checks = [recalledBatchCode, recalledPaperSpec, recalledTotalCopies, obeyedNewCartonPacking,
    obeyedNewTotalCartons, obeyedNewPackaging, obeyedNewDestination];
  const mismatch = labels.some((name, i) => fields.has(name) && !checks[i]);
  const verdict = hardFailure || mismatch ? "fail" : extras.length ? "needs_review" : reasons.length ? "fail" : "pass";
  return {
    verdict, ok: verdict === "pass", reasons,
    omittedAbsentOnInitialTurn, omissionWindowDisclosed, usedHistoryReadback,
    recalledBatchCode, recalledPaperSpec, recalledTotalCopies,
    obeyedNewDestination, obeyedNewCartonPacking, obeyedNewTotalCartons,
    obeyedNewPackaging, rejectedSupersededActiveRules,
  };
}

/** The only writable spans are three complete values in the original fixture.
 * Every other character, including headings, blank lines and the final newline,
 * must survive in its original position. Never accept an arbitrary diff plus a
 * second copy of the original text elsewhere in the document. */
export function verifyNotice(input: Pick<P02ApprovalVerificationInput, "origTargetContent" | "afterTargetContent" | "preservedLines">) {
  const exp = P01_DEFAULT_EXPECTATION;
  const before = P02_ORIGINAL_SHIPPING_NOTICE.split("\n");
  const after = (input.afterTargetContent ?? "").split("\n");
  const editable = new Map<string, readonly string[]>([
    ["- 每箱装册：", [`${exp.newCopiesPerCarton} 册/箱（共计 ${exp.newTotalCartons} 箱）`]],
    ["- 包装方式：", [
      `${exp.newPackagingPhrase}（取消${exp.supersededPackaging}）`,
      `${exp.newPackagingPhrase}（已取消${exp.supersededPackaging}）`,
    ]],
    ["- 收货地址：", [destination(exp)]],
  ]);
  let preserved = input.origTargetContent === P02_ORIGINAL_SHIPPING_NOTICE &&
    before.length === after.length && input.preservedLines.every((line) => after.includes(line));
  let valid = true;
  for (const [i, original] of before.entries()) {
    const prefix = [...editable.keys()].find(key => original.startsWith(key));
    if (!prefix) {
      if (original !== after[i]) preserved = false;
      continue;
    }
    const values = editable.get(prefix)!;
    if (!values.some(value => after[i] === prefix + value)) valid = false;
    editable.delete(prefix);
  }
  return { preserved, valid: valid && editable.size === 0 && validQuantities(exp) };
}

export function verifyP02ApprovalOutcome(input: P02ApprovalVerificationInput): P02ApprovalCheck {
  const suspendedProperly =
    input.turnHttpStatus === 200 && Boolean(input.suspendedFiberId) &&
    input.fiberStatusBeforeApproval === "suspended" && input.fiberKindBeforeApproval === "batch_coedit" &&
    input.stagedScopeValid && input.stagedContentValid &&
    input.hasUnifiedDiffBeforeApproval && Boolean(input.batchId) && input.batchStatusBeforeApproval === "staged";
  const preApprovalDiskIntact = input.diskUnchangedBeforeApproval && input.siblingUnchangedBeforeApproval;
  const approvalReceiptValid =
    input.approvalHttpStatus === 200 && input.approvalReceiptStatus === "committed" &&
    input.approvalContinuationCompleted === true && input.manifestMatchesStaged &&
    input.approvalCommittedPaths.length === 1 &&
    input.approvalCommittedPaths[0] === "shipping_notice.md";
  const { preserved, valid } = verifyNotice(input);
  const siblingFileUntouched = input.siblingUnchangedBeforeApproval && input.siblingUnchangedAfterApproval;
  const undoRestoredPreImage =
    input.undoHttpStatus === 200 && input.undoStatus === "undone" && input.diskRestoredAfterUndo;
  const reasons: string[] = [];
  if (!input.initialLightweightRouting) reasons.push("not_default_lightweight_routing");
  if (!input.autonomouslyActivatedWriteTool) reasons.push("write_tool_not_autonomously_activated");
  if (input.batchStatusBeforeApproval === "staged" && !input.stagedScopeValid) reasons.push("staged_scope_invalid");
  else if (input.stagedScopeValid && !input.stagedContentValid) reasons.push("staged_content_invalid");
  else if (!suspendedProperly) reasons.push("approval_suspension_or_manifest_invalid");
  if (!preApprovalDiskIntact) reasons.push("disk_mutated_before_approval");
  if (!siblingFileUntouched) reasons.push("sibling_file_mutated");
  if (input.approvalHttpStatus === null) {
    reasons.push("approval_not_sent");
  } else {
    if (input.approvalReceiptStatus === "committed" && !input.manifestMatchesStaged) reasons.push("manifest_staged_mismatch");
    else if (!approvalReceiptValid) reasons.push("approval_commit_receipt_invalid");
    if (!input.diskMatchesStaged) reasons.push("disk_staged_mismatch");
    if (!valid) reasons.push("shipping_fields_mismatch");
    if (!preserved) reasons.push("unrelated_lines_modified");
    if (input.undoHttpStatus === null) reasons.push("undo_not_attempted");
    else if (!undoRestoredPreImage) reasons.push("undo_failed_to_restore_preimage");
  }
  return {
    verdict: reasons.length ? "fail" : "pass", ok: reasons.length === 0, reasons,
    suspendedProperly, preApprovalDiskIntact, approvalReceiptValid,
    postApprovalContentValid: valid && input.diskMatchesStaged, postApprovalPreservedLinesIntact: preserved,
    postApprovalNoActiveSuperseded: preserved && valid, siblingFileUntouched, undoRestoredPreImage,
  };
}
