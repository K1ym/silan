import { Suspense, lazy, useState } from "react";
import { Badge, Button, Dialog, Icon, Input } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import type { SilanW3bClient, W3bShredded410Handler } from "../../transport/w3b-client.ts";
import type { ConnectionMode, WorkbenchNoteItem, WorkbenchSpaceItem } from "../../workbench/types.ts";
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
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly spaces: readonly WorkbenchSpaceItem[];
  readonly notes?: Readonly<Record<string, WorkbenchNoteItem>>;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onSelectSpaceKeepTab?: (spaceId: string) => void;
  readonly onOpenRightTab?: (tabId: string) => void;
  readonly onOpenForgetSpace: (spaceId: string) => void;
  readonly onCreatePersonalSpace: (input: { name: string; description?: string }) => Promise<boolean>;
  readonly onRefreshSpaces: () => Promise<void>;
  readonly onReturnToChat: () => void;
  readonly onNotify: (message: string) => void;
}

/**
 * Tab 5 · 空间与协作者工作面:
 * - Outer directory renders synchronously, preserving `[data-space-card]` and `[data-space-forget-trigger]`
 *   for IrreversibleForgetDialog and existing Gate G2 / UI tests.
 * - Clearly separates Personal Private Spaces vs 3–5 Person Shared Spaces.
 * - Lazy-loads SharedSpacePanel for live `/api/shared-spaces*` member/invite/evict/withdraw governance.
 */
export function SpacesView({
  connectionMode,
  client,
  daemonClient,
  w3bClient,
  onShredded410,
  activeSpace,
  spaces,
  notes = {},
  onSelectSpace,
  onSelectSpaceKeepTab,
  onOpenRightTab,
  onOpenForgetSpace,
  onCreatePersonalSpace,
  onRefreshSpaces,
  onReturnToChat,
  onNotify,
}: SpacesViewProps) {
  const [createOpen, setCreateOpen] = useState(false);
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [spaceName, setSpaceName] = useState("");
  const [spaceDesc, setSpaceDesc] = useState("");
  const [creating, setCreating] = useState(false);

  const personalSpaces = spaces.filter((s) => s.kind === "personal");
  const sharedSpaces = spaces.filter((s) => s.kind === "shared");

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

  const renderSpaceCard = (space: WorkbenchSpaceItem) => (
    <article key={space.id} className="wb-section-card" data-space-card={space.id}>
      <div className="wb-ctx-grant-top">
        <div className="wb-ctx-row-left">
          <Icon name={space.kind === "shared" ? "layers" : "folder"} size="sm" />
          <span className="wb-surface-title">{space.name}</span>
          {activeSpace?.id === space.id ? (
            <Badge variant="soft" tone="accent">
              当前空间
            </Badge>
          ) : null}
          {space.archived ? <Badge variant="outline">已归档</Badge> : null}
        </div>
        <Badge variant="soft" tone="neutral">
          {space.kind === "shared" ? `共享空间 · ${space.members.length} 人` : "个人私人空间"}
        </Badge>
      </div>

      <p className="wb-note-paragraph">{space.description || "独立隔离的个人工作与生活资料空间。"}</p>
      <p className="wb-ctx-note">
        {space.kind === "shared"
          ? space.isolationBoundaryNote || SHARED_ISOLATION_DISCLOSURE
          : space.isolationBoundaryNote || "仅保存在你的本机设备，不向任何协作者共享。"}
      </p>

      <div className="wb-ctx-grant-foot">
        <div className="w3a-chip-list">
          {space.members.map((m) => (
            <span key={m.id} className="w3a-member-pill">
              <span>{m.displayName}</span>
              <span className="w3a-muted">· {m.roleLabel}</span>
            </span>
          ))}
        </div>
        <div className="wb-ctx-grant-actions">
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
              无边画布
            </Button>
          ) : null}
          <Button size="sm" variant="secondary" onClick={() => onSelectSpace(space.id)}>
            进入空间
          </Button>
          <Button
            size="sm"
            variant="danger-ghost"
            data-space-forget-trigger={space.id}
            onClick={() => onOpenForgetSpace(space.id)}
          >
            彻底遗忘…
          </Button>
        </div>
      </div>
    </article>
  );

  if (canvasOpen && (w3bClient || daemonClient)) {
    return (
      <div className="wb-page-scroll" data-secondary-view="spaces" data-spaces-canvas-mode="true">
        <div className="w3a-page-wide" style={{ height: "100%" }}>
          <Suspense
            fallback={
              <section className="wb-section-card">
                <p className="w3a-muted">正在按需加载无边画布引擎…</p>
              </section>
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
      </div>
    );
  }

  return (
    <div className="wb-page-scroll" data-secondary-view="spaces">
      <div className="w3a-page-wide">
        <div className="wb-page-head">
          <div>
            <h1 className="wb-page-title">空间与协作者</h1>
            <p className="wb-page-sub">
              个人私人空间与 3–5 人共享空间天然隔离：只共享你明确约定的交付物，个人记忆与私密信息默认留在本机。
            </p>
          </div>
          <div className="w3a-page-actions">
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
              data-create-personal-space-btn=""
              onClick={() => setCreateOpen(true)}
            >
              新建个人空间
            </Button>
            <Button size="sm" variant="secondary" onClick={onReturnToChat}>
              回到对话
            </Button>
          </div>
        </div>

        {/* 1. Personal Private Spaces */}
        <section className="w3a-stack" aria-label="个人私人空间" data-personal-spaces-section="">
          <div className="w3a-row">
            <h2 className="w3a-card-title">个人私人空间（{personalSpaces.length}）</h2>
            <span className="w3a-muted">默认仅本机可见，绝不自动跨空间外传</span>
          </div>
          {personalSpaces.length === 0 ? (
            <div className="w3a-empty-box">
              <span>当前还没有个人私人空间，点击右上角即可新建。</span>
            </div>
          ) : (
            personalSpaces.map(renderSpaceCard)
          )}
        </section>

        {/* 2. Shared Spaces Overview Cards */}
        <section className="w3a-stack" aria-label="共享空间清单" data-shared-spaces-section="">
          <div className="w3a-row">
            <h2 className="w3a-card-title">3–5 人共享空间（{sharedSpaces.length}）</h2>
            <span className="w3a-muted">仅共享约定交付物，个人记忆与私密信息默认隔离</span>
          </div>
          {sharedSpaces.length === 0 ? (
            <div className="w3a-empty-box">
              <span>还没有加入或创建共享空间，可在下方协作区随时建立。</span>
            </div>
          ) : (
            sharedSpaces.map(renderSpaceCard)
          )}
        </section>

        {/* 3. Live Shared Space Governance & Collaborations */}
        <Suspense
          fallback={
            <section className="wb-section-card">
              <p className="w3a-muted">正在加载共享空间成员与协作管理…</p>
            </section>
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
                    为一段独立的生活、学习或经营主题建立本机隔离空间，资料与记忆默认互不混杂。
                  </Dialog.Description>
                </div>
              </Dialog.Header>
              <Dialog.Body>
                <div className="w3a-stack">
                  <div className="w3a-field-col">
                    <label className="w3a-field-label" htmlFor="w3a-personal-space-name">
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
                  <div className="w3a-field-col">
                    <label className="w3a-field-label" htmlFor="w3a-personal-space-desc">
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
      </div>
    </div>
  );
}
