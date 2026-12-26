import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, SegmentedControl } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { NoteEditOperationInput } from "../../transport/types.ts";
import { createW3aClient, type SilanW3aClient } from "../../transport/w3a-client.ts";
import { createW5W6Client, type SilanW5W6Client } from "../../transport/w5w6-client.ts";
import type {
  BestEmbeddingResolutionView,
  HybridRetrievalAvailabilityView,
} from "../../transport/w3a-types.ts";
import type {
  ConnectionMode,
  MemoryInsightItem,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
} from "../../workbench/types.ts";
import { AllDocsGallerySection } from "./AllDocsGallerySection.tsx";
import { CognitionGrowthSection } from "./CognitionGrowthSection.tsx";
import { MemoryV2Section } from "./MemoryV2Section.tsx";
import { WikiSection } from "./WikiSection.tsx";
import { formatRetrievalModeLabel } from "./wiki-memory-helpers.ts";

export interface WikiMemoryViewProps {
  connectionMode: ConnectionMode;
  daemonClient: SilanDaemonClient;
  w3aClient?: SilanW3aClient;
  w5w6Client?: SilanW5W6Client;
  activeSpace: WorkbenchSpaceItem | null;
  spaces?: readonly WorkbenchSpaceItem[];
  notes?: Readonly<Record<string, WorkbenchNoteItem>>;
  memories?: readonly MemoryInsightItem[];
  onOpenNoteById?: (noteId: string) => void;
  onSaveNoteOperations?: (
    noteId: string,
    operations: readonly NoteEditOperationInput[],
    baseRevision?: number,
  ) => void;
  onCreateQuickNote?: (title: string, spaceId?: string) => Promise<string | null>;
  onNotify: (message: string) => void;
  onReturnToChat: () => void;
}

type DocsKnowledgeTab = "docs" | "wiki" | "memory";

export function WikiMemoryView({
  connectionMode,
  daemonClient,
  w3aClient,
  w5w6Client,
  activeSpace,
  spaces = [],
  notes = {},
  onOpenNoteById,
  onSaveNoteOperations,
  onCreateQuickNote,
  onNotify,
  onReturnToChat,
}: WikiMemoryViewProps) {
  const isLive = connectionMode === "live";
  const w3a = useMemo(() => w3aClient ?? createW3aClient(daemonClient), [daemonClient, w3aClient]);
  const w5w6 = useMemo(
    () => w5w6Client ?? createW5W6Client(daemonClient),
    [daemonClient, w5w6Client],
  );
  const [subTab, setSubTab] = useState<DocsKnowledgeTab>("docs");
  const [availability, setAvailability] = useState<HybridRetrievalAvailabilityView | null>(() =>
    isLive
      ? null
      : {
          retrievalMode: "lexical_only",
          modelId: null,
          availableModelIds: [],
          vectorCount: 0,
          reason: "离线预览模式：使用本机关键词检索",
        },
  );
  const [bestEmbedding, setBestEmbedding] = useState<BestEmbeddingResolutionView | null>(null);
  const [availabilityLoading, setAvailabilityLoading] = useState(isLive);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);

  const loadRetrievalStatus = useCallback(async () => {
    if (!isLive) {
      setAvailability({
        retrievalMode: "lexical_only",
        modelId: null,
        availableModelIds: [],
        vectorCount: 0,
        reason: "离线预览模式：使用本机关键词检索",
      });
      setBestEmbedding(null);
      setAvailabilityError(null);
      setAvailabilityLoading(false);
      return;
    }
    setAvailabilityLoading(true);
    setAvailabilityError(null);
    const [availRes, bestRes] = await Promise.allSettled([
      w3a.getRetrievalAvailability({ spaceId: activeSpace?.id }),
      w3a.getBestEmbedding(),
    ]);
    if (availRes.status === "fulfilled") {
      setAvailability(availRes.value);
    } else {
      setAvailability(null);
      setAvailabilityError(describeDaemonError(availRes.reason, "检测检索能力状态失败"));
    }
    if (bestRes.status === "fulfilled") {
      setBestEmbedding(bestRes.value);
    } else {
      setBestEmbedding(null);
      if (availRes.status === "fulfilled") {
        setAvailabilityError(describeDaemonError(bestRes.reason, "检测语义索引模型配置失败"));
      }
    }
    setAvailabilityLoading(false);
  }, [activeSpace?.id, isLive, w3a]);

  useEffect(() => {
    void loadRetrievalStatus();
  }, [loadRetrievalStatus]);

  return (
    <div
      data-secondary-view="memory"
      data-wiki-memory-view=""
      className="flex flex-1 min-h-0 flex-col overflow-y-auto bg-card-tray px-4 py-6 sm:px-6"
    >
      <div className="mx-auto flex w-full max-w-[1080px] flex-col gap-5">
        {/* Minimal Craft All Docs Header + 3-Tab Segmented Switch */}
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h1 className="wb-page-title">文档与知识</h1>
            <p className="text-xs text-muted-foreground">
              全部文档纸页画廊、个人 Wiki 双向关联、长期记忆与偏好校准。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {availability ? (
              <Badge
                variant="soft"
                tone={availability.retrievalMode === "hybrid" ? "success" : "neutral"}
                data-header-retrieval-badge=""
              >
                {formatRetrievalModeLabel(availability.retrievalMode)}
              </Badge>
            ) : availabilityError ? (
              <Badge variant="soft" tone="warning" data-header-retrieval-error="">
                检索检测失败
              </Badge>
            ) : null}
            <Button size="sm" variant="secondary" onClick={onReturnToChat}>
              回到对话
            </Button>
          </div>
        </header>

        <div className="flex items-center justify-between gap-3 overflow-x-auto">
          <SegmentedControl
            size="md"
            value={subTab}
            onValueChange={(v) => {
              if (v === "docs" || v === "wiki" || v === "memory") setSubTab(v);
            }}
            aria-label="文档与知识视图切换"
          >
            <SegmentedControl.Item value="docs" data-memory-subtab="docs">
              全部文档与合集
            </SegmentedControl.Item>
            <SegmentedControl.Item value="wiki" data-memory-subtab="wiki">
              个人 Wiki 与结构联想
            </SegmentedControl.Item>
            <SegmentedControl.Item value="memory" data-memory-subtab="memory">
              长期记忆与偏好校准
            </SegmentedControl.Item>
          </SegmentedControl>
        </div>

        {subTab === "docs" ? (
          <AllDocsGallerySection
            notes={notes}
            spaces={spaces}
            activeSpace={activeSpace}
            onOpenNoteInSidepane={onOpenNoteById}
            onSaveNoteOperations={onSaveNoteOperations}
            onCreateQuickNote={onCreateQuickNote}
            onNotify={onNotify}
          />
        ) : subTab === "wiki" ? (
          <WikiSection
            isLive={isLive}
            w3a={w3a}
            w5w6={w5w6}
            activeSpaceId={activeSpace?.id ?? null}
            onNotify={onNotify}
          />
        ) : (
          <div className="flex flex-col gap-6">
            <MemoryV2Section
              isLive={isLive}
              w3a={w3a}
              activeSpaceId={activeSpace?.id ?? null}
              availability={availability}
              bestEmbedding={bestEmbedding}
              availabilityLoading={availabilityLoading}
              availabilityError={availabilityError}
              onRetryAvailability={() => void loadRetrievalStatus()}
              onNotify={onNotify}
            />
            <CognitionGrowthSection
              isLive={isLive}
              w3a={w3a}
              w5w6={w5w6}
              activeSpaceId={activeSpace?.id ?? null}
              onNotify={onNotify}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export default WikiMemoryView;
