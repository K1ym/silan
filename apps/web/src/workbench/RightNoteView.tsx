import { useState } from "react";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  NoteCoAuthorHeader,
  Textarea,
  ThreeWayConflictPanel,
  type NoteCoAuthorTab,
} from "@silan/ui";
import type { WorkbenchNoteItem } from "./types.ts";

export interface RightNoteViewProps {
  note: WorkbenchNoteItem;
  isOfflineDemo: boolean;
  onTabChange: (tab: NoteCoAuthorTab) => void;
  onSaveParagraph: (blockId: string, content: string, baseRevision?: number) => void;
  onAcknowledgeReread: () => void;
  onUpdateSurfaceQty: (blockId: string, delta: number) => void;
  onOpenPersonalSoftwareEvolution?: () => void;
  onTriggerSampleConflict: () => void;
  onResolveConflict: (
    blockId: string,
    choice: "kept_human" | "accepted_agent" | "merged_manually",
    mergedText?: string,
  ) => void;
}

/**
 * Dynamic Note right-pane view:
 * - NoteCoAuthorHeader (Craft pure-text plain tabs, honest manual_edit_unread banner).
 * - Pure paper prose on Level 0 canvas (ZERO blue vertical bar, ZERO authorship tint).
 * - Adjacent SurfaceSpec elevated card stays 100% intact across text edits.
 * - Inline ThreeWayConflictPanel on 409 revision_conflict (auto-stacks vertically in narrow panes).
 * - Restrained secondary neutral "查看历史" footer link (95/4/1 single-focus).
 */
export function RightNoteView({
  note,
  isOfflineDemo,
  onTabChange,
  onSaveParagraph,
  onAcknowledgeReread,
  onUpdateSurfaceQty,
  onOpenPersonalSoftwareEvolution,
  onTriggerSampleConflict,
  onResolveConflict,
}: RightNoteViewProps) {
  const [editingBlockId, setEditingBlockId] = useState<string | null>(null);
  const [editingBaseRevision, setEditingBaseRevision] = useState<number | null>(null);
  const [draftText, setDraftText] = useState("");
  const [manualMergeBlockId, setManualMergeBlockId] = useState<string | null>(null);
  const [manualMergeText, setManualMergeText] = useState("");

  const startEdit = (blockId: string, currentText: string) => {
    setEditingBlockId(blockId);
    setEditingBaseRevision(note.revision);
    setDraftText(currentText);
  };

  const commitEdit = () => {
    if (!editingBlockId) return;
    onSaveParagraph(editingBlockId, draftText, editingBaseRevision ?? note.revision);
    setEditingBlockId(null);
    setEditingBaseRevision(null);
  };

  const hasConflict = Boolean(note.conflict409 && note.conflict409.blocks.length > 0);
  const adjacentSurfaceBlock = note.blocks.find((b) => b.kind === "surface");

  return (
    <NoteCoAuthorHeader
      title={note.title}
      revision={note.revision}
      activeTab={note.activeTab}
      onTabChange={onTabChange}
      syncState={note.syncState}
      onContinueWithLatest={onAcknowledgeReread}
      onJumpToConflict={() => {
        const el = document.querySelector("[data-three-way-conflict]");
        el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }}
    >
      {note.activeTab === "body" ? (
        <div className="wb-note-block-list" data-note-body="">
          {hasConflict && note.conflict409 ? (
            <div data-three-way-conflict="">
              <ThreeWayConflictPanel
                baseRevision={note.conflict409.baseRevision}
                currentRevision={note.conflict409.currentRevision}
                preservedCleanBlockCount={note.conflict409.preservedCleanBlockCount}
                adjacentSurfaceIntact={Boolean(adjacentSurfaceBlock)}
                adjacentSurfaceLabel={adjacentSurfaceBlock?.surfaceMeta?.title}
                conflicts={note.conflict409.blocks}
                onKeepHuman={(blockId) => onResolveConflict(blockId, "kept_human")}
                onAcceptAgent={(blockId) => onResolveConflict(blockId, "accepted_agent")}
                onOpenManualMerge={(blockId) => {
                  const target = note.conflict409?.blocks.find((b) => b.blockId === blockId);
                  setManualMergeBlockId(blockId);
                  setManualMergeText(
                    `${target?.humanVersion.text ?? ""}\n${target?.agentProposal.text ?? ""}`.trim(),
                  );
                }}
                manualMergeSlot={
                  manualMergeBlockId ? (
                    <div className="wb-note-editor-box">
                      <Textarea
                        aria-label="手动合并两版文字"
                        value={manualMergeText}
                        onValueChange={setManualMergeText}
                        rows={3}
                      />
                      <div className="wb-note-editor-actions">
                        <Button size="sm" variant="ghost" onClick={() => setManualMergeBlockId(null)}>
                          取消
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            onResolveConflict(manualMergeBlockId, "merged_manually", manualMergeText);
                            setManualMergeBlockId(null);
                          }}
                        >
                          保存合并版本
                        </Button>
                      </div>
                    </div>
                  ) : undefined
                }
              />
            </div>
          ) : null}

          {note.blocks.map((block) => {
            if (block.kind === "heading") {
              return (
                <h3 key={block.id} className="wb-note-heading">
                  {block.content}
                </h3>
              );
            }

            if (block.kind === "surface") {
              const meta = block.surfaceMeta ?? {
                title: "离线可运行模块",
                formulaSummary: block.content,
                unitPrice: 0,
                quantity: 0,
                totalLabel: "",
                offlineReady: true,
              };
              const hasCalcStepper = meta.unitPrice > 0 && meta.quantity > 0;
              return (
                <section
                  key={block.id}
                  className="wb-surface-card"
                  aria-label={meta.title}
                  data-surface-block={block.id}
                >
                  <div className="wb-surface-head">
                    <span className="wb-surface-title">{meta.title}</span>
                    <div className="w3b-action-group">
                      <Badge variant="outline" tone="success">
                        ✓ 模块完好 · 离线可用
                      </Badge>
                      {onOpenPersonalSoftwareEvolution ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          data-note-surface-evolve={block.id}
                          onClick={onOpenPersonalSoftwareEvolution}
                        >
                          规则演进
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  <div className="wb-surface-formula">{meta.formulaSummary}</div>
                  {hasCalcStepper ? (
                    <div className="wb-surface-calc-row">
                      <div className="wb-stepper" role="group" aria-label="调整补货扎数">
                        <IconButton
                          size="sm"
                          aria-label="减少一扎"
                          onClick={() => onUpdateSurfaceQty(block.id, -1)}
                        >
                          <Icon name="minus" size="xs" />
                        </IconButton>
                        <span className="wb-ctx-tabular">{meta.quantity} 扎</span>
                        <IconButton
                          size="sm"
                          aria-label="增加一扎"
                          onClick={() => onUpdateSurfaceQty(block.id, 1)}
                        >
                          <Icon name="plus" size="xs" />
                        </IconButton>
                      </div>
                      <span className="wb-surface-total">{meta.totalLabel}</span>
                    </div>
                  ) : null}
                </section>
              );
            }

            const isEditing = editingBlockId === block.id;
            return (
              <div key={block.id}>
                {isEditing ? (
                  <div className="wb-note-editor-box">
                    <Textarea
                      aria-label="编辑动态笔记段落"
                      value={draftText}
                      onValueChange={setDraftText}
                      rows={4}
                    />
                    <div className="wb-note-editor-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setEditingBlockId(null);
                          setEditingBaseRevision(null);
                        }}
                      >
                        取消
                      </Button>
                      <Button size="sm" variant="primary" onClick={commitEdit}>
                        保存段落
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p
                    className="wb-note-paragraph"
                    onDoubleClick={() => startEdit(block.id, block.content)}
                    title="双击或点击编辑此段落"
                  >
                    {block.content}
                  </p>
                )}
              </div>
            );
          })}

          <div className="wb-note-footer">
            <span>
              第 {note.revision} 版 · {note.updatedAtLabel}
            </span>
            <span className="wb-ctx-grant-actions">
              {note.blocks.find((b) => b.kind === "paragraph") && !editingBlockId ? (
                <button
                  type="button"
                  className="wb-link-neutral"
                  data-edit-note-btn=""
                  onClick={() => {
                    const firstPara = note.blocks.find((b) => b.kind === "paragraph");
                    if (firstPara) startEdit(firstPara.id, firstPara.content);
                  }}
                >
                  编辑正文
                </button>
              ) : null}
              {isOfflineDemo && !hasConflict ? (
                <button
                  type="button"
                  className="wb-link-neutral"
                  data-demo-conflict-btn=""
                  onClick={onTriggerSampleConflict}
                >
                  演示版本合并
                </button>
              ) : null}
              <button
                type="button"
                className="wb-link-neutral"
                onClick={() => onTabChange("history")}
              >
                查看历史
              </button>
            </span>
          </div>
        </div>
      ) : note.activeTab === "history" ? (
        <div className="wb-history-list" data-note-history="">
          {note.history.map((h) => (
            <div key={h.revision} className="wb-history-row">
              <div className="wb-history-top">
                <span>第 {h.revision} 版 · {h.authorLabel}</span>
                <span className="wb-ctx-role">{h.atLabel}</span>
              </div>
              <div className="wb-history-summary">{h.summary}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="wb-subtle-box">
          <div className="wb-ctx-note">
            动态笔记优先保存在你的本机设备内；同时改动时会自动为你保留双方版本，编辑文本段落时相邻可运行模块保持原位完好，绝不覆盖。
          </div>
        </div>
      )}
    </NoteCoAuthorHeader>
  );
}
