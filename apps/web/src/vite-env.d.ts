/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string;
  /** Root package.json version, set in vite.config.ts. */
  readonly VITE_APP_VERSION: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** From CHANGELOG.md, set in whatsNew.ts. */
declare const __RELEASES__: import("./changelog").Release[];
