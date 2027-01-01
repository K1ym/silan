import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BotAvatar,
  SILAN_BOT_PRESETS,
  normalizeSilanBotStatus,
  resolveSilanBotPreset,
  type SilanBotShape,
} from "../src/index.ts";

afterEach(() => {
  cleanup();
  document.documentElement.style.removeProperty("--color-bot-core");
  vi.restoreAllMocks();
});

describe("@silan/ui BotAvatar (VelvetBoop)", () => {
  it("resolves deterministic presets from role, seed, shape, explicit color, and CSS Design Tokens", () => {
    const core = resolveSilanBotPreset({});
    expect(core).toEqual(SILAN_BOT_PRESETS.core);

    const a1 = resolveSilanBotPreset({ seed: "proofreader-bot" });
    const a2 = resolveSilanBotPreset({ seed: "  PROOFREADER-BOT  " });
    expect(a1).toEqual(a2);
    expect(a1.role).not.toBe("core");

    const customShape = resolveSilanBotPreset({ role: "coder", shape: "cloud" });
    expect(customShape.role).toBe("coder");
    expect(customShape.shape).toBe("cloud");
    expect(customShape.colorToken).toBe("--color-bot-coder");

    const explicitColor = resolveSilanBotPreset({ role: "core", color: "#2F6BFF" });
    expect(explicitColor.color).toBe("#2F6BFF");

    document.documentElement.style.setProperty("--color-bot-core", "#2F6BFF");
    const tokenColor = resolveSilanBotPreset({ role: "core" });
    expect(tokenColor.color).toBe("#2F6BFF");
  });

  it("produces visually distinct shapes and color tokens across 3 different seeds or labels (even when sharing a generic non-core role)", () => {
    const trioBySeed = ["bot_1", "bot_2", "bot_3"].map((seed) =>
      resolveSilanBotPreset({ seed, role: "researcher" }),
    );
    const seedSignatures = new Set(trioBySeed.map((p) => `${p.colorToken}:${p.shape}`));
    expect(seedSignatures.size).toBe(3);

    render(
      <div>
        <BotAvatar label="印务校对员" />
        <BotAvatar label="税务核对助手" />
        <BotAvatar alt="选题策划师" />
      </div>,
    );

    const avatars = [
      screen.getByRole("img", { name: "印务校对员" }),
      screen.getByRole("img", { name: "税务核对助手" }),
      screen.getByRole("img", { name: "选题策划师" }),
    ];
    const domSignatures = new Set(
      avatars.map(
        (el) => `${el.getAttribute("data-bot-color-token")}:${el.getAttribute("data-bot-shape")}`,
      ),
    );
    expect(domSignatures.size).toBe(3);
  });

  it("enforces flocked default material, permanently antenna-free custom element, and accessible semantics", () => {
    const { rerender, container } = render(
      <BotAvatar role="core" size={56} label="Silan 核心" />,
    );

    const img = screen.getByRole("img", { name: "Silan 核心" });
    expect(img.getAttribute("data-bot-role")).toBe("core");
    expect(img.getAttribute("data-bot-shape")).toBe("flower");
    expect(img.getAttribute("data-bot-material")).toBe("flocked");
    expect(img.getAttribute("data-bot-status")).toBe("idle");
    expect(img.getAttribute("data-bot-color-token")).toBe("--color-bot-core");
    expect(img.className).not.toContain("silan-bot-running");

    const boopEl = container.querySelector("boop-face");
    expect(boopEl).toBeTruthy();
    expect(boopEl?.getAttribute("antenna")).toBe("false");
    expect(boopEl?.getAttribute("skin")).toBe("velvet-flocked");
    expect(boopEl?.getAttribute("auto-sleep")).toBe("0");

    for (const shape of ["flower", "circle", "squircle", "cloud", "drop", "hexagon"] as const satisfies readonly SilanBotShape[]) {
      rerender(<BotAvatar role="researcher" shape={shape} size={24} decorative />);
      expect(container.querySelector("boop-face")?.getAttribute("antenna")).toBe("false");
    }

    const decorativeHost = container.querySelector("[data-bot-role='researcher']");
    expect(decorativeHost?.getAttribute("aria-hidden")).toBe("true");
    expect(decorativeHost?.getAttribute("role")).toBeNull();
    expect(decorativeHost?.getAttribute("aria-label")).toBeNull();
  });

  it("keeps eyes calm and steady on running/thinking/waiting (never spinning) and applies breathing only while running or thinking", () => {
    const { rerender, container } = render(
      <BotAvatar role="core" size={44} status="idle" label="Silan" />,
    );

    const host = screen.getByRole("img", { name: "Silan" });
    const boopEl = container.querySelector("boop-face") as (HTMLElement & {
      play?: (action: string) => unknown;
      startWaiting?: (opts?: unknown) => unknown;
      stopWaiting?: () => unknown;
      setIdleGaze?: (enabled: boolean) => unknown;
      reset?: () => unknown;
    }) | null;
    expect(boopEl).toBeTruthy();

    const playSpy = vi.fn();
    const startWaitingSpy = vi.fn();
    const stopWaitingSpy = vi.fn();
    const setIdleGazeSpy = vi.fn();
    const resetSpy = vi.fn();

    if (boopEl) {
      boopEl.play = playSpy;
      boopEl.startWaiting = startWaitingSpy;
      boopEl.stopWaiting = stopWaitingSpy;
      boopEl.setIdleGaze = setIdleGazeSpy;
      boopEl.reset = resetSpy;
    }

    for (const calmStatus of ["running", "thinking", "waiting"] as const) {
      rerender(<BotAvatar role="core" size={44} status={calmStatus} label="Silan" />);
      expect(host.getAttribute("data-bot-status")).toBe(calmStatus);
      expect(boopEl?.getAttribute("idle-gaze")).toBe("false");
      expect(startWaitingSpy).not.toHaveBeenCalled();
      expect(playSpy).not.toHaveBeenCalledWith("waiting");
      expect(playSpy).not.toHaveBeenCalledWith("waiting-spin");
      expect(setIdleGazeSpy).toHaveBeenCalledWith(false);
      expect(stopWaitingSpy).toHaveBeenCalled();

      if (calmStatus === "waiting") {
        expect(host.className).not.toContain("silan-bot-running");
      } else {
        expect(host.className).toContain("silan-bot-running");
      }
    }

    rerender(<BotAvatar role="core" size={44} status="done" label="Silan" />);
    expect(host.getAttribute("data-bot-status")).toBe("done");
    expect(host.className).not.toContain("silan-bot-running");
    expect(playSpy).toHaveBeenCalledWith("affirm");

    rerender(<BotAvatar role="core" size={44} status="unknown" label="Silan" />);
    expect(host.getAttribute("data-bot-status")).toBe("idle");
    expect(normalizeSilanBotStatus("unknown")).toBe("idle");
  });
});
