/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_DEFAULT_SPOT_CHECKS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
