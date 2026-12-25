import type { HTMLAttributes, Ref, RefObject } from "react";
import { AlertDialog, Button, Icon } from "../../components/index.ts";
import styles from "./Delegation.module.css";

export interface IrreversibleForgetDialogProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  ref?: Ref<HTMLDivElement>;
  open: boolean;
  targetName: string;
  /** Explicit honesty note stating already sent or exported copies are unaffected. */
  externalCopyBoundaryNote: string;
  description?: string;
  eyebrowLabel?: string;
  archiveLabel?: string;
  cancelLabel?: string;
  confirmLabel?: string;
  submitting?: boolean;
  /** Optional trigger element ref for explicit focus restoration when closed. */
  returnFocusRef?: RefObject<HTMLElement | null>;
  onArchiveInstead: () => void;
  /** Initial focus is strictly locked on Cancel; accidental Enter or backdrop click cannot destroy data. */
  onCancel: () => void;
  onConfirmForget: () => void;
}

/**
 * Pattern 2D: Irreversible zero-byte physical forget confirmation AlertDialog
 * (docs/design/patterns/coauthor-delegation.md §2.2–2.5, C-1 410 compartment_shredded).
 * - Built strictly on components/AlertDialog (role="alertdialog", inert background, z: 59/60, zero blur).
 * - Locks initial focus onto the safe "取消" button, blocks backdrop dismissal & accidental Enter.
 * - Explicitly offers reversible "改为归档" on bottom-left and states external/exported copy boundary.
 */
export function IrreversibleForgetDialog({
  ref,
  open,
  targetName,
  externalCopyBoundaryNote,
  description,
  eyebrowLabel = "立即生效 · 不可逆物理清理",
  archiveLabel = "改为归档",
  cancelLabel = "取消",
  confirmLabel = "彻底遗忘此空间",
  submitting = false,
  returnFocusRef,
  onArchiveInstead,
  onCancel,
  onConfirmForget,
  ...rest
}: IrreversibleForgetDialogProps) {
  const defaultDesc =
    "将物理清理此空间内的全部笔记、对话、记忆索引与本地恢复快照，重启后亦无法找回。若只是暂时不想看到，可选择「归档」。";

  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) {
          onCancel();
        }
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Content
          ref={ref}
          finalFocus={returnFocusRef ?? true}
          data-irreversible-forget-dialog=""
          {...rest}
        >
          <AlertDialog.Eyebrow tone="danger">{eyebrowLabel}</AlertDialog.Eyebrow>
          <AlertDialog.Title>彻底遗忘「{targetName}」？</AlertDialog.Title>
          <AlertDialog.Description>
            <span>{description ?? defaultDesc}</span>
            <span className={styles.forgetBoundaryNote}>{externalCopyBoundaryNote}</span>
          </AlertDialog.Description>
          <AlertDialog.Footer split>
            <Button
              variant="ghost"
              leading={<Icon name="archive" size="xs" />}
              disabled={submitting}
              data-forget-action="archive"
              onClick={onArchiveInstead}
            >
              {archiveLabel}
            </Button>

            <div className={styles.forgetActionGroup}>
              <AlertDialog.Cancel
                render={
                  <Button variant="secondary" disabled={submitting} data-forget-action="cancel">
                    {cancelLabel}
                  </Button>
                }
              />
              <Button
                variant="danger"
                loading={submitting}
                data-forget-action="confirm"
                onClick={onConfirmForget}
              >
                {confirmLabel}
              </Button>
            </div>
          </AlertDialog.Footer>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
