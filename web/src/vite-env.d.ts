/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** Kun dev: «1» aktiverer mock-data. Ignoreres i produksjonsbygg. */
  readonly VITE_MOCK?: string;
  readonly VITE_MOCK_SCENARIO?: string;
}

declare const __APP_VERSION__: string;
declare const __BUILD_DATE__: string;
