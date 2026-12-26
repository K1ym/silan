import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Tabs } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { createW3aClient, type SilanW3aClient } from "../../transport/w3a-client.ts";
import type {
  BestEmbeddingResolutionView,
  HybridRetrievalAvailabilityView,
} from "../../transport/w3a-types.ts";
import type { ConnectionMode, WorkbenchSpaceItem } from "../../workbench/types.ts";
import { CognitionGrowthSection } from "./CognitionGrowthSection.tsx";
import { MemoryV2Section } from "./MemoryV2Section.tsx";
import { WikiSection } from "./WikiSection.tsx";
import { formatRetrievalModeLabel } from "./wiki-memory-helpers.ts";

export interface WikiMemoryViewProps {
  connectionMode: ConnectionMode;
  daemonClient: SilanDaemonClient;
  w3aClient?: SilanW3aClient;
  activeSpace: WorkbenchSpaceItem | null;
  onNotify: (message: string) => void;
  onReturnToChat: () => void;
}

export function WikiMemoryView({
  connectionMode,
  daemonClient,
  w3aClient,
  activeSpace,
  onNotify,
  onReturnToChat,
}: WikiMemoryViewProps) {
  const isLive = connectionMode === "live";
  const w3a = useMemo(() => w3aClient ?? createW3aClient(daemonClient), [daemonClient, w3aClient]);
  const [subTab, setSubTab] = useState<"wiki" | "memory" | "growth">("wiki");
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
    <div className="wb-page-scroll" data-secondary-view="memory" data-wiki-memory-view="">
      <div className="w3a-page-wide">
        <div className="wb-page-head">
          <div>
            <h1 className="wb-page-title">文档与知识</h1>
            <p className="wb-page-sub">个人知识页双向关联、跨对话长期记忆管理与偏好成长复盘。</p>
          </div>
          <div className="w3a-page-actions">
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
        </div>

        <Tabs.Root
          variant="underline"
          value={subTab}
          onValueChange={(v) => {
            if (v === "wiki" || v === "memory" || v === "growth") setSubTab(v);
          }}
        >
          <Tabs.List aria-label="文档与知识视图切换">
            <Tabs.Tab value="wiki" data-memory-subtab="wiki">
              个人知识页与边注
            </Tabs.Tab>
            <Tabs.Tab value="memory" data-memory-subtab="memory">
              记忆 2.0 检索与管理
            </Tabs.Tab>
            <Tabs.Tab value="growth" data-memory-subtab="growth">
              偏好小样与复盘
            </Tabs.Tab>
          </Tabs.List>

          <Tabs.Content value="wiki">
            <WikiSection
              isLive={isLive}
              w3a={w3a}
              activeSpaceId={activeSpace?.id ?? null}
              onNotify={onNotify}
            />
          </Tabs.Content>

          <Tabs.Content value="memory">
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
          </Tabs.Content>

          <Tabs.Content value="growth">
            <CognitionGrowthSection
              isLive={isLive}
              w3a={w3a}
              activeSpaceId={activeSpace?.id ?? null}
              onNotify={onNotify}
            />
          </Tabs.Content>
        </Tabs.Root>
      </div>
    </div>
  );
}

export default WikiMemoryView;
