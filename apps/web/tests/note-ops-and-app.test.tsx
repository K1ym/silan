import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteBlock } from "@silan/contracts";
import { buildLosslessNoteEditOps, daemonBlocksToPaper } from "../src/lib/note-ops.ts";
import { App } from "../src/App.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("buildLosslessNoteEditOps", () => {
  it("preserves untouched table and surface blocks losslessly and never emits forged author fields", () => {
    const serverBlocks: NoteBlock[] = [
      {
        id: "blk_para",
        noteId: "note_1",
        sectionId: null,
        kind: "paragraph",
        headingLevel: null,
        content: "周五打样",
        contentHash: "a1b2c3d4e5f60718",
        position: 0,
        author: "user",
        attribution: { author: "user", actorId: "human", createdAtMs: 1000, updatedAtMs: 1000, revision: 1 },
      },
      {
        id: "blk_table",
        noteId: "note_1",
        sectionId: null,
        kind: "table",
        headingLevel: null,
        content: "| 项 | 费 |\n| --- | --- |\n| 封面 | 800 |",
        contentHash: "b1b2c3d4e5f60718",
        position: 1,
        author: "user",
        attribution: { author: "user", actorId: "human", createdAtMs: 1000, updatedAtMs: 1000, revision: 1 },
      },
      {
        id: "blk_surface",
        noteId: "note_1",
        sectionId: null,
        kind: "surface",
        headingLevel: null,
        content: JSON.stringify({ schemaVersion: 1, title: "报价工具" }),
        contentHash: "c1b2c3d4e5f60718",
        position: 2,
        author: "silan",
        attribution: { author: "silan", actorId: "silan", createdAtMs: 1000, updatedAtMs: 1000, revision: 1 },
      },
    ];

    const edited = daemonBlocksToPaper(serverBlocks).map((b) =>
      b.id === "blk_para" ? { ...b, content: "周一打样" } : b,
    );

    const ops = buildLosslessNoteEditOps(serverBlocks, edited);
    expect(ops).toEqual([
      {
        op: "update",
        blockId: "blk_para",
        content: "周一打样",
      },
    ]);

    const serialized = JSON.stringify(ops);
    expect(serialized).not.toContain("author");
    expect(serialized).not.toContain("actorId");
    expect(serialized).not.toContain("blk_table");
    expect(serialized).not.toContain("blk_surface");
  });
});

describe("App shell", () => {
  it("opens directly into the unified workspace without any lock or unlock gate", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ spaces: [], bots: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("创建你的第一个空间")).toBeTruthy();
    });
    const sidebar = within(screen.getByLabelText("主侧栏"));
    expect(sidebar.getByText("Silan 对话")).toBeTruthy();
    expect(sidebar.getByText("今天")).toBeTruthy();
    expect(sidebar.getByText("Bot")).toBeTruthy();
    expect(sidebar.getByText("知识库")).toBeTruthy();

    const mobileNav = within(screen.getByLabelText("移动端底部切换栏"));
    expect(mobileNav.getByRole("button", { name: "首页" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "今天" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "知识库" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "Bot" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "Silan 对话" })).toBeTruthy();
    expect(screen.queryByText("解锁工作区")).toBeNull();
  });

  it("shows honest ErrorBanner instead of fake first-space onboarding when workspace bootstrap fails with non-401 error", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/session")) {
        return new Response(JSON.stringify({ authenticated: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return new Response(JSON.stringify({ message: "守护进程暂时不可用" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("无法连接工作区")).toBeTruthy();
    });
    expect(screen.getByText("守护进程暂时不可用")).toBeTruthy();
    expect(screen.queryByText("创建你的第一个空间")).toBeNull();
  });

  it("shows editorial WelcomeView when web session is unauthenticated and enters workspace after token sign-in", async () => {
    let authed = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/auth/session") && method === "GET") {
        return new Response(JSON.stringify({ authenticated: authed }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/auth/session") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { token?: string };
        if (body.token === "valid-token") {
          authed = true;
          return new Response(JSON.stringify({ authenticated: true, principal: "owner" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ spaces: [], bots: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("去触碰你本该拥有的一切。")).toBeTruthy();
    });

    const input = screen.getByLabelText("访问令牌");
    fireEvent.change(input, { target: { value: "wrong-token" } });
    fireEvent.click(screen.getByRole("button", { name: "进入工作区" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("访问令牌未通过验证");
    });

    fireEvent.change(input, { target: { value: "valid-token" } });
    fireEvent.click(screen.getByRole("button", { name: "进入工作区" }));

    await waitFor(() => {
      expect(screen.getByText("创建你的第一个空间")).toBeTruthy();
    });
  });
});
