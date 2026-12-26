import { Suspense, lazy, useMemo, useRef, useState } from "react";
import { Badge, Button, Dialog, Icon, Input } from "@silan/ui";
import { ContentCard, type ContentCardTone } from "@silan/ui/components";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { SilanW3bClient, W3bShredded410Handler } from "../../transport/w3b-client.ts";
import { createW5W6Client, type SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type {
  ConnectionMode,
  WorkbenchFileItem,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "../../workbench/types.ts";
import { SpaceMediaVoiceSection } from "./SpaceMediaVoiceSection.tsx";
import { SpaceRecipeDialog } from "./SpaceRecipeDialog.tsx";
import { SHARED_ISOLATION_DISCLOSURE } from "./spaces-helpers.ts";

const SharedSpacePanel = lazy(() =>
  import("./SharedSpacePanel.tsx").then((m) => ({ default: m.SharedSpacePanel })),
);

const InfiniteCanvasView = lazy(() =>
  import("../canvas/InfiniteCanvasView.tsx").then((m) => ({ default: m.InfiniteCanvasView })),
);

export interface SpacesViewProps {
  readonly connectionMode: ConnectionMode;
  readonly client: SilanW3aClient;
  readonly w5w6Client?: SilanW5W6Client;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly spaces: readonly WorkbenchSpaceItem[];
  readonly notes?: Readonly<Record<string, WorkbenchNoteItem>>;
  readonly files?: readonly WorkbenchFileItem[];
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onSelectSpaceKeepTab?: (spaceId: string) => void;
  readonly onOpenRightTab?: (tabId: string) => void;
  readonly onOpenForgetSpace: (spaceId: string) => void;
  readonly onCreatePersonalSpace: (input: { name: string; description?: string }) => Promise<boolean>;
  readonly onRefreshSpaces: () => Promise<void>;
  readonly onReturnToChat: () => void;
  readonly onNotify: (message: string) => void;
}

const SPACE_TONES: readonly ContentCardTone[] = ["mist", "sage", "warm", "stone"];

/**
 * Tab 4 · 空间与画布工作面:
 * - Craft-grade 3-column ContentCard gallery separating Personal Private Spaces & 3–5 Person Shared Spaces.
 * - Preserves `[data-space-card]`, `[data-space-open-canvas]`, `[data-space-forget-trigger]` for Gate G2 & UI tests.
 * - Integrates BE-W5 Portable Space Recipe export/import, AttachmentGallery + VoiceRecorderBar (ASR 503 honest notice).
 * - Entering canvas collapses all outer chrome into a 100% fullscreen `@xyflow/react` dot-grid canvas (strictly lazy).
 */
export function SpacesView({
  connectionMode,
  client,
  w5w6Client: injectedW5W6,
  daemonClient,
  w3bClient,
  onShredded410,
  activeSpace,
  spaces,
  notes = {},
  files = [],
  onSelectSpace,
  onSelectSpaceKeepTab,
  onOpenRightTab,
  onOpenForgetSpace,
  onCreatePersonalSpace,
  onRefreshSpaces,
  onReturnToChat,
  onNotify,
}: SpacesViewProps) {
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;

  const w5w6Client = useMemo(
    () =>
      injectedW5W6 ??
      (daemonClient
        ? createW5W6Client(daemonClient, {
            onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
          })
        : null),
    [daemonClient, injectedW5W6],
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [recipeDialog, setRecipeDialog] = useState<{
    open: boolean;
    mode: "export" | "import";
    space: WorkbenchSpaceItem | null;
  }>({ open: false, mode: "export", space: null });
  const [spaceName, setSpaceName] = useState("");
  const [spaceDesc, setSpaceDesc] = useState("");
  const [creating, setCreating] = useState(false);

  const personalSpaces = spaces.filter((s) => s.kind === "personal");
  const sharedSpaces = spaces.filter((s) => s.kind === "shared");

  const noteCountBySpace = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of Object.values(notes)) {
      map.set(n.spaceId, (map.get(n.spaceId) ?? 0) + 1);
    }
    return map;
  }, [notes]);

  const handleCreatePersonal = async () => {
    const trimmed = spaceName.trim();
    if (!trimmed) return;
    setCreating(true);
    try {
      const ok = await onCreatePersonalSpace({
        name: trimmed,
        description: spaceDesc.trim() || undefined,
      });
      if (ok) {
        setCreateOpen(false);
        setSpaceName("");
        setSpaceDesc("");
      }
    } finally {
      setCreating(false);
    }
  };

  // 100% Fullscreen Infinite Canvas Mode — hides all surrounding forms & sidebars!
  if (canvasOpen && (w3bClient || daemonClient)) {
    return (
      <div
        data-secondary-view="spaces"
        data-spaces-canvas-mode="true"
        className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background"
      >
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center bg-card-tray p-6 text-xs text-muted-foreground">
              正在按需加载无边画布引擎…
            </div>
          }
        >
          <InfiniteCanvasView
            connectionMode={connectionMode}
            daemonClient={daemonClient}
            w3bClient={w3bClient}
            onShredded410={onShredded410}
            activeSpace={activeSpace}
            notes={notes}
            onOpenRightTab={onOpenRightTab}
            onClose={() => setCanvasOpen(false)}
            onNotify={onNotify}
          />
        </Suspense>
      </div>
    );
  }

  const renderSpaceCard = (space: WorkbenchSpaceItem, idx: number) => {
    const isActive = activeSpace?.id === space.id;
    const docCount = noteCountBySpace.get(space.id) ?? 0;
    const tone: ContentCardTone =
      space.kind === "shared" ? "mist" : SPACE_TONES[idx % SPACE_TONES.length] ?? "sage";

    return (
      <div key={space.id} data-space-card={space.id} className="flex flex-col">
        <ContentCard
          tone={tone}
          title={space.name}
          meta={
            space.kind === "shared"
              ? `共享空间 · ${space.members.length} 人协作`
              : "个人私人空间 · 仅本机加密"
          }
          badge={
            isActive ? (
              <Badge variant="soft" tone="accent">
                当前
              </Badge>
            ) : space.archived ? (
              <Badge variant="outline">已归档</Badge>
            ) : (
              <Badge variant="outline">{docCount} 篇</Badge>
            )
          }
          preview={
            <div className="flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground">
              <p className="m-0 line-clamp-2 text-foreground/85">
                {space.description || "独立隔离的个人工作与生活资料空间。"}
              </p>
              <p className="m-0 line-clamp-2 text-[11px] opacity-85">
                {space.kind === "shared"
                  ? space.isolationBoundaryNote || SHARED_ISOLATION_DISCLOSURE
                  : space.isolationBoundaryNote || "仅保存在你的本机设备，不向任何协作者共享。"}
              </p>
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {space.members.slice(0, 3).map((m) => (
                  <span
                    key={m.id}
                    className="inline-flex items-center rounded-md border border-border-hairline bg-card/80 px-1.5 py-0.5 text-[10.5px] text-muted-foreground"
                  >
                    {m.displayName}
                  </span>
                ))}
              </div>
            </div>
          }
          footer={
            <div className="flex w-full flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1">
                {w3bClient || daemonClient ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    leading={<Icon name="grid" size="xs" />}
                    data-space-open-canvas={space.id}
                    onClick={() => {
                      (onSelectSpaceKeepTab ?? onSelectSpace)(space.id);
                      setCanvasOpen(true);
                    }}
                  >
                    画布
                  </Button>
                ) : null}
                <Button size="sm" variant="secondary" onClick={() => onSelectSpace(space.id)}>
                  进入
                </Button>
                {w5w6Client ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    data-space-export-recipe={space.id}
                    onClick={() =>
                      setRecipeDialog({ open: true, mode: "export", space })
                    }
                  >
                    配方
                  </Button>
                ) : null}
              </div>
              <Button
                size="sm"
                variant="danger-ghost"
                data-space-forget-trigger={space.id}
                onClick={() => onOpenForgetSpace(space.id)}
              >
                彻底遗忘…
              </Button>
            </div>
          }
          className={isActive ? "h-full ring-1 ring-foreground/25" : "h-full"}
        />
      </div>
    );
  };

  return (
    <div
      data-secondary-view="spaces"
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-card-tray px-4 py-6 sm:px-6"
    >
      <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-6">
        {/* Clean Space Gallery Header */}
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h1 className="wb-page-title">空间与画布</h1>
            <p className="text-xs text-muted-foreground">
              个人空间与 3–5 人共享空间严格隔离；支持无边白板画布与可移植零密钥空间配方。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {w5w6Client ? (
              <Button
                size="sm"
                variant="ghost"
                leading={<Icon name="upload" size="xs" />}
                data-space-import-recipe-btn=""
                onClick={() => setRecipeDialog({ open: true, mode: "import", space: null })}
              >
                导入配方
              </Button>
            ) : null}
            {w3bClient || daemonClient ? (
              <Button
                size="sm"
                variant="secondary"
                leading={<Icon name="grid" size="xs" />}
                data-spaces-open-canvas-btn=""
                onClick={() => setCanvasOpen(true)}
              >
                打开无边画布
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="primary"
              leading={<Icon name="plus" size="xs" />}
              data-create-personal-space-btn=""
              onClick={() => setCreateOpen(true)}
            >
              新建个人空间
            </Button>
            <Button size="sm" variant="secondary" onClick={onReturnToChat}>
              回到对话
            </Button>
          </div>
        </header>

        {/* 1. Personal Private Spaces 3-Col Gallery */}
        <section
          aria-label="个人私人空间"
          data-personal-spaces-section=""
          className="flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <h2 className="m-0 text-sm font-semibold text-foreground">
              个人私人空间（{personalSpaces.length}）
            </h2>
            <span className="text-xs text-muted-foreground">
              默认仅本机可见，绝不自动跨空间外传
            </span>
          </div>
          {personalSpaces.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-hairline bg-card/70 px-6 py-8 text-center text-xs text-muted-foreground">
              当前还没有个人私人空间，点击右上角即可新建。
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {personalSpaces.map((sp, i) => renderSpaceCard(sp, i))}
            </div>
          )}
        </section>

        {/* 2. Shared Spaces 3-Col Gallery */}
        <section
          aria-label="共享空间清单"
          data-shared-spaces-section=""
          className="flex flex-col gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
            <h2 className="m-0 text-sm font-semibold text-foreground">
              3–5 人共享空间（{sharedSpaces.length}）
            </h2>
            <span className="text-xs text-muted-foreground">
              仅共享约定交付物，个人记忆与私密信息默认隔离
            </span>
          </div>
          {sharedSpaces.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-hairline bg-card/70 px-6 py-8 text-center text-xs text-muted-foreground">
              还没有加入或创建共享空间，可在下方共享协作区随时建立。
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {sharedSpaces.map((sp, i) => renderSpaceCard(sp, i + 1))}
            </div>
          )}
        </section>

        {/* 3. Space Attachments & Voice Memo ASR (BE-W5) */}
        {w5w6Client ? (
          <SpaceMediaVoiceSection
            connectionMode={connectionMode}
            w5w6Client={w5w6Client}
            activeSpace={activeSpace}
            files={files}
            onNotify={onNotify}
          />
        ) : null}

        {/* 4. Shared Space Governance & Collaborations */}
        <Suspense
          fallback={
            <div className="rounded-2xl border border-border-hairline bg-card p-5 text-xs text-muted-foreground">
              正在加载共享空间成员与协作管理…
            </div>
          }
        >
          <SharedSpacePanel
            connectionMode={connectionMode}
            client={client}
            activeSpaceId={activeSpace?.id ?? ""}
            onRefreshSpaces={onRefreshSpaces}
            onNotify={onNotify}
          />
        </Suspense>

        {/* Create Personal Space Dialog */}
        <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
          <Dialog.Portal>
            <Dialog.Content aria-label="新建个人私人空间" data-create-personal-dialog="">
              <Dialog.Header>
                <div>
                  <Dialog.Title>新建个人私人空间</Dialog.Title>
                  <Dialog.Description>
                    为一段独立的生活、学习或主题建立本机隔离空间，资料与记忆默认互不混杂。
                  </Dialog.Description>
                </div>
              </Dialog.Header>
              <Dialog.Body>
                <div className="flex flex-col gap-3.5">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground" htmlFor="w3a-personal-space-name">
                      空间名称
                    </label>
                    <Input
                      id="w3a-personal-space-name"
                      size="sm"
                      value={spaceName}
                      onValueChange={setSpaceName}
                      placeholder="例如：书单与写作笔记"
                      data-personal-space-name-input=""
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-foreground" htmlFor="w3a-personal-space-desc">
                      空间简介（选填）
                    </label>
                    <Input
                      id="w3a-personal-space-desc"
                      size="sm"
                      value={spaceDesc}
                      onValueChange={setSpaceDesc}
                      placeholder="简单写下这个空间用来装什么"
                      data-personal-space-desc-input=""
                    />
                  </div>
                </div>
              </Dialog.Body>
              <Dialog.Footer split>
                <Button variant="secondary" onClick={() => setCreateOpen(false)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  loading={creating}
                  disabled={spaceName.trim().length === 0}
                  data-confirm-create-personal-btn=""
                  onClick={() => void handleCreatePersonal()}
                >
                  创建空间
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        {/* BE-W5 Portable Space Recipe Export / Import Dialog */}
        {w5w6Client ? (
          <SpaceRecipeDialog
            open={recipeDialog.open}
            mode={recipeDialog.mode}
            connectionMode={connectionMode}
            w5w6Client={w5w6Client}
            targetSpace={recipeDialog.space}
            onClose={() => setRecipeDialog((prev) => ({ ...prev, open: false }))}
            onImported={onRefreshSpaces}
            onNotify={onNotify}
          />
        ) : null}
      </div>
    </div>
  );
}
