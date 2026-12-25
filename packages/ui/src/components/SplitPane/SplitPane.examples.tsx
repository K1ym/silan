import { useState } from "react";
import { SplitPane, computeSplitPaneLayout } from "./SplitPane.tsx";

export function ThreePaneConservation() {
  const [sidebarWidth, setSidebarWidth] = useState(240);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [artifactWidth, setArtifactWidth] = useState(400);
  const containerWidth = 1280;

  const streamWidth =
    containerWidth - (sidebarCollapsed ? 0 : sidebarWidth) - artifactWidth;

  const resizeSidebar = (next: number) => {
    const res = computeSplitPaneLayout(
      { containerWidth, sidebarWidth, sidebarCollapsed, artifactWidth, artifactOpen: true },
      "sidebar",
      next,
    );
    setSidebarWidth(res.sidebarWidth);
    setSidebarCollapsed(res.sidebarCollapsed);
    setArtifactWidth(res.artifactWidth);
  };

  const resizeArtifact = (next: number) => {
    const res = computeSplitPaneLayout(
      { containerWidth, sidebarWidth, sidebarCollapsed, artifactWidth, artifactOpen: true },
      "artifact",
      next,
    );
    setSidebarWidth(res.sidebarWidth);
    setSidebarCollapsed(res.sidebarCollapsed);
    setArtifactWidth(res.artifactWidth);
  };

  return (
    <div
      style={{
        display: "flex",
        height: 160,
        borderRadius: "var(--radius-lg)",
        overflow: "hidden",
        boxShadow: "var(--shadow-sm)",
      }}
    >
      {!sidebarCollapsed ? (
        <div
          style={{
            width: `${(sidebarWidth / containerWidth) * 100}%`,
            backgroundColor: "var(--color-bg-app)",
            padding: 12,
            fontSize: 12,
          }}
        >
          左栏 {sidebarWidth}px
        </div>
      ) : null}
      <SplitPane
        label="调整左侧边栏宽度"
        value={sidebarCollapsed ? 0 : sidebarWidth}
        min={200}
        max={280}
        direction="start"
        onResize={resizeSidebar}
      />
      <div
        style={{
          flex: 1,
          minWidth: 0,
          backgroundColor: "var(--color-bg-canvas)",
          padding: 12,
          fontSize: 12,
        }}
      >
        中栏守恒 {streamWidth}px（硬底线 ≥ 520px）
      </div>
      <SplitPane
        label="调整右侧成果区宽度"
        value={artifactWidth}
        min={320}
        max={560}
        direction="end"
        onResize={resizeArtifact}
      />
      <div
        style={{
          width: `${(artifactWidth / containerWidth) * 100}%`,
          backgroundColor: "var(--color-bg-subtle)",
          padding: 12,
          fontSize: 12,
        }}
      >
        右栏 {artifactWidth}px
      </div>
    </div>
  );
}
