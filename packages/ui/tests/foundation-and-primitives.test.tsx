import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SilanLogo } from "../src/brand/index.ts";
import { Icon, Kbd, SplitPane, computeSplitPaneLayout } from "../src/components/index.ts";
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
  it("renders cobalt, quarter-glass, and mono variants, enforces minimum 20px size, and forwards ref/rest", () => {
    const logoRef = createRef<HTMLSpanElement>();
    const { rerender } = render(
      <SilanLogo ref={logoRef} variant="cobalt" size={12} label="Silan 徽标" data-testid="logo-box" />,
    );
    const img = screen.getByRole("img", { name: "Silan 徽标" });
    expect(img.getAttribute("width")).toBe("20");
    expect(img.getAttribute("height")).toBe("20");
    expect(logoRef.current).toBe(screen.getByTestId("logo-box"));

    rerender(<SilanLogo variant="quarter-glass" size={32} decorative />);
    expect(screen.queryByRole("img")).toBeNull();

    rerender(<SilanLogo variant="mono" size={28} label="Silan 单色" />);
    const mono = screen.getByRole("img", { name: "Silan 单色" });
    expect(mono.getAttribute("data-logo-variant")).toBe("mono");
  });
});

describe("Icon optical wrapper & Kbd", () => {
  it("applies locked optical stroke width, expanded solid icon set, aria-hidden defaults, and ref/rest", () => {
    const iconRef = createRef<SVGSVGElement>();
    const kbdRef = createRef<HTMLElement>();
    const { container, rerender } = render(
      <>
        <Icon ref={iconRef} name="folder" size="sm" data-testid="ic" />
        <Kbd ref={kbdRef} data-testid="kbd-chip">
          ⌘K
        </Kbd>
      </>,
    );
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.getAttribute("stroke-width")).toBe("2.25");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(iconRef.current).toBe(svg);
    expect(kbdRef.current).toBe(screen.getByTestId("kbd-chip"));

    rerender(<Icon name="bell" size="xs" weight="solid" label="已开启提醒" />);
    const labeled = screen.getByRole("img", { name: "已开启提醒" });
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

  it("supports WAI-ARIA role=separator keyboard resizing, ref/rest, and rAF drag flush/cleanup", () => {
    const onResize = vi.fn();
    const sepRef = createRef<HTMLDivElement>();
    const caf = vi.spyOn(window, "cancelAnimationFrame");
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 42);

    const { unmount } = render(
      <SplitPane
        ref={sepRef}
        label="调整侧栏"
        value={240}
        min={200}
        max={280}
        direction="start"
        data-testid="split-sep"
        onResize={onResize}
      />,
    );
    const sep = screen.getByRole("separator", { name: "调整侧栏" });
    expect(sepRef.current).toBe(sep);
    expect(sep.getAttribute("data-testid")).toBe("split-sep");
    expect(sep.getAttribute("aria-valuenow")).toBe("240");

    fireEvent.keyDown(sep, { key: "ArrowRight" });
    expect(onResize).toHaveBeenLastCalledWith(252);
    fireEvent.keyDown(sep, { key: "ArrowLeft", shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(200);
    fireEvent.keyDown(sep, { key: "End" });
    expect(onResize).toHaveBeenLastCalledWith(280);
    fireEvent.keyDown(sep, { key: "Home" });
    expect(onResize).toHaveBeenLastCalledWith(200);

    // Pointer drag flush on pointerUp
    let captured = false;
    sep.setPointerCapture = () => { captured = true; };
    sep.hasPointerCapture = () => captured;
    sep.releasePointerCapture = () => { captured = false; };
    fireEvent.pointerDown(sep, { pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(sep, { pointerId: 1, clientX: 125 });
    fireEvent.pointerUp(sep, { pointerId: 1, clientX: 125 });
    expect(onResize).toHaveBeenLastCalledWith(265);
    expect(caf).toHaveBeenCalledWith(42);

    // Pending drag canceled cleanly on unmount
    fireEvent.pointerDown(sep, { pointerId: 2, clientX: 100 });
    fireEvent.pointerMove(sep, { pointerId: 2, clientX: 110 });
    unmount();
    expect(caf).toHaveBeenCalledWith(42);

    raf.mockRestore();
    caf.mockRestore();
  });
});
