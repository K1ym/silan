import { deriveClerkIssuerFromPublishableKey, type HostedRuntimeConfig } from "./hosted-config.ts";

export interface HostedClerkUser {
  readonly id: string;
  readonly displayName: string;
  readonly email: string | null;
}

export type HostedClerkStatus = "loading" | "unconfigured" | "signed_out" | "signed_in" | "error";

export interface HostedClerkSnapshot {
  readonly status: HostedClerkStatus;
  readonly user: HostedClerkUser | null;
  readonly error: string | null;
}

export interface HostedClerkAdapter {
  load(): Promise<HostedClerkSnapshot>;
  getSnapshot(): HostedClerkSnapshot;
  subscribe(listener: (snapshot: HostedClerkSnapshot) => void): () => void;
  openSignIn(): Promise<void>;
  signOut(): Promise<void>;
  getRelayToken(): Promise<string | null>;
}

interface BrowserClerkInstance {
  readonly loaded?: boolean;
  readonly user?: {
    readonly id?: string;
    readonly fullName?: string | null;
    readonly firstName?: string | null;
    readonly username?: string | null;
    readonly primaryEmailAddress?: { readonly emailAddress?: string } | null;
    readonly emailAddresses?: ReadonlyArray<{ readonly emailAddress?: string }>;
  } | null;
  readonly session?: {
    readonly getToken: (opts?: { readonly template?: string }) => Promise<string | null>;
  } | null;
  load(options?: Record<string, unknown>): Promise<void>;
  addListener?(listener: () => void): (() => void) | void;
  openSignIn?(options?: Record<string, unknown>): void;
  redirectToSignIn?(options?: Record<string, unknown>): Promise<void> | void;
  signOut?(): Promise<void>;
}

declare global {
  interface Window {
    Clerk?: BrowserClerkInstance;
  }
}

export type HostedClerkAdapterFactory = (config: HostedRuntimeConfig) => HostedClerkAdapter;

let customAdapterFactory: HostedClerkAdapterFactory | null = null;

/** Test / runtime override hook for injecting a deterministic Clerk adapter. */
export function setHostedClerkAdapterFactory(factory: HostedClerkAdapterFactory | null): void {
  customAdapterFactory = factory;
}

function extractClerkUser(clerk: BrowserClerkInstance | undefined): HostedClerkUser | null {
  const user = clerk?.user;
  if (!user || typeof user.id !== "string" || !user.id) return null;
  const email =
    user.primaryEmailAddress?.emailAddress ??
    user.emailAddresses?.[0]?.emailAddress ??
    null;
  const displayName =
    user.fullName?.trim() ||
    user.firstName?.trim() ||
    user.username?.trim() ||
    email ||
    "Silan 账号";
  return { id: user.id, displayName, email };
}

function buildClerkScriptUrl(config: HostedRuntimeConfig): string {
  const issuer =
    deriveClerkIssuerFromPublishableKey(config.clerkPublishableKey) ?? config.clerkIssuer;
  const origin = new URL(issuer).origin;
  return `${origin}/npm/@clerk/clerk-js@5/dist/clerk.browser.js`;
}

function loadClerkBrowserScript(scriptUrl: string, publishableKey: string): Promise<BrowserClerkInstance> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("当前运行环境不支持浏览器账号登录"));
  }
  if (window.Clerk) {
    return Promise.resolve(window.Clerk);
  }
  const existing = document.querySelector<HTMLScriptElement>('script[data-silan-clerk-js="true"]');
  if (existing) {
    return new Promise((resolve, reject) => {
      if (window.Clerk) {
        resolve(window.Clerk);
        return;
      }
      const onLoad = () => {
        if (window.Clerk) resolve(window.Clerk);
        else reject(new Error("Clerk 登录脚本加载完成后未初始化"));
      };
      const onError = () => reject(new Error("无法加载 Clerk 账号登录服务，请检查网络或屏蔽规则"));
      existing.addEventListener("load", onLoad, { once: true });
      existing.addEventListener("error", onError, { once: true });
    });
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = scriptUrl;
    script.async = true;
    script.crossOrigin = "anonymous";
    script.dataset.clerkPublishableKey = publishableKey;
    script.dataset.silanClerkJs = "true";
    script.addEventListener(
      "load",
      () => {
        if (window.Clerk) resolve(window.Clerk);
        else reject(new Error("Clerk 登录组件未能初始化"));
      },
      { once: true },
    );
    script.addEventListener(
      "error",
      () => {
        script.remove();
        reject(new Error("无法加载 Clerk 账号登录服务，请检查网络后重试"));
      },
      { once: true },
    );
    document.head.appendChild(script);
  });
}

function createUnconfiguredAdapter(): HostedClerkAdapter {
  const snapshot: HostedClerkSnapshot = {
    status: "unconfigured",
    user: null,
    error: null,
  };
  return {
    async load() {
      return snapshot;
    },
    getSnapshot() {
      return snapshot;
    },
    subscribe() {
      return () => {};
    },
    async openSignIn() {
      // No-op when unconfigured; UI displays honest fallback state.
    },
    async signOut() {
      // No-op
    },
    async getRelayToken() {
      return null;
    },
  };
}

function createBrowserClerkAdapter(config: HostedRuntimeConfig): HostedClerkAdapter {
  const publishableKey = config.clerkPublishableKey;
  if (!publishableKey) {
    return createUnconfiguredAdapter();
  }

  let snapshot: HostedClerkSnapshot = { status: "loading", user: null, error: null };
  let clerkInstance: BrowserClerkInstance | null = null;
  let loadPromise: Promise<HostedClerkSnapshot> | null = null;
  const listeners = new Set<(next: HostedClerkSnapshot) => void>();

  const emit = (next: HostedClerkSnapshot) => {
    snapshot = next;
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // Isolate subscriber errors
      }
    }
  };

  const syncFromClerk = (clerk: BrowserClerkInstance) => {
    const user = extractClerkUser(clerk);
    emit({
      status: user ? "signed_in" : "signed_out",
      user,
      error: null,
    });
  };

  return {
    async load(): Promise<HostedClerkSnapshot> {
      if (loadPromise) return loadPromise;
      loadPromise = (async () => {
        try {
          const scriptUrl = buildClerkScriptUrl(config);
          const clerk = await loadClerkBrowserScript(scriptUrl, publishableKey);
          if (!clerk.loaded) {
            await clerk.load();
          }
          clerkInstance = clerk;
          clerk.addListener?.(() => {
            syncFromClerk(clerk);
          });
          syncFromClerk(clerk);
          return snapshot;
        } catch (err) {
          loadPromise = null;
          emit({
            status: "error",
            user: null,
            error: err instanceof Error ? err.message : "无法初始化账号登录服务",
          });
          return snapshot;
        }
      })();
      return loadPromise;
    },

    getSnapshot(): HostedClerkSnapshot {
      return snapshot;
    },

    subscribe(listener: (next: HostedClerkSnapshot) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async openSignIn(): Promise<void> {
      if (!clerkInstance) {
        const loaded = await this.load();
        if (loaded.status === "error" || !clerkInstance) return;
      }
      if (typeof clerkInstance.openSignIn === "function") {
        clerkInstance.openSignIn();
      } else if (typeof clerkInstance.redirectToSignIn === "function") {
        await clerkInstance.redirectToSignIn();
      }
    },

    async signOut(): Promise<void> {
      if (clerkInstance && typeof clerkInstance.signOut === "function") {
        await clerkInstance.signOut();
      }
      emit({ status: "signed_out", user: null, error: null });
    },

    async getRelayToken(): Promise<string | null> {
      if (!clerkInstance?.session) return null;
      try {
        const templated = await clerkInstance.session.getToken({
          template: config.clerkJwtTemplate,
        });
        if (templated && templated.trim().length > 0) return templated.trim();
      } catch {
        // Fall through to default session token if custom JWT template is absent
      }
      const fallback = await clerkInstance.session.getToken().catch(() => null);
      return fallback && fallback.trim().length > 0 ? fallback.trim() : null;
    },
  };
}

export function createHostedClerkAdapter(config: HostedRuntimeConfig): HostedClerkAdapter {
  if (customAdapterFactory) {
    return customAdapterFactory(config);
  }
  return createBrowserClerkAdapter(config);
}
