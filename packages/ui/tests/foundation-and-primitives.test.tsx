import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SilanLogo } from "../src/brand/index.ts";
import { Icon, SplitPane, computeSplitPaneLayout } from "../src/components/index.ts";
import {
  ICON_OPTICAL_SPEC,
  clampDeltaSeconds,
  computeOpticalStrokeWidth,
  dampAlpha,
} from "../src/foundation/index.ts";

afterEach(cleanup);

describe("Foundation math & invariants", () => {
  it("matches locked 5-tier optical stroke compensation ladder", () => {
    expect(ICON_OPTICAL_SPEC.xs).toEqual({ px: 14, targetStrokePx: 1.35, viewBoxStrokeWidth: 2.31 });
    expect(ICON_OPTICAL_SPEC.sm).toEqual({ px: 16, targetStrokePx: 1.5, viewBoxStrokeWidth: 2.25 });
    expect(ICON_OPTICAL_SPEC.md).toEqual({ px: 18, targetStrokePx: 1.55, viewBoxStrokeWidth: 2.07 });
    expect(ICON_OPTICAL_SPEC.lg).toEqual({ px: 20, targetStrokePx: 1.65, viewBoxStrokeWidth: 1.98 });
    expect(ICON_OPTICAL_SPEC.xl).toEqual({ px: 24, targetStrokePx: 1.75, viewBoxStrokeWidth: 1.75 });
    expect(computeOpticalStrokeWidth(16, 1.5)).toBe(2.25);
    expect(computeOpticalStrokeWidth(14, 1.35)).toBe(2.31);
  });

  it("keeps rAF real-time damping consistent across 60 Hz and 240 Hz", () => {
    expect(clampDeltaSeconds(1200, 1000)).toBe(0.05);
    expect(clampDeltaSeconds(1000, 1010)).toBe(0);

    // 1 step at 60 Hz must match 4 sub-steps at 240 Hz mathematically
    const lambda = 14;
    const single60 = 1 - dampAlpha(lambda, 1 / 60);
    let four240 = 1;
    for (let i = 0; i < 4; i++) {
      four240 *= 1 - dampAlpha(lambda, 1 / 240);
    }
    expect(Math.abs(single60 - four240)).toBeLessThan(1e-10);
  });
});

describe("SilanLogo (Ring-0 Canon C-B invariants)", () => {
  it("renders cobalt, quarter-glass, and mono variants and enforces minimum 20px size", () => {
    const { rerender } = render(<SilanLogo variant="cobalt" size={12} label="Silan 徽标" />);
    const img = screen.getByRole("img", { name: "Silan 徽标" });
    expect(img.getAttribute("width")).toBe("20");
    expect(img.getAttribute("height")).toBe("20");

    rerender(<SilanLogo variant="quarter-glass" size={32} decorative />);
    expect(screen.queryByRole("img")).toBeNull();

    rerender(<SilanLogo variant="mono" size={28} label="Silan 单色" />);
    const mono = screen.getByRole("img", { name: "Silan 单色" });
    expect(mono.getAttribute("data-logo-variant")).toBe("mono");
  });
});

describe("Icon optical wrapper", () => {
  it("applies locked optical stroke width and aria-hidden defaults", () => {
    const { container, rerender } = render(<Icon name="folder" size="sm" />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.getAttribute("stroke-width")).toBe("2.25");
    expect(svg.getAttribute("aria-hidden")).toBe("true");

    rerender(<Icon name="star" size="xs" weight="solid" label="已收藏" />);
    const labeled = screen.getByRole("img", { name: "已收藏" });
    expect(labeled.getAttribute("width")).toBe("14");
    expect(labeled.getAttribute("stroke-width")).toBe("2.31");
    expect(labeled.getAttribute("fill")).toBe("currentColor");
  });
});

describe("SplitPane 3-pane conservation (240 / min 520 / 400px)", () => {
  it("auto-collapses sidebar when widening artifact pane would push stream below 520px", () => {
    const res = computeSplitPaneLayout(
      { containerWidth: 1120, sidebarWidth: 240, sidebarCollapsed: false, artifactWidth: 400, artifactOpen: true },
      "artifact",
      460,
    );
    expect(res.sidebarCollapsed).toBe(true);
    expect(res.artifactWidth).toBe(460);
    expect(res.streamWidth).toBe(660);
    expect(res.streamWidth).toBeGreaterThanOrEqual(520);
  });

  it("clamps artifact width so stream never drops below 520px even with sidebar collapsed", () => {
    const res = computeSplitPaneLayout(
      { containerWidth: 900, sidebarWidth: 240, sidebarCollapsed: true, artifactWidth: 360, artifactOpen: true },
      "artifact",
      560,
    );
    expect(res.artifactWidth).toBe(380);
    expect(res.streamWidth).toBe(520);
  });

  it("supports WAI-ARIA role=separator keyboard resizing", () => {
    const onResize = vi.fn();
    render(
      <SplitPane label="调整侧栏" value={240} min={200} max={280} direction="start" onResize={onResize} />,
    );
    const sep = screen.getByRole("separator", { name: "调整侧栏" });
    expect(sep.getAttribute("aria-valuenow")).toBe("240");

    fireEvent.keyDown(sep, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(252);

    fireEvent.keyDown(sep, { key: "ArrowLeft", shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(200);

    fireEvent.keyDown(sep, { key: "End" });
    expect(onResize).toHaveBeenLastCalledWith(280);

    fireEvent.keyDown(sep, { key: "Home" });
    expect(onResize).toHaveBeenLastCalledWith(200);
  });
});
