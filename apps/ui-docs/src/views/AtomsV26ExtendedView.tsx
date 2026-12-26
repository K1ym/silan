import {
  ArtifactCard,
  DiffPreview,
  ModelSelector,
  VoiceRecorderBar,
} from "@silan/ui/ai";
import {
  AttachmentGallery,
  Button,
  Checkbox,
  DocumentOutline,
  FloatingDock,
  Icon,
  PageHeader,
  TopBar,
  TreeView,
  toastManager,
  type AttachmentItem,
  type TreeNode,
} from "@silan/ui/components";
import { useState } from "react";
import { AtomicDocStage } from "../components/AtomicDocStage.tsx";
import { getAtomDoc } from "../docs/index.ts";
import { findNavItem } from "../nav-catalog.ts";

export type V26ExtendedAtomRouteId =
  | "atom-topbar"
  | "atom-document-outline"
  | "atom-floating-dock"
  | "atom-diff-preview"
  | "atom-voice-recorder"
  | "atom-artifact-card"
  | "atom-model-selector"
  | "atom-tree-view"
  | "atom-attachment-gallery";

interface Props {
  route: V26ExtendedAtomRouteId;
  theme: "light" | "dark";
}

const DEMO_TREE_NODES: readonly TreeNode[] = [
  {
    id: "space-travel",
    label: "秋季京都旅行",
    badge: "3",
    children: [
      { id: "doc-plan", label: "五日路线总览" },
      { id: "doc-cafe", label: "清晨咖啡馆清单" },
      { id: "doc-budget", label: "交通与住宿预算" },
    ],
  },
  {
    id: "space-reading",
    label: "阅读与年终复盘",
    badge: "2",
    children: [
      { id: "doc-notes", label: "建筑与城市摘录" },
      { id: "doc-review", label: "2026 年度个人复盘" },
    ],
  },
  {
    id: "space-home",
    label: "家庭事务清单",
    badge: "1",
    children: [{ id: "doc-bills", label: "月度固定账单核对" }],
  },
];

const DEMO_ATTACHMENTS: readonly AttachmentItem[] = [
  {
    id: "att-1",
    name: "京都枫叶路线图.png",
    kind: "image",
    sizeLabel: "1.8 MB",
    metaLabel: "2400 × 1600",
    tone: "warm",
    summary: "标注岚山渡月桥、南禅寺与鸭川步道的清晨步行错峰动线。",
  },
  {
    id: "att-2",
    name: "秋季出行预算表.xlsx",
    kind: "sheet",
    sizeLabel: "84 KB",
    metaLabel: "3 个工作表",
    tone: "sage",
    previewLines: ["往返机票 · 交通 · ¥3,420", "町屋住宿 · 住宿 · ¥2,680", "餐食体验 · 餐饮 · ¥1,800"],
  },
  {
    id: "att-3",
    name: "关西机场快线确认单.pdf",
    kind: "pdf",
    sizeLabel: "420 KB",
    metaLabel: "4 页 · 本地已索引",
    tone: "mist",
    previewLines: ["订单号 HARUKA-2612-0842", "出发：关西机场 T1 → 京都站"],
  },
  {
    id: "att-4",
    name: "周日晚间语音复盘.m4a",
    kind: "audio",
    sizeLabel: "3.2 MB",
    metaLabel: "04:18 · 本机已转写",
    tone: "stone",
    summary: "梳理了下周阅读安排与京都出行前需要确认的三件行李物品。",
  },
];

const DOCK_DEMO_ITEMS = [
  { id: "d1", title: "京都秋季 5 日慢逛手册", space: "旅行规划" },
  { id: "d2", title: "12 月家庭固定开支核对", space: "生活账本" },
  { id: "d3", title: "2026 年度读书笔记整理", space: "阅读摘录" },
] as const;

export function AtomsV26ExtendedView({ route, theme }: Props) {
  const meta = findNavItem(route);
  const doc = getAtomDoc(route);

  const [outlineActive, setOutlineActive] = useState("sec-2");
  const [selectedDockIds, setSelectedDockIds] = useState<string[]>(["d1", "d2"]);
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [executorId, setExecutorId] = useState("s2-local");
  const [treeSelected, setTreeSelected] = useState("doc-plan");

  if (route === "atom-topbar") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        flush
      >
        <div className="flex w-full flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xs">
          <TopBar
            breadcrumbs={[
              {
                id: "all",
                label: "全部文档",
                onClick: () => toastManager.add({ title: "返回「全部文档」", type: "info" }),
              },
              { id: "travel", label: "京都秋季旅行" },
              { id: "doc", label: "五日路线总览" },
            ]}
            onSearchClick={() => toastManager.add({ title: "唤起快速检索（⌘K）", type: "info" })}
            right={
              <Button size="sm" variant="primary" onClick={() => toastManager.add({ title: "新建空白文档", type: "success" })}>
                新建文档
              </Button>
            }
          />
          <div className="p-6">
            <PageHeader
              eyebrow="工作区 / 全部文档"
              title="个人知识与日常空间"
              description="所有笔记、结构化合集与原件附件均默认本机加密保存，随时离线检索。"
              actions={
                <Button size="sm" variant="secondary">
                  导入本地资料
                </Button>
              }
            />
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-document-outline") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="w-64 rounded-xl border border-border/80 bg-card p-3 shadow-card">
          <DocumentOutline
            activeId={outlineActive}
            onSelect={setOutlineActive}
            items={[
              { id: "sec-1", label: "京都秋季 5 日慢逛手册", level: 1 },
              { id: "sec-2", label: "出发前核对清单", level: 2 },
              { id: "sec-2-1", label: "交通卡与早班车时刻", level: 3 },
              { id: "sub-1", label: "岚山清晨步行路线", level: 2, kind: "subpage", meta: "子页" },
              { id: "sub-2", label: "5 日交通与餐宿预算", level: 2, kind: "subpage", meta: "子页" },
            ]}
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-floating-dock") {
    const toggleItem = (id: string) => {
      setSelectedDockIds((prev) =>
        prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
      );
    };

    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="flex w-full max-w-lg flex-col items-center gap-5">
          <div className="flex w-full flex-col divide-y divide-border/60 overflow-hidden rounded-[12px] border border-border/80 bg-card shadow-card">
            {DOCK_DEMO_ITEMS.map((item) => {
              const checked = selectedDockIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  onClick={() => toggleItem(item.id)}
                  className="flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-accent/45"
                >
                  <Checkbox
                    checked={checked}
                    onCheckedChange={() => toggleItem(item.id)}
                    label={item.title}
                  />
                  <span className="text-xs text-muted-foreground">{item.space}</span>
                </div>
              );
            })}
          </div>
          <FloatingDock
            count={selectedDockIds.length}
            actions={[
              {
                id: "archive",
                label: "归档",
                icon: <Icon name="folder" size="xs" />,
                onClick: () => toastManager.add({ title: `已归档 ${selectedDockIds.length} 篇文档`, type: "success" }),
              },
              {
                id: "move",
                label: "移动",
                icon: <Icon name="arrow-right" size="xs" />,
                onClick: () => toastManager.add({ title: "选择目标空间", type: "info" }),
              },
              {
                id: "delete",
                label: "删除",
                icon: <Icon name="trash-2" size="xs" />,
                variant: "destructive",
                onClick: () => setSelectedDockIds([]),
              },
            ]}
            onClear={() => setSelectedDockIds([])}
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-diff-preview") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="w-full max-w-2xl">
          <DiffPreview
            title="京都秋季行程 · 409 版本冲突三方合并"
            hunks={[
              {
                id: "h1",
                heading: "第二天上午 · 岚山步行路线",
                beforeLines: ["09:30 从四条乌丸出发，乘坐岚电前往渡月桥。"],
                afterLines: ["07:15 搭乘早班岚电避开团队客流，先逛竹林小径再于河畔早餐。"],
              },
              {
                id: "h2",
                heading: "第五天 · 返程预留时间",
                beforeLines: ["15:00 京都站集合前往机场。"],
                afterLines: ["14:20 提前搭乘 HARUKA 特快，留足退税与伴手礼采买时间。"],
              },
            ]}
            onDecision={(_, d) =>
              toastManager.add({
                title: d === "accepted" ? "已采纳修订段落" : "已保留本地原稿",
                type: "info",
              })
            }
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-voice-recorder") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="w-full max-w-xl">
          <VoiceRecorderBar
            defaultStatus="recording"
            durationSeconds={84}
            transcript="把刚才讨论的周三下午家庭采买清单和下周读书会主题拆成两条待办，顺便提醒我提前预订咖啡馆靠窗位置。"
            onFinish={() => toastManager.add({ title: "已生成结构化语音纪要", type: "success" })}
            onCancel={() => toastManager.add({ title: "已取消本次录音", type: "info" })}
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-artifact-card") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="flex w-full max-w-lg flex-col gap-3">
          <ArtifactCard
            title="京都 5 日错峰行程与预算清单"
            kind="plan"
            statusLabel="v2 草稿"
            updatedLabel="刚刚同步至本机笔记"
            excerpt="涵盖岚山清晨步行、南禅寺红叶动线与 4 晚町屋住宿费用拆解，可直接转入日程。"
            active={artifactOpen}
            onOpen={() => {
              setArtifactOpen((prev) => !prev);
              toastManager.add({ title: "已在右侧面板切换产物视图", type: "info" });
            }}
          />
          <ArtifactCard
            title="12 月家庭开支结构化核对表"
            kind="table"
            statusLabel="18 条记录"
            updatedLabel="10 分钟前更新"
            excerpt="自动汇总固定账单、日用采购与旅行预留金，支持按分类折叠核对。"
            onOpen={() => toastManager.add({ title: "打开结构化核对表", type: "info" })}
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-model-selector") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex flex-col items-center gap-4">
          <div className="flex items-center gap-2 rounded-xl border border-border/80 bg-card px-3 py-2 shadow-xs">
            <ModelSelector
              value={executorId}
              onValueChange={(next) => {
                setExecutorId(next);
                toastManager.add({ title: `已切换执行器：${next}`, type: "info" });
              }}
              side="bottom"
            />
            <span className="h-4 w-px bg-border" aria-hidden="true" />
            <span className="font-mono text-xs text-muted-foreground">当前路由：{executorId}</span>
          </div>
          <p className="m-0 text-xs text-muted-foreground">
            自然嵌入 PromptBar / Composer 左下角，覆盖本机优先与受控协作 5 类执行器。
          </p>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-tree-view") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="w-72 rounded-xl border border-border/80 bg-card p-3 shadow-card">
          <TreeView
            nodes={DEMO_TREE_NODES}
            defaultExpandedIds={["space-travel", "space-reading"]}
            selectedId={treeSelected}
            onSelect={setTreeSelected}
            onAddChild={(parentId) =>
              toastManager.add({ title: `在 ${parentId} 下新建子文档`, type: "info" })
            }
            onMoreAction={(nodeId) =>
              toastManager.add({ title: `打开 ${nodeId} 更多操作`, type: "info" })
            }
          />
        </div>
      </AtomicDocStage>
    );
  }

  return (
    <AtomicDocStage
      category={meta.groupLabel}
      title={meta.title}
      subtitle={meta.subtitle}
      summary={meta.summary}
      doc={doc}
      theme={theme}
      surface="tray"
    >
      <div className="w-full max-w-3xl">
        <AttachmentGallery items={DEMO_ATTACHMENTS} />
      </div>
    </AtomicDocStage>
  );
}
