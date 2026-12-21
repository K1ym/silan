/**
 * Pure domain-neutral UI contract types for `@silan/ui`.
 * Zero coupling to backend Ring-0/1/1.5 types, React Query, or Zustand.
 */

export type SilanTone = "neutral" | "accent" | "green" | "amber" | "red";

export type PerfMode = "balanced" | "smooth";

export type SecretRedactor = (raw: string) => { cleaned: string; redactedCount: number };

export type SemanticDiffLine = {
  kind: "add" | "del" | "hunk" | "ctx";
  text: string;
};

export type DescriptionItem = {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
};

export type ApprovalItem = {
  id: string;
  statusLabel: string;
  statusTone: SilanTone;
  actionable: boolean;
  inProgress?: boolean;
  title: string;
  subtitle: string;
  target?: string | null;
  outcomeDetail?: string | null;
};

export type FailoverNoticeItem = {
  id: string;
  fromLabel: string;
  toLabel: string;
  reasonCopy: string;
};

export type ToolCallStatus = "requested" | "running" | "completed" | "failed";

export type ToolCallDisplayItem = {
  key: string;
  name: string;
  label: string;
  groupName?: string;
  isReadKind?: boolean;
  status: ToolCallStatus;
  argsDetail?: string | null;
  resultDetail?: string | null;
};

export type ExecutionStepItem = {
  id: string;
  stepIndex?: number;
  title: string;
  status: "running" | "done" | "error" | "waiting" | "thinking";
  statusLabel: string;
  statusTone: SilanTone;
  startedAtMs?: number;
  endedAtMs?: number;
  durationMs?: number;
  outputPreview?: string | null;
  isSandbox?: boolean;
};

export type ExecutionNoticeItem = {
  label: string;
  detail?: string | null;
  attempt?: number;
  maxAttempts?: number;
};

export type BatchDiffTab = {
  id: string;
  label: string;
  diff: string;
  bytesChanged: number;
};

export type BatchConfirmItem = {
  batchId: string;
  summary: string;
  totalTargets: number;
  status: string;
  statusLabel: string;
  statusTone: SilanTone;
  canDecide: boolean;
  canUndo: boolean;
  tabs: readonly BatchDiffTab[];
  conflictPaths?: readonly string[];
  undoNotice?: {
    kind: "undone" | "conflict";
    title: string;
    detail?: string | null;
    conflictPaths?: readonly string[];
  } | null;
  wakeRejectedCopy?: string | null;
  errorCopy?: string | null;
};

import type React from "react";
