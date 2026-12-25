import { useState } from "react";
import { Badge, Button, Icon, IconButton, Menu } from "../../components/index.ts";
import {
  NoteCoAuthorHeader,
  type NoteCoAuthorSyncState,
  type NoteCoAuthorTab,
} from "./NoteCoAuthorHeader.tsx";

export function ColdPaperCoAuthorHeader() {
  const [tab, setTab] = useState<NoteCoAuthorTab>("body");
  const [syncState, setSyncState] = useState<NoteCoAuthorSyncState>({
    kind: "manual_edit_unread",
    savedRevision: 5,
    savedAtLabel: "14:21 ",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button
          size="sm"
          variant={syncState.kind === "synced" ? "primary" : "secondary"}
          onClick={() => setSyncState({ kind: "synced", updatedLabel: "刚刚同步" })}
        >
          已同步（纯净无条）
        </Button>
        <Button
          size="sm"
          variant={syncState.kind === "manual_edit_unread" ? "primary" : "secondary"}
          onClick={() =>
            setSyncState({ kind: "manual_edit_unread", savedRevision: 5, savedAtLabel: "14:21 " })
          }
        >
          手改未重读
        </Button>
        <Button
          size="sm"
          variant={syncState.kind === "conflict_pending" ? "primary" : "secondary"}
          onClick={() => setSyncState({ kind: "conflict_pending", conflictCount: 1 })}
        >
          待对照冲突
        </Button>
      </div>

      <NoteCoAuthorHeader
        title="花材进货核价单"
        revision={5}
        sourceIcon={{ kind: "file_type", label: "动态笔记", iconNode: <Icon name="file-text" size="xs" /> }}
        activeTab={tab}
        onTabChange={setTab}
        syncState={syncState}
        onKeepWritingAlone={() => setSyncState({ kind: "synced", updatedLabel: "自行编辑中" })}
        onContinueWithLatest={() => setSyncState({ kind: "synced", updatedLabel: "已真实读回第 5 版" })}
        onJumpToConflict={() => setTab("body")}
        overflowMenuSlot={
          <Menu.Root>
            <Menu.Trigger
              render={
                <IconButton size="sm" aria-label="更多笔记操作">
                  <Icon name="more-horizontal" size="xs" />
                </IconButton>
              }
            />
            <Menu.Portal>
              <Menu.Content align="end">
                <Menu.Item onSelect={() => setTab("history")}>查看修订历史</Menu.Item>
                <Menu.Item onSelect={() => setTab("info")}>查看原件信息</Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        }
      >
        {tab === "body" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <p style={{ margin: 0, fontSize: 15, lineHeight: "24px", color: "var(--color-text-primary)" }}>
              本周玫瑰与洋桔梗改为周一早间送达，到货后先按实际枝数复核损耗再结算；其余花材继续按周三常规排期备货。
            </p>
            <section
              aria-label="内嵌核价模块"
              style={{
                padding: "12px 14px",
                borderRadius: "var(--radius-lg)",
                backgroundColor: "var(--color-bg-elevated)",
                boxShadow: "var(--shadow-sm)",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13, fontWeight: 600 }}>
                <Icon name="table-2" size="xs" />
                <span>核价计算器</span>
                <Badge variant="outline">离线可用</Badge>
              </span>
              <Badge variant="plain" tone="success" leading={<Icon name="shield-check" size="xs" />}>
                相邻模块完整保留
              </Badge>
            </section>
          </div>
        ) : tab === "history" ? (
          <p style={{ margin: 0, fontSize: 13, color: "var(--color-text-secondary)" }}>
            第 5 版（14:21 由你手动保存）· 第 4 版（14:06 由 Silan 核对更新）
          </p>
        ) : (
          <p style={{ margin: 0, fontSize: 13, color: "var(--color-text-secondary)" }}>
            所属空间：花店进货单 · 内嵌核价模块离线可用，保存正文时 100% 零降级。
          </p>
        )}
      </NoteCoAuthorHeader>
    </div>
  );
}
