import {
  Badge,
  Button,
  Icon,
  RightInspectorAction,
  RightInspectorRow,
  RightInspectorSection,
  Separator,
} from "@silan/ui/components";
import type {
  ContextWindowSnapshot,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "./types.ts";

export interface RightContextViewProps {
  activeSpace: WorkbenchSpaceItem | null;
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  contextSnapshot: ContextWindowSnapshot;
  onOpenNoteTab: (noteId: string) => void;
  onOpenArtifactTab: () => void;
  onRevokeGrant: (grantId: string) => void;
  onOpenPersonalSoftwareEvolution?: () => void;
}

export function RightContextView({
  activeSpace,
  notes,
  contextSnapshot,
  onOpenNoteTab,
  onOpenArtifactTab,
  onRevokeGrant,
  onOpenPersonalSoftwareEvolution,
}: RightContextViewProps) {
  const spaceNotes = Object.values(notes).filter(
    (note) => !activeSpace || note.spaceId === activeSpace.id,
  );
  const visibleNotes = spaceNotes.length > 0 ? spaceNotes : Object.values(notes);
  const activeGrants = contextSnapshot.activeGrants.filter((g) => g.status === "active");

  return (
    <div
      className="flex h-full flex-col gap-5 overflow-y-auto bg-surface-subtle/50 p-4"
      data-right-view="context"
    >
      <RightInspectorSection title="已引用本机资料">
        {visibleNotes.map((note) => (
          <RightInspectorAction
            key={note.id}
            icon={<Icon name="file-text" size="xs" />}
            label={note.title}
            trailing={`v${note.revision}`}
            onClick={() => onOpenNoteTab(note.id)}
          />
        ))}
        {contextSnapshot.recentSourceTouches.slice(0, 3).map((touch) => (
          <RightInspectorRow
            key={touch.id}
            icon={<Icon name="book-open" size="xs" />}
            label={touch.label}
            value={touch.timeLabel}
          />
        ))}
      </RightInspectorSection>

      <Separator />

      <RightInspectorSection title="当前生效托付">
        {activeGrants.length === 0 ? (
          <p className="m-0 px-2 text-xs leading-relaxed text-muted-foreground">
            当前对话仅限本机只读与草稿整理，无持续写入或外发托付。
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {activeGrants.map((grant) => (
              <div
                key={grant.grantId}
                className="flex flex-col gap-1.5 rounded-[10px] border border-border/75 bg-card p-3 shadow-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-foreground">
                    {grant.scopeName}
                  </span>
                  <Badge variant="outline" tone="neutral">
                    {grant.termLabel}
                  </Badge>
                </div>
                <p className="m-0 text-[11.5px] leading-relaxed text-muted-foreground">
                  {grant.exclusionNote}
                </p>
                <div className="flex items-center justify-end pt-0.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => onRevokeGrant(grant.grantId)}
                  >
                    收回权限
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </RightInspectorSection>

      <Separator />

      <RightInspectorSection title="本轮执行边界">
        <RightInspectorRow
          icon={<Icon name="folder" size="xs" />}
          label="所在空间"
          value={activeSpace?.name ?? "当前空间"}
        />
        <RightInspectorRow
          icon={<Icon name="shield-check" size="xs" />}
          label="隔离策略"
          value="空间物理隔离"
        />
        <RightInspectorRow
          icon={<Icon name="lock" size="xs" />}
          label="外部发送"
          value="0 次"
        />
        <p className="m-0 px-2 pt-1 text-[11.5px] leading-relaxed text-muted-foreground">
          {contextSnapshot.isolationBoundaryNote}
        </p>
      </RightInspectorSection>

      <Separator />

      <RightInspectorSection title="产物草稿与演进">
        <RightInspectorAction
          icon={<Icon name="table-2" size="xs" />}
          label="打开结构化对比表"
          onClick={onOpenArtifactTab}
        />
        {onOpenPersonalSoftwareEvolution ? (
          <RightInspectorAction
            icon={<Icon name="sliders" size="xs" />}
            label="个人软件演进"
            onClick={onOpenPersonalSoftwareEvolution}
          />
        ) : null}
      </RightInspectorSection>
    </div>
  );
}
