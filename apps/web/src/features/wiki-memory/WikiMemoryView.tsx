import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Tabs } from "@silan/ui";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { createW3aClient } from "../../transport/w3a-client.ts";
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
  activeSpace: WorkbenchSpaceItem | null;
  onNotify: (message: string) => void;
  onReturnToChat: () => void;
}

export function WikiMemoryView({
  connectionMode,
  daemonClient,
  activeSpace,
  onNotify,
  onReturnToChat,
}: WikiMemoryViewProps) {
  const isLive = connectionMode === "live";
  const w3a = useMemo(() => createW3aClient(daemonClient), [daemonClient]);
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

  useEffect(() => {
    if (!isLive) return;
    let cancelled = false;
    void (async () => {
      const [avail, best] = await Promise.all([
        w3a.getRetrievalAvailability({ spaceId: activeSpace?.id }).catch(() => null),
        w3a.getBestEmbedding().catch(() => null),
      ]);
      if (cancelled) return;
      if (avail) setAvailability(avail);
      if (best) setBestEmbedding(best);
    })();
    return () => {
      cancelled = true;
    };
  }, [activeSpace?.id, isLive, w3a]);

  return (
    <div className="wb-page-scroll" data-secondary-view="memory" data-wiki-memory-view="">
      <div className="w3a-page-wide">
        <div className="wb-page-head">
          <div>
            <h1 className="wb-page-title">灵感与记忆</h1>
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
          <Tabs.List aria-label="灵感与记忆视图切换">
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
