import type { PrimaryDestination } from "../views/AppSidebar.tsx";

export interface PersistedWorkspaceRoute {
  readonly destination?: PrimaryDestination;
  readonly spaceId?: string | null;
  readonly noteId?: string | null;
  readonly canvasId?: string | null;
}

interface StoredSessionRoute extends PersistedWorkspaceRoute {
  readonly search?: string;
}

const ROUTE_STORAGE_KEY = "silan.active_route.v1";

const VALID_DESTINATIONS = new Set<PrimaryDestination>([
  "chat",
  "bots",
  "today",
  "space",
  "artifacts",
  "knowledge",
  "shared-spaces",
]);

function parseDestination(raw: string | null | undefined): PrimaryDestination | undefined {
  if (!raw) return undefined;
  return VALID_DESTINATIONS.has(raw as PrimaryDestination)
    ? (raw as PrimaryDestination)
    : undefined;
}

export function readPersistedWorkspaceRoute(): PersistedWorkspaceRoute | null {
  if (typeof window === "undefined") return null;

  const currentSearch = window.location.search ?? "";
  if (currentSearch.length > 1) {
    const params = new URLSearchParams(currentSearch);
    const destination = parseDestination(params.get("view"));
    const spaceId = params.get("space")?.trim() || null;
    const noteId = params.get("note")?.trim() || null;
    const canvasId = params.get("canvas")?.trim() || null;
    if (destination || spaceId || noteId || canvasId) {
      return { destination, spaceId, noteId, canvasId };
    }
  }

  try {
    const raw = sessionStorage.getItem(ROUTE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSessionRoute;
    if (typeof parsed.search === "string" && parsed.search !== currentSearch) {
      sessionStorage.removeItem(ROUTE_STORAGE_KEY);
      return null;
    }
    const destination = parseDestination(parsed.destination);
    const spaceId = typeof parsed.spaceId === "string" && parsed.spaceId.trim() ? parsed.spaceId.trim() : null;
    const noteId = typeof parsed.noteId === "string" && parsed.noteId.trim() ? parsed.noteId.trim() : null;
    const canvasId = typeof parsed.canvasId === "string" && parsed.canvasId.trim() ? parsed.canvasId.trim() : null;
    if (!destination && !spaceId && !noteId && !canvasId) return null;
    return { destination, spaceId, noteId, canvasId };
  } catch {
    return null;
  }
}

export function persistWorkspaceRoute(route: PersistedWorkspaceRoute): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  params.delete("view");
  params.delete("space");
  params.delete("note");
  params.delete("canvas");

  if (route.destination && route.destination !== "space") {
    params.set("view", route.destination);
  }
  if (route.spaceId) {
    params.set("space", route.spaceId);
  }
  if (route.noteId) {
    params.set("note", route.noteId);
  } else if (route.canvasId) {
    params.set("canvas", route.canvasId);
  }

  const queryStr = params.toString();
  const nextSearch = queryStr ? `?${queryStr}` : "";
  const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextUrl !== currentUrl) {
    window.history.replaceState(null, "", nextUrl);
  }

  try {
    const payload: StoredSessionRoute = {
      ...route,
      search: nextSearch,
    };
    sessionStorage.setItem(ROUTE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or sandbox errors
  }
}

export function resolveRouteLabel(input: {
  readonly settingsOpen: boolean;
  readonly hasNote: boolean;
  readonly hasCanvas: boolean;
  readonly hasFile: boolean;
  readonly destination: PrimaryDestination;
}): string {
  if (input.settingsOpen) return "设置";
  if (input.hasNote) return "笔记";
  if (input.hasCanvas) return "画布";
  if (input.hasFile) return "原件预览";
  if (input.destination === "chat") return "思岚对话";
  if (input.destination === "bots") return "协作";
  if (input.destination === "today") return "今天";
  if (input.destination === "artifacts") return "成果";
  if (input.destination === "knowledge") return "知识库";
  if (input.destination === "shared-spaces") return "共享空间";
  return "空间文件夹";
}
