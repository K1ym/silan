import { useState } from "react";
import { Button, Icon } from "../../components/index.ts";
import { AiSourceIcon, type AiSourceIconSpec } from "./AiSourceIcon.tsx";

const DEMO_DATA_URL_ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Crect x='2' y='2' width='12' height='12' rx='3' fill='%231D689E' fill-opacity='0.14' stroke='%231D689E' stroke-width='1.4'/%3E%3Cpath d='M5 6h6M5 8.5h6M5 11h4' stroke='%231D689E' stroke-width='1.3' stroke-linecap='round'/%3E%3C/svg%3E";

const DEMO_SPEC_NODE: AiSourceIconSpec = {
  kind: "file_type",
  label: "动态笔记",
  iconNode: <Icon name="file-text" size="xs" />,
};

const DEMO_SPEC_CACHED: AiSourceIconSpec = {
  kind: "provider",
  label: "外部文档连接器",
  cachedAssetUrl: DEMO_DATA_URL_ICON,
};

export function DataDrivenAndSilentHide() {
  const [hasSource, setHasSource] = useState(true);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <Button size="sm" variant={hasSource ? "primary" : "secondary"} onClick={() => setHasSource(true)}>
          有数据驱动源图标
        </Button>
        <Button size="sm" variant={!hasSource ? "primary" : "secondary"} onClick={() => setHasSource(false)}>
          无源图标（静默隐去）
        </Button>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <AiSourceIcon spec={hasSource ? DEMO_SPEC_CACHED : null} size={16} />
          <span>已缓存连接器资产</span>
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <AiSourceIcon spec={hasSource ? DEMO_SPEC_NODE : null} size={16} />
          <span>轻量图形节点</span>
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <AiSourceIcon spec={undefined} size={14} />
          <span>缺失源自动顺齐零占位</span>
        </span>
      </div>
    </div>
  );
}
