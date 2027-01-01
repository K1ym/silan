import { Button } from "../../components/Button/Button.tsx";
import { DropdownMenu, type DropdownMenuItem } from "../../components/DropdownMenu/DropdownMenu.tsx";
import { Icon, type IconName } from "../../components/Icon/Icon.tsx";
import { cn } from "../../lib/cn.ts";

export interface HonestReceiptArtifactChip {
  readonly id: string;
  readonly kind: "note" | "canvas" | "bot";
  readonly title: string;
  readonly spaceId?: string;
  readonly spaceName?: string;
}

export interface HonestReceiptMoveSpaceOption {
  readonly id: string;
  readonly name: string;
}

export interface HonestReceiptProps {
  readonly status: "done" | "interrupted" | "unknown";
  readonly headline: string;
  readonly detail: string;
  readonly artifactLabel?: string;
  readonly artifacts?: readonly HonestReceiptArtifactChip[];
  readonly moveSpaceOptions?: readonly HonestReceiptMoveSpaceOption[];
  readonly onMoveArtifactSpace?: (artifact: HonestReceiptArtifactChip, targetSpaceId: string) => void;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
  readonly onOpenArtifact?: () => void;
  readonly onSelectArtifact?: (artifact: HonestReceiptArtifactChip) => void;
  readonly onUndo?: () => void;
}

function artifactChipIcon(kind: HonestReceiptArtifactChip["kind"]): IconName {
  if (kind === "canvas") return "layoutGrid";
  if (kind === "bot") return "bot";
  return "fileText";
}

function ArtifactChipItem({
  artifact,
  moveSpaceOptions,
  onMoveArtifactSpace,
  onOpenArtifact,
  onSelectArtifact,
}: {
  readonly artifact: HonestReceiptArtifactChip;
  readonly moveSpaceOptions?: readonly HonestReceiptMoveSpaceOption[];
  readonly onMoveArtifactSpace?: (artifact: HonestReceiptArtifactChip, targetSpaceId: string) => void;
  readonly onOpenArtifact?: () => void;
  readonly onSelectArtifact?: (artifact: HonestReceiptArtifactChip) => void;
}) {
  const clickable = Boolean(onSelectArtifact || onOpenArtifact);
  const destinationSpaceName = artifact.spaceName?.trim();

  const targetSpaces =
    artifact.kind === "note" && onMoveArtifactSpace && moveSpaceOptions
      ? moveSpaceOptions.filter((opt) =>
          artifact.spaceId
            ? opt.id !== artifact.spaceId
            : destinationSpaceName
              ? opt.name !== destinationSpaceName
              : moveSpaceOptions.length > 1,
        )
      : [];

  const moveMenuItems: DropdownMenuItem[] = targetSpaces.map((space, idx) => ({
    id: `move:${artifact.id}:${space.id}`,
    label: space.name,
    icon: "folder",
    ...(idx === 0 ? { groupLabel: "移动到空间" } : {}),
    onSelect: () => onMoveArtifactSpace!(artifact, space.id),
  }));

  const chipElement = !clickable ? (
    <span className="h-7 px-2.5 rounded-sm border border-hairline bg-surface inline-flex items-center gap-1.5 text-micro font-medium text-ink">
      <Icon name={artifactChipIcon(artifact.kind)} size="sm" className="text-accent shrink-0" />
      <span className="truncate max-w-[240px]">{artifact.title}</span>
    </span>
  ) : (
    <button
      type="button"
      onClick={() => {
        if (onSelectArtifact) onSelectArtifact(artifact);
        else onOpenArtifact?.();
      }}
      className="h-7 px-2.5 rounded-sm border border-hairline bg-surface hover:bg-surface-hover hover:border-subtle inline-flex items-center gap-1.5 text-micro font-medium text-ink transition-colors cursor-pointer"
    >
      <Icon name={artifactChipIcon(artifact.kind)} size="sm" className="text-accent shrink-0" />
      <span className="truncate max-w-[240px]">{artifact.title}</span>
      <Icon name="externalLink" size={12} className="text-ink-muted shrink-0" />
    </button>
  );

  if (!destinationSpaceName && moveMenuItems.length === 0) {
    return chipElement;
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {chipElement}
      {destinationSpaceName ? (
        <span className="text-micro text-ink-muted whitespace-nowrap">
          已存到「{destinationSpaceName}」
        </span>
      ) : null}
      {moveMenuItems.length > 0 ? (
        <DropdownMenu
          side="bottom"
          align="start"
          items={moveMenuItems}
          trigger={
            <button
              type="button"
              className="h-6 px-2 rounded-xs text-micro text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap select-none"
            >
              <span>改位置</span>
              <Icon name="chevronDown" size={12} className="text-ink-muted shrink-0" />
            </button>
          }
        />
      ) : null}
    </span>
  );
}

export function HonestReceipt({
  status,
  headline,
  detail,
  artifactLabel,
  artifacts,
  moveSpaceOptions,
  onMoveArtifactSpace,
  actionLabel,
  onAction,
  onOpenArtifact,
  onSelectArtifact,
  onUndo,
}: HonestReceiptProps) {
  if (status === "done" && artifacts && artifacts.length > 0 && !onUndo && !onAction) {
    return (
      <div className="flex flex-wrap items-center gap-1.5" aria-label="已生成或更新的内容">
        {artifacts.map((art) => (
          <ArtifactChipItem
            key={`${art.kind}:${art.id}`}
            artifact={art}
            moveSpaceOptions={moveSpaceOptions}
            onMoveArtifactSpace={onMoveArtifactSpace}
            onOpenArtifact={onOpenArtifact}
            onSelectArtifact={onSelectArtifact}
          />
        ))}
      </div>
    );
  }

  return (
    <div className="rounded-card bg-recessed px-3.5 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon
            name={status === "done" ? "checkCircle" : "alert"}
            size="sm"
            className={cn(
              "shrink-0",
              status === "done" ? "text-accent" : "text-confirm",
            )}
          />
          <span className="text-caption font-medium text-ink truncate">{headline}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onAction && actionLabel ? (
            <Button variant="secondary" size="xs" onClick={onAction}>
              <Icon name="key" size="sm" />
              {actionLabel}
            </Button>
          ) : null}
          {(!artifacts || artifacts.length === 0) && onOpenArtifact && artifactLabel ? (
            <Button variant="ghost" size="xs" onClick={onOpenArtifact}>
              {artifactLabel}
            </Button>
          ) : null}
          {onUndo ? (
            <Button variant="ghost" size="xs" onClick={onUndo}>
              <Icon name="undo" size="sm" />
              撤回
            </Button>
          ) : null}
        </div>
      </div>
      {detail ? <p className="text-caption text-ink-secondary pl-6">{detail}</p> : null}
      {artifacts && artifacts.length > 0 ? (
        <div className="pl-6 pt-0.5 flex flex-wrap items-center gap-1.5">
          {artifacts.map((art) => (
            <ArtifactChipItem
              key={`${art.kind}:${art.id}`}
              artifact={art}
              moveSpaceOptions={moveSpaceOptions}
              onMoveArtifactSpace={onMoveArtifactSpace}
              onOpenArtifact={onOpenArtifact}
              onSelectArtifact={onSelectArtifact}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
