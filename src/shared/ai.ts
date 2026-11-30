import { initializeApp } from 'firebase/app';
import {
  getAI,
  getGenerativeModel,
  InferenceMode,
  AgentPlatformBackend,
  Schema,
  ThinkingLevel,
  type GenerativeModel,
  type ObjectSchema,
} from 'firebase/ai';
import { firebaseConfig, CLOUD_MODEL } from './config';

// Chrome can stall availability() while it sets up the on-device model. Never let that block the UI or the
// hybrid router: after 3 s, report "unavailable" for this call and let the mode decide what happens.
{
  const LM = (globalThis as any).LanguageModel;
  if (LM?.availability && !LM.__webbPatched) {
    const orig = LM.availability.bind(LM);
    LM.availability = (o?: unknown) =>
      Promise.race([orig(o), new Promise(r => setTimeout(() => r('unavailable'), 3000))]);
    LM.__webbPatched = true;
  }
}

export const app = initializeApp(firebaseConfig);
const ai = getAI(app, { backend: new AgentPlatformBackend('global') });

const LM_OPTS = {
  expectedInputs: [{ type: 'text' as const, languages: ['en'] }],
  expectedOutputs: [{ type: 'text' as const, languages: ['en'] }],
};

export type Where = 'on_device' | 'in_cloud';
export interface Call<T> {
  value: T;
  where: Where;
  ms: number;
  prompt: string;
}

export type NanoState = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'missing';

export async function nanoStatus(): Promise<NanoState> {
  const LM = (globalThis as any).LanguageModel;
  if (!LM) return 'missing';
  try {
    return (await LM.availability(LM_OPTS)) as NanoState;
  } catch {
    return 'unavailable';
  }
}

/** Ask Chrome to fetch Gemini Nano. Needs a user gesture the first time. */
export async function warmNano(onProgress?: (p: number) => void) {
  const LM = (globalThis as any).LanguageModel;
  if (!LM) return;
  const s = await LM.create({
    ...LM_OPTS,
    monitor(m: any) {
      m.addEventListener('downloadprogress', (e: any) => onProgress?.(e.loaded));
    },
  });
  s.destroy?.();
}

function model(mode: InferenceMode, think: 'LOW' | 'HIGH', schema?: ObjectSchema, jsonSchema?: object): GenerativeModel {
  return getGenerativeModel(ai, {
    mode,
    onDeviceParams: {
      createOptions: LM_OPTS,
      promptOptions: jsonSchema ? { responseConstraint: jsonSchema } : undefined,
    },
    inCloudParams: {
      model: CLOUD_MODEL,
      generationConfig: {
        ...(schema ? { responseMimeType: 'application/json', responseSchema: schema } : {}),
        thinkingConfig: { thinkingLevel: ThinkingLevel[think] as any },
      },
    },
  });
}

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`no answer in ${ms / 1000} s`)), ms))]);
}

/**
 * `fallback` is only ever passed for public material. When Chrome says Nano is ready but cannot open a
 * session, PREFER_ON_DEVICE can fail or stall; we then ask the same question in the cloud.
 */
async function run<T>(m: GenerativeModel, prompt: string, parse: (s: string) => T, fallback?: GenerativeModel): Promise<Call<T>> {
  const t0 = performance.now();
  let r;
  try {
    r = await within(m.generateContent(prompt), fallback ? 45000 : 180000);
  } catch (e) {
    if (!fallback) throw e;
    r = await within(fallback.generateContent(prompt), 120000);
  }
  const ms = Math.round(performance.now() - t0);
  const where = (r.response.inferenceSource ?? 'in_cloud') as Where;
  return { value: parse(r.response.text()), where, ms, prompt };
}

function json<T>(s: string): T {
  const t = s.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  return JSON.parse(t) as T;
}

/* ---------- Extraction (Nano) ---------- */

export interface Extract {
  claims: { text: string; date: string }[];
  people: string[];
  contacts: string[];
}

const EXTRACT_JSON = {
  type: 'object',
  properties: {
    claims: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, date: { type: 'string' } },
        required: ['text', 'date'],
      },
    },
    people: { type: 'array', maxItems: 8, items: { type: 'string' } },
    contacts: { type: 'array', maxItems: 8, items: { type: 'string' } },
  },
  required: ['claims', 'people', 'contacts'],
};

const EXTRACT_SCHEMA = Schema.object({
  properties: {
    claims: Schema.array({
      items: Schema.object({ properties: { text: Schema.string(), date: Schema.string() } }),
    }),
    people: Schema.array({ items: Schema.string() }),
    contacts: Schema.array({ items: Schema.string() }),
  },
});

function extractPrompt(title: string, text: string, lens: 'investigation' | 'work') {
  const what =
    lens === 'investigation'
      ? 'factual claims a reporter would need to verify (who did what, when, how much)'
      : 'decisions, findings, and open questions from this work session';
  return `You are a careful research assistant. From the page below, list up to 6 ${what}.
Each claim is one short sentence. "date" is the date or period the claim refers to, written as it appears (or "" if none).
"people" lists every named person. "contacts" lists any email address, phone number, or account number.
Return JSON only.

TITLE: ${title}
PAGE:
${text.slice(0, 5000)}`;
}

const localExtract = model(InferenceMode.ONLY_ON_DEVICE, 'LOW', undefined, EXTRACT_JSON);
const publicExtract = model(InferenceMode.PREFER_ON_DEVICE, 'LOW', EXTRACT_SCHEMA, EXTRACT_JSON);
const publicExtractCloud = model(InferenceMode.ONLY_IN_CLOUD, 'LOW', EXTRACT_SCHEMA);

/** Protected pages may only ever use ONLY_ON_DEVICE. Public pages prefer Nano and may fall back. */
export function extract(title: string, text: string, lens: 'investigation' | 'work', isProtected: boolean) {
  const p = extractPrompt(title, text, lens);
  if (isProtected) return run(localExtract, p, s => json<Extract>(s));
  return run(publicExtract, p, s => json<Extract>(s), publicExtractCloud);
}

/* ---------- Synthesis (cloud, scrubbed input only) ---------- */

const SYNTH_SCHEMA = Schema.object({
  properties: {
    headline: Schema.string(),
    chapters: Schema.array({
      items: Schema.object({
        properties: { title: Schema.string(), nodeIds: Schema.array({ items: Schema.string() }) },
      }),
    }),
    contradictions: Schema.array({
      items: Schema.object({ properties: { a: Schema.string(), b: Schema.string(), why: Schema.string() } }),
    }),
    gaps: Schema.array({ items: Schema.string() }),
    next: Schema.array({ items: Schema.string() }),
    deadEnds: Schema.array({ items: Schema.string() }),
  },
});

const cloudSynth = model(InferenceMode.ONLY_IN_CLOUD, 'HIGH', SYNTH_SCHEMA);

export function synthPrompt(scrubbedJson: string, lens: 'investigation' | 'work') {
  const role =
    lens === 'investigation'
      ? 'an investigations editor auditing a reporter\'s research trail'
      : 'a senior engineer reviewing a colleague\'s research trail';
  return `You are ${role}. Tokens like [SOURCE_A] or [PERSON_2] are protected identities. Never guess who they are. Refer to them only by the token.

Below is the trail as JSON: sources (protected ones have no URL) and nodes in the order they were captured. Node ids look like "n3".

Return JSON:
- headline: one sentence on where the story stands.
- chapters: 2 to 5 chapters in chronological order of the events, each a short title plus the node ids it covers.
- contradictions: pairs of node ids (a, b) whose claims cannot both be true, with a one-sentence reason naming the conflicting dates, amounts or facts. Only real conflicts.
- gaps: up to 4 things a careful editor would say are unproven or missing.
- next: up to 3 concrete verification steps (which public record to pull, who to ask).
- deadEnds: node ids the reporter marked or that clearly lead nowhere.

TRAIL:
${scrubbedJson}`;
}

export function synthesize(scrubbedJson: string, lens: 'investigation' | 'work') {
  return run(cloudSynth, synthPrompt(scrubbedJson, lens), s => json<any>(s));
}

/* ---------- Briefing desk (prefers Nano, falls back to cloud) ---------- */

const desk = model(InferenceMode.PREFER_ON_DEVICE, 'LOW');
const deskCloud = model(InferenceMode.ONLY_IN_CLOUD, 'LOW');

export function ask(question: string, scrubbedJson: string) {
  const prompt = `Answer the editor's question using only this research trail. Tokens like [SOURCE_A] are protected identities: never speculate about who they are. Be brief and specific; cite node ids like (n3).

TRAIL:
${scrubbedJson.slice(0, 9000)}

QUESTION: ${question}`;
  return run(desk, prompt, s => s.trim(), deskCloud);
}
