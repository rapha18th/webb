import { initializeApp } from 'firebase/app';
import { initializeAppCheck, CustomProvider, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import {
  getAI,
  getGenerativeModel,
  InferenceMode,
  AgentPlatformBackend,
  Schema,
  ThinkingLevel,
  type GenerativeModel,
  type Tool,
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

// Firebase AI Logic is App Check enforced. The viewer proves itself with reCAPTCHA Enterprise. The extension
// cannot load reCAPTCHA under MV3, so it uses a registered debug token, which the contest rules accept.
declare const __WEBB_APPCHECK__: { debug?: string; site?: string };
if (__WEBB_APPCHECK__.debug) (globalThis as any).FIREBASE_APPCHECK_DEBUG_TOKEN = __WEBB_APPCHECK__.debug;
initializeAppCheck(app, {
  provider: __WEBB_APPCHECK__.site
    ? new ReCaptchaEnterpriseProvider(__WEBB_APPCHECK__.site)
    : new CustomProvider({ getToken: () => Promise.reject(new Error('App Check debug token missing')) }),
  isTokenAutoRefreshEnabled: true,
});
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

/** Models that may run on Nano. The SDK keeps each one's last session alive; on a small GPU they pile up. */
const DEVICE_MODELS: GenerativeModel[] = [];

function freeSessions() {
  for (const m of DEVICE_MODELS) {
    const ad = (m as any).chromeAdapter;
    try {
      ad?.oldSession?.destroy?.();
    } catch {}
    if (ad) ad.oldSession = undefined;
  }
}

/** One on-device call at a time, with every idle Nano session freed before and after. */
let deviceQueue: Promise<unknown> = Promise.resolve();
function onDevice<T>(f: () => Promise<T>): Promise<T> {
  const next = deviceQueue.then(async () => {
    freeSessions();
    try {
      return await f();
    } finally {
      freeSessions();
    }
  });
  deviceQueue = next.catch(() => {});
  return next;
}

function model(mode: InferenceMode, think: 'LOW' | 'HIGH', schema?: ObjectSchema, jsonSchema?: object, tools?: Tool[]): GenerativeModel {
  const m = makeModel(mode, think, schema, jsonSchema, tools);
  if (mode !== InferenceMode.ONLY_IN_CLOUD) DEVICE_MODELS.push(m);
  return m;
}

function makeModel(mode: InferenceMode, think: 'LOW' | 'HIGH', schema?: ObjectSchema, jsonSchema?: object, tools?: Tool[]): GenerativeModel {
  return getGenerativeModel(ai, {
    mode,
    onDeviceParams: {
      createOptions: LM_OPTS,
      promptOptions: jsonSchema ? { responseConstraint: jsonSchema } : undefined,
    },
    inCloudParams: {
      model: CLOUD_MODEL,
      tools,
      generationConfig: {
        ...(schema ? { responseMimeType: 'application/json', responseSchema: schema } : {}),
        thinkingConfig: { thinkingLevel: ThinkingLevel[think] as any },
      },
    },
  });
}

/** Vertex returns 429 when several calls land at once; back off and try again rather than fail the step. */
async function retry<T>(f: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e: any) {
      if (i >= tries - 1 || !/429|resource exhausted/i.test(String(e?.message ?? e))) throw e;
      await new Promise(r => setTimeout(r, 2000 * 2 ** i));
    }
  }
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
    const call = () => within(retry(() => m.generateContent(prompt)), fallback ? 120000 : 240000);
    r = await (DEVICE_MODELS.includes(m) ? onDevice(call) : call());
  } catch (e) {
    if (!fallback) throw e;
    r = await within(retry(() => fallback.generateContent(prompt)), 120000);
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
${text.slice(0, 3500)}`;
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

/* ---------- Strike (Nano): generalise phrases that could identify a protected source ---------- */

export interface Strike {
  id: string;
  span: string;
  general: string;
}

const STRIKE_JSON = {
  type: 'object',
  properties: {
    strikes: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, span: { type: 'string' }, general: { type: 'string' } },
        required: ['id', 'span', 'general'],
      },
    },
  },
  required: ['strikes'],
};

const localStrike = model(InferenceMode.ONLY_ON_DEVICE, 'LOW', undefined, STRIKE_JSON);

export function strikePrompt(claims: { id: string; text: string }[]) {
  return `You protect a confidential source. Their name is handled separately; do not strike names.
A description of the source can still identify them: their job title or role, the team or room they worked in, how long they worked there, their age, a relative, or something only they could have seen.
For each claim, copy every such description of the source EXACTLY as written into "span" (the whole phrase), and give a short vague replacement in "general".
Never strike what the claim is about: organisations, offices, places, dates, amounts and events stay exactly as written.

Example claim n1: "Ana Ruiz, the night-shift dispatcher at the Lagos depot since 2009, saw the trucks leave the Lagos depot on 4 May 2015."
Example output: {"strikes":[{"id":"n1","span":"the night-shift dispatcher at the Lagos depot since 2009","general":"a staff member"}]}

Example claim n2: "The Lagos depot closed on 4 May 2015."
Example output: {"strikes":[]}

Claims:
${claims.map(c => `${c.id}: "${c.text}"`).join('\n')}

Return JSON only.`;
}

/** ONLY_ON_DEVICE. Protected text never reaches a cloud model; without Nano this throws and nothing is sent. */
export function strike(claims: { id: string; text: string }[]) {
  return run(localStrike, strikePrompt(claims), s => json<{ strikes: Strike[] }>(s).strikes ?? []);
}

/* ---------- Corroborate (cloud + Google Search, scrubbed claim only) ---------- */

export type Verdict = 'supported' | 'contradicted' | 'no record';

export interface Check {
  verdict: Verdict;
  note: string;
  sources: { uri: string; title: string }[];
  queries: string[];
  entryPoint?: string;
  ms: number;
  at: number;
  sent: string;
}

const searcher = model(InferenceMode.ONLY_IN_CLOUD, 'LOW', undefined, undefined, [{ googleSearch: {} }]);

export function corroboratePrompt(claim: string, date?: string, context: string[] = []) {
  return `Search the public web for records that confirm or contradict this claim from a reporter's notes.
The claim comes from a confidential source. Never try to find out who that is, and never search for a person's name in connection with the source. Search only for the events, organisations, places and dates.

${context.length ? `CONTEXT, public pages the reporter is working from (use them to know which organisation and place the claim is about):\n${context.map(c => `- ${c}`).join('\n')}\n\n` : ''}CLAIM: ${claim}${date ? `\nDATE GIVEN: ${date}` : ''}

Answer in plain text. First line exactly one of:
VERDICT: SUPPORTED
VERDICT: CONTRADICTED
VERDICT: NO RECORD
Then one or two sentences naming what the public record says, with its date.`;
}

export async function corroborate(claim: string, date?: string, context: string[] = []): Promise<Check> {
  const sent = corroboratePrompt(claim, date, context);
  const t0 = performance.now();
  const r = await within(retry(() => searcher.generateContent(sent)), 150000);
  const ms = Math.round(performance.now() - t0);
  const text = r.response.text().trim();
  const m = text.match(/VERDICT:\s*(SUPPORTED|CONTRADICTED|NO RECORD)/i);
  const g = r.response.candidates?.[0]?.groundingMetadata;
  const sources = (g?.groundingChunks ?? [])
    .map(c => c.web)
    .filter((w): w is NonNullable<typeof w> => !!w?.uri)
    .map(w => ({ uri: w.uri!, title: w.title || w.domain || new URL(w.uri!).hostname }));
  return {
    verdict: (m ? m[1].toLowerCase() : 'no record') as Verdict,
    note: text.replace(/^[\s\S]*?VERDICT:[^\n]*\n?/i, '').trim(),
    sources: sources.filter((s, i) => sources.findIndex(x => x.uri === s.uri) === i).slice(0, 5),
    queries: g?.webSearchQueries ?? [],
    entryPoint: g?.searchEntryPoint?.renderedContent,
    ms,
    at: Date.now(),
    sent,
  };
}
