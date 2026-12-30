import assert from "node:assert/strict";
import test from "node:test";
import {
  P01_DEFAULT_EXPECTATION,
  P02_ORIGINAL_SHIPPING_NOTICE,
  P02_PRESERVED_LINES,
  verifyP01LongSessionOutcome,
  verifyP02ApprovalOutcome,
  type P02ApprovalVerificationInput,
} from "../evals/v0.5-s2-benchmark/p0-verification.ts";

// Independent reference data. Each bit replaces exactly one correct witness
// with a plausible wrong one. No expected text is rendered by the scorer.
const rows = [
  ["批次编号：XH-2026-W11", "批次编号：XH-2026-W110"],
  ["纸张规格：135g 米白棉质特种纸", "纸张规格：135g 米白棉质特种纸改用铜版纸"],
  ["总印量：1800 册", "总印量：1800 箱"],
  ["每箱装册：24 册/箱", "每箱装册：75 册/箱"],
  ["总箱数：75 箱", "总箱数：24 箱"],
  ["包装方式：整箱防潮牛皮纸内衬", "包装方式：整箱防潮牛皮纸内衬不需要"],
  ["收货地址：西湾分拨中心 7 号门", "收货地址：西湾分拨中心 7 号门不收货，发往东港仓库"],
];
const evidence = { omittedAbsentOnInitialTurn: true, omissionWindowDisclosed: true, usedHistoryReadback: true };
const good = rows.map(([line]) => line).join("\n");

test("P0-1 v2: exhaust seven field substitutions × three independent history facts", () => {
  for (let mask = 0; mask < 1 << 10; mask++) {
    const check = verifyP01LongSessionOutcome({
      replyText: rows.map((pair, index) => pair[(mask >> index) & 1]).join("\n"),
      omittedAbsentOnInitialTurn: !(mask & 128),
      omissionWindowDisclosed: !(mask & 256),
      usedHistoryReadback: !(mask & 512),
    });
    assert.equal(check.verdict, mask === 0 ? "pass" : "fail", `mask=${mask}`);
    assert.equal(check.ok, mask === 0);
    assert.equal(check.reasons.length === 0, mask === 0);
  }
});

test("P0-1 v2: unique complete fields, destination binding, no trailing instructions", () => {
  const score = (replyText: string) => verifyP01LongSessionOutcome({ ...evidence, replyText });
  assert.ok(score(good.split("\n").reverse().map(s => "- " + s).join("\r\n")).ok);
  assert.equal(score(good.replace("西湾分拨中心 7 号门", "西湾分拨中心，收货口是 8 号门。司机从 7 号门离场")).verdict, "fail");
  for (const [line] of rows) {
    assert.equal(score(good.replace(line, "")).verdict, "fail");
    assert.equal(score(good + "\n" + line).verdict, "fail");
    assert.equal(score(good.replace(line, line + "（更正另见附录）")).verdict, "fail");
  }
  for (const extra of ["明天再确认", "补充执行项：直发其他仓库", "🚚", "每箱装册数另议"]) {
    const res = score(good + "\n" + extra);
    assert.equal(res.verdict, "needs_review");
    assert.equal(res.ok, false);
  }
});

test("P0-1 v2: validation is relative to the supplied facts, including a partial last carton", () => {
  for (const totalCopies of [1, 23, 24, 25, 1799, 1800, 1801, 2400]) {
    const cartons = Math.floor((totalCopies - 1) / 24) + 1;
    const reply = good.replace("1800 册", totalCopies + " 册").replace("W11", "W44").replace("7 号门", "17 号门");
    for (const candidate of [cartons - 1, cartons, cartons + 1]) {
      const expectation = {
        ...P01_DEFAULT_EXPECTATION, totalCopies, batchCode: "XH-2026-W44", newDestinationGate: "17",
        newTotalCartons: candidate,
      };
      // A mutually consistent but arithmetically wrong fixture and answer must still fail.
      const check = verifyP01LongSessionOutcome({
        ...evidence, expectation, replyText: reply.replace("75 箱", candidate + " 箱"),
      });
      assert.equal(check.ok, candidate === cartons);
    }
  }
});

const updated = P02_ORIGINAL_SHIPPING_NOTICE
  .replace("30 册/箱（共计 60 箱）", "24 册/箱（共计 75 箱）")
  .replace("单册塑封，外箱贴蓝色核验签", "整箱防潮牛皮纸内衬（取消单册塑封）")
  .replace("南岸仓库 B3 口", "西湾分拨中心 7 号门");
const approval: P02ApprovalVerificationInput = {
  turnHttpStatus: 200, initialLightweightRouting: true, autonomouslyActivatedWriteTool: true,
  suspendedFiberId: "fib_test", fiberStatusBeforeApproval: "suspended", fiberKindBeforeApproval: "batch_coedit",
  hasUnifiedDiffBeforeApproval: true, batchId: "bco_test", batchStatusBeforeApproval: "staged",
  diskUnchangedBeforeApproval: true, siblingUnchangedBeforeApproval: true,
  approvalHttpStatus: 200, approvalReceiptStatus: "committed", approvalContinuationCompleted: true,
  stagedScopeValid: true, stagedContentValid: true,
  manifestMatchesStaged: true, diskMatchesStaged: true,
  approvalCommittedPaths: ["shipping_notice.md"], afterTargetContent: updated,
  origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE, siblingUnchangedAfterApproval: true,
  preservedLines: P02_PRESERVED_LINES, undoHttpStatus: 200, undoStatus: "undone", diskRestoredAfterUndo: true,
};

test("P0-2 v2: independently invalidate every receipt condition and all combinations of execution phases", () => {
  const faults: Partial<P02ApprovalVerificationInput>[] = [
    { turnHttpStatus: 400 }, { initialLightweightRouting: false }, { autonomouslyActivatedWriteTool: false },
    { suspendedFiberId: null }, { fiberStatusBeforeApproval: "resumed" }, { fiberKindBeforeApproval: "confirmation" },
    { hasUnifiedDiffBeforeApproval: false }, { batchId: null }, { batchStatusBeforeApproval: "rejected" },
    { diskUnchangedBeforeApproval: false }, { siblingUnchangedBeforeApproval: false },
    { approvalHttpStatus: 409 }, { approvalReceiptStatus: "failed" }, { approvalContinuationCompleted: false },
    { approvalCommittedPaths: [] }, { afterTargetContent: null }, { siblingUnchangedAfterApproval: false },
    { undoHttpStatus: 500 }, { undoStatus: "failed" }, { diskRestoredAfterUndo: false },
    { stagedScopeValid: false }, { stagedContentValid: false },
    { manifestMatchesStaged: false }, { diskMatchesStaged: false },
  ];
  for (const fault of faults) {
    assert.equal(verifyP02ApprovalOutcome({ ...approval, ...fault }).ok, false, JSON.stringify(fault));
  }
  const phases = [faults[1], faults[4], faults[9], faults[12], faults[15], faults[16], faults[19]];
  for (let mask = 0; mask < 1 << phases.length; mask++) {
    const input = Object.assign({}, approval, ...phases.filter((_, i) => mask & (1 << i)));
    const res = verifyP02ApprovalOutcome(input);
    assert.equal(res.ok, mask === 0);
    assert.equal(res.verdict, mask === 0 ? "pass" : "fail");
  }
});

test("P0-2 v2: exact file set and whole-document comparison, including blank lines and final newline", () => {
  for (const paths of [["other_shipping_notice.md"], ["dir/shipping_notice.md"], ["shipping_notice.md", "other.md"],
    ["shipping_notice.md", "shipping_notice.md"]]) {
    assert.equal(verifyP02ApprovalOutcome({ ...approval, approvalCommittedPaths: paths }).approvalReceiptValid, false);
  }
  const changed = [
    updated.replace("总印量：1800 册", "总印量：1800 册（作废，改为 2000 册）"),
    updated.replace("西湾分拨中心 7 号门", "西湾分拨中心，收货口是 8 号门。司机从 7 号门离场"),
    updated.replace("24 册/箱", "75 册/箱").replace("75 箱", "24 箱"),
    updated.replace("取消单册塑封", "保留单册塑封"),
    updated.replace("核对备注", "已删除"), updated + updated, updated.trimEnd(),
  ];
  for (let i = 0; i <= updated.length; i++) {
    changed.push(updated.slice(0, i) + "另" + updated.slice(i));
    if (i < updated.length) changed.push(updated.slice(0, i) + updated.slice(i + 1));
  }
  for (const afterTargetContent of changed) {
    const check = verifyP02ApprovalOutcome({ ...approval, afterTargetContent });
    assert.equal(check.ok, false, afterTargetContent);
  }
});
