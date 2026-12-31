/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SILAN_HOSTED?: string;
  readonly VITE_CLERK_PUBLISHABLE_KEY?: string;
  readonly VITE_CLERK_ISSUER?: string;
  readonly VITE_CLERK_JWT_TEMPLATE?: string;
  readonly VITE_SILAN_RELAY_URL?: string;
  readonly VITE_SILAN_APP_ORIGIN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
