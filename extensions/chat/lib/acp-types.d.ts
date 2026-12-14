export interface AcpCatalogPreset {
  id: string;
  label: string;
  vendor: string;
  command: string;
  args: ReadonlyArray<string>;
  defaultModel?: string;
  defaultMode?: string;
  color: string;
  description: string;
  docsUrl: string;
  installHint: string;
  featured: boolean;
  icon: string;
}

export interface AcpStarterPreset {
  id: string;
  label: string;
  vendor?: string;
  command: string;
  args: readonly string[];
  defaultModel?: string;
  defaultMode?: string;
  model?: string;
  mode?: string;
  color?: string;
  description: string;
  docsUrl?: string;
  installHint?: string;
  featured?: boolean;
  icon?: string;
}

export interface AcpAgentSpec {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  model?: string;
  mode?: string;
  label?: string;
  color?: string;
}
