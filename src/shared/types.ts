export type NodeKind = 'claim' | 'lead' | 'deadend';

export interface Source {
  id: string;
  url: string;
  title: string;
  protected: boolean;
  capturedAt: number;
  label: string;
}

export interface ArcNode {
  id: string;
  sourceId: string;
  kind: NodeKind;
  text: string;
  date?: string;
  at: number;
  why?: string;
  /** protected claims Strike could not clear stay on the device until the reporter clears them */
  hold?: string;
  /** last Corroborate failure, so one bad claim does not block the queue */
  checkErr?: string;
  /** set by Corroborate: what the public web says about this claim */
  check?: {
    verdict: 'supported' | 'contradicted' | 'no record';
    note: string;
    sources: { uri: string; title: string }[];
    queries: string[];
    /** Google Search suggestions, shown with the grounded result as the grounding terms require */
    entryPoint?: string;
    ms: number;
    at: number;
  };
}

export interface VaultEntry {
  real: string;
  alias: string;
  kind: 'source' | 'person' | 'contact' | 'document' | 'trait';
  /** trait only: what leaves the device in place of `real` */
  general?: string;
}

export interface Contradiction {
  a: string;
  b: string;
  why: string;
}

export interface Synthesis {
  headline: string;
  chapters: { title: string; nodeIds: string[] }[];
  contradictions: Contradiction[];
  gaps: string[];
  next: string[];
  deadEnds: string[];
  at: number;
}

export interface Arc {
  lens: 'investigation' | 'work';
  sources: Source[];
  nodes: ArcNode[];
  synthesis?: Synthesis;
}

/** What may cross the airlock: aliases and public text only. */
export interface ScrubbedArc {
  lens: Arc['lens'];
  sources: { id: string; label: string; url: string | null; protected: boolean; capturedAt: number }[];
  nodes: ArcNode[];
}

export interface Dossier extends ScrubbedArc {
  title: string;
  synthesis: Synthesis | null;
  createdAt: number;
  v: 1;
}
