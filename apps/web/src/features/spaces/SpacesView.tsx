import { Suspense, lazy, useMemo, useRef, useState } from "react";
import { Badge, Button, Dialog, Icon, IconButton, Input, Menu } from "@silan/ui";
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
const SpaceMediaVoiceSection = lazy(() =>
  import("./SpaceMediaVoiceSection.tsx").then((m) => ({ default: m.SpaceMediaVoiceSection })),
);
import { SpaceRecipeDialog } from "./SpaceRecipeDialog.tsx";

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
  readonly onNotify: (message: string) => void;
}

const SPACE_TONES: readonly ContentCardTone[] = ["mist", "sage", "warm", "stone"];

/**
 * Tab 4 · 空间（Craft 极简空间画廊 + 100% 满屏无边画布）:
 * - Minimalist top bar: `空间` + `+ 新建空间` + `···` menu (on-demand modals for Recipe, Voice, Attachments, Shared Spaces).
 * - Breathing space card gallery: each card has ONLY `打开画布` + `···` menu (zero 4-button clutter!).
 * - Entering canvas collapses outer chrome into a 100% fullscreen lazy-loaded `@xyflow/react` dot-grid canvas.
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
  const [sharedModalOpen, setSharedModalOpen] = useState(false);
  const [mediaModalMode, setMediaModalMode] = useState<"voice" | "attachments" | null>(null);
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

  // 100% Fullscreen Infinite Canvas Mode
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
              正在加载无边画布…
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
      <div key={space.id} data-space-card={space.id} className="flex min-w-0 flex-col">
        <ContentCard
          tone={tone}
          title={space.name}
          meta={
            space.kind === "shared"
              ? `${space.members.length} 人协作 · ${docCount} 篇文档`
              : `${docCount} 篇文档`
          }
          badge={
            isActive ? (
              <Badge variant="soft" tone="accent">
                当前
              </Badge>
            ) : space.archived ? (
              <Badge variant="outline">已归档</Badge>
            ) : space.kind === "shared" ? (
              <Badge variant="outline">共享</Badge>
            ) : undefined
          }
          preview={
            <div className="flex flex-col gap-2.5 text-xs leading-relaxed text-muted-foreground">
              <p className="m-0 line-clamp-2 text-foreground/85">
                {space.description || "独立的个人资料与想法空间。"}
              </p>
              {space.members.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1">
                  {space.members.slice(0, 3).map((m) => (
                    <span
                      key={m.id}
                      className="inline-flex items-center rounded-md bg-surface-subtle px-1.5 py-0.5 text-[11px] text-muted-foreground"
                    >
                      {m.displayName}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          }
          footer={
            <div className="flex w-full items-center justify-between gap-2">
              {w3bClient || daemonClient ? (
                <Button
                  size="sm"
                  variant="secondary"
                  leading={<Icon name="grid" size="xs" />}
                  data-space-open-canvas={space.id}
                  onClick={() => {
                    (onSelectSpaceKeepTab ?? onSelectSpace)(space.id);
                    setCanvasOpen(true);
                  }}
                >
                  打开画布
                </Button>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => onSelectSpace(space.id)}>
                  进入
                </Button>
              )}

              <Menu.Root>
                <Menu.Trigger
                  render={
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={`${space.name} 更多操作`}
                      data-space-menu={space.id}
                    >
                      <Icon name="more-horizontal" size="xs" />
                    </IconButton>
                  }
                />
                <Menu.Portal>
                  <Menu.Content align="end" sideOffset={6} className="w-44">
                    <Menu.Item
                      leading={<Icon name="arrow-right" size="xs" />}
                      onSelect={() => onSelectSpace(space.id)}
                    >
                      进入空间
                    </Menu.Item>
                    {space.kind === "shared" ? (
                      <Menu.Item
                        leading={<Icon name="layers" size="xs" />}
                        onSelect={() => setSharedModalOpen(true)}
                      >
                        共享协作管理…
                      </Menu.Item>
                    ) : null}
                    {w5w6Client ? (
                      <Menu.Item
                        leading={<Icon name="download" size="xs" />}
                        data-space-export-recipe={space.id}
                        onSelect={() => setRecipeDialog({ open: true, mode: "export", space })}
                      >
                        导出空间配方…
                      </Menu.Item>
                    ) : null}
                    <Menu.Separator />
                    <Menu.Item
                      className="text-danger-text"
                      leading={<Icon name="trash-2" size="xs" />}
                      data-space-forget-trigger={space.id}
                      onSelect={() => onOpenForgetSpace(space.id)}
                    >
                      彻底遗忘空间…
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Portal>
              </Menu.Root>
            </div>
          }
          className="h-full"
        />
      </div>
    );
  };

  return (
    <div
      data-secondary-view="spaces"
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-card-tray"
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-7 sm:py-8">
        {/* Minimalist Craft Spaces Header */}
        <header className="flex items-center justify-between gap-3">
          <h1 className="wb-page-title">空间</h1>

          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="primary"
              leading={<Icon name="plus" size="xs" />}
              data-create-personal-space-btn=""
              onClick={() => setCreateOpen(true)}
            >
              新建空间
            </Button>

            <Menu.Root>
              <Menu.Trigger
                render={
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="空间更多功能"
                    data-spaces-more-btn=""
                  >
                    <Icon name="more-horizontal" size="xs" />
                  </IconButton>
                }
              />
              <Menu.Portal>
                <Menu.Content align="end" sideOffset={6} className="w-48">
                  {w5w6Client ? (
                    <Menu.Item
                      leading={<Icon name="upload" size="xs" />}
                      data-spaces-import-recipe-btn=""
                      onSelect={() =>
                        setRecipeDialog({ open: true, mode: "import", space: activeSpace })
                      }
                    >
                      导入空间配方…
                    </Menu.Item>
                  ) : null}
                  {w5w6Client ? (
                    <Menu.Item
                      leading={<Icon name="mic" size="xs" />}
                      data-spaces-voice-memo-btn=""
                      onSelect={() => setMediaModalMode("voice")}
                    >
                      语音备忘录入…
                    </Menu.Item>
                  ) : null}
                  <Menu.Item
                    leading={<Icon name="paperclip" size="xs" />}
                    data-spaces-attachments-btn=""
                    onSelect={() => setMediaModalMode("attachments")}
                  >
                    空间附件预览…
                  </Menu.Item>
                  <Menu.Separator />
                  <Menu.Item
                    leading={<Icon name="layers" size="xs" />}
                    data-spaces-shared-manage-btn=""
                    onSelect={() => setSharedModalOpen(true)}
                  >
                    管理共享协作…
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          </div>
        </header>

        {/* Personal Private Spaces */}
        <section aria-label="个人空间" className="flex flex-col gap-3">
          <h2 className="m-0 text-xs font-medium text-muted-foreground">
            个人空间（{personalSpaces.length}）
          </h2>
          {personalSpaces.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-hairline bg-card/60 px-6 py-10 text-center text-xs text-muted-foreground">
              还没有个人空间，点击右上角「新建空间」即可创建。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {personalSpaces.map((sp, i) => renderSpaceCard(sp, i))}
            </div>
          )}
        </section>

        {/* Shared Collaboration Spaces */}
        {sharedSpaces.length > 0 ? (
          <section aria-label="共享空间" className="flex flex-col gap-3">
            <h2 className="m-0 text-xs font-medium text-muted-foreground">
              共享空间（{sharedSpaces.length}）
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {sharedSpaces.map((sp, i) => renderSpaceCard(sp, i + 1))}
            </div>
          </section>
        ) : null}
      </div>

      {/* Create Personal Space Dialog */}
      <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
        <Dialog.Portal>
          <Dialog.Content aria-label="新建空间" data-create-personal-space-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>新建空间</Dialog.Title>
                <Dialog.Description>独立保存于本机，与共享空间默认隔离。</Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground" htmlFor="w3a-new-space-name">
                    空间名称
                  </label>
                  <Input
                    id="w3a-new-space-name"
                    size="sm"
                    value={spaceName}
                    onValueChange={setSpaceName}
                    placeholder="例如：读书笔记、旅行规划"
                    data-new-space-name-input=""
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-foreground" htmlFor="w3a-new-space-desc">
                    简介（可选）
                  </label>
                  <Input
                    id="w3a-new-space-desc"
                    size="sm"
                    value={spaceDesc}
                    onValueChange={setSpaceDesc}
                    placeholder="一句简短说明"
                  />
                </div>
              </div>
            </Dialog.Body>
            <Dialog.Footer>
              <Button size="sm" variant="ghost" onClick={() => setCreateOpen(false)}>
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                loading={creating}
                disabled={spaceName.trim().length === 0}
                data-confirm-create-space=""
                onClick={() => void handleCreatePersonal()}
              >
                创建
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* On-Demand Shared Space Management Dialog */}
      <Dialog.Root open={sharedModalOpen} onOpenChange={setSharedModalOpen}>
        <Dialog.Portal>
          <Dialog.Content
            aria-label="共享协作空间管理"
            data-shared-space-dialog=""
            className="max-w-3xl"
          >
            <Dialog.Header>
              <div>
                <Dialog.Title>共享协作空间</Dialog.Title>
                <Dialog.Description>管理成员权限、邀请码与共享状态。</Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body className="max-h-[70%] overflow-y-auto">
              <Suspense
                fallback={
                  <div className="py-8 text-center text-xs text-muted-foreground">正在加载…</div>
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
            </Dialog.Body>
            <Dialog.Footer>
              <Button size="sm" variant="secondary" onClick={() => setSharedModalOpen(false)}>
                完成
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* On-Demand Voice Memo / Attachments Dialog */}
      {w5w6Client ? (
        <Dialog.Root
          open={mediaModalMode !== null}
          onOpenChange={(o) => {
            if (!o) setMediaModalMode(null);
          }}
        >
          <Dialog.Portal>
            <Dialog.Content
              aria-label={mediaModalMode === "voice" ? "语音备忘录入" : "空间附件预览"}
              data-space-media-dialog=""
              className="max-w-2xl"
            >
              <Dialog.Header>
                <div>
                  <Dialog.Title>
                    {mediaModalMode === "voice" ? "语音备忘" : "空间附件"}
                  </Dialog.Title>
                  <Dialog.Description>
                    {mediaModalMode === "voice"
                      ? `录制或选择音频并沉淀到「${activeSpace?.name ?? "当前空间"}」。`
                      : `查看「${activeSpace?.name ?? "当前空间"}」的本地参考附件。`}
                  </Dialog.Description>
                </div>
              </Dialog.Header>
              <Dialog.Body>
                <Suspense fallback={null}>
                  <SpaceMediaVoiceSection
                    connectionMode={connectionMode}
                    w5w6Client={w5w6Client}
                    activeSpace={activeSpace}
                    files={files}
                    mode={mediaModalMode ?? "both"}
                    onNotify={onNotify}
                  />
                </Suspense>
              </Dialog.Body>
              <Dialog.Footer>
                <Button size="sm" variant="secondary" onClick={() => setMediaModalMode(null)}>
                  关闭
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}

      {/* On-Demand Space Recipe Export / Import Dialog */}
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
  );
}
