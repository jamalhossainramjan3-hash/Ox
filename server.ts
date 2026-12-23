import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

type Difficulty = 'easy' | 'medium' | 'hard';
type PracticeCategory =
  | 'synonym'
  | 'antonym'
  | 'english_definition'
  | 'find_correct_word'
  | 'find_odd_word'
  | 'one_word_sub'
  | 'fill_blank'
  | 'prepositions'
  | 'group_verbs'
  | 'phrases_idioms'
  | 'correct_spelling'
  | 'analogy';

interface WordInput {
  w: string;
  p?: string;
  s?: string;
  m?: string;
  sy?: string[];
  an?: string[];
  x?: string;
}

interface GeneratedOptionMeta {
  option: string;
  englishMeaning: string;
  banglaMeaning: string;
  whyIncorrect?: string;
}

interface GeneratedQuestionItem {
  category: PracticeCategory;
  difficulty: Difficulty;
  targetWord: string;
  prompt: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
  partOfSpeech: string;
  englishMeaning: string;
  banglaMeaning: string;
  whyItFits: string;
  exampleSentence?: string;
  synonyms?: string[];
  antonyms?: string[];
  optionMeanings: GeneratedOptionMeta[];
}

const ALLOWED_CATEGORIES = new Set<PracticeCategory>([
  'synonym',
  'antonym',
  'english_definition',
  'find_correct_word',
  'find_odd_word',
  'one_word_sub',
  'fill_blank',
  'prepositions',
  'group_verbs',
  'phrases_idioms',
  'correct_spelling',
  'analogy',
]);

const ALLOWED_DIFFICULTIES = new Set<string>(['easy', 'medium', 'hard', 'mixed']);

const META_LEAK_RE =
  /\b(study section|word list|vocab list|studied word|studied vocabulary|this chapter|study module|flashcard deck)\b/i;

const BANGLA_RE = /[\u0980-\u09FF]/;

function getGeminiApiKey(): string | null {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') return null;
  return key;
}

function tokenizeNormalized(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  return new Set(tokens);
}

function tokenJaccard(a: string, b: string): number {
  const sa = tokenizeNormalized(a);
  const sb = tokenizeNormalized(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) {
    if (sb.has(t)) inter++;
  }
  const union = sa.size + sb.size - inter;
  return union > 0 ? inter / union : 0;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeWordList(raw: unknown): WordInput[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: WordInput[] = [];
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const w = typeof obj.w === 'string' ? obj.w.trim().slice(0, 60) : '';
    if (!w) continue;
    cleaned.push({
      w,
      p: typeof obj.p === 'string' ? obj.p.trim().slice(0, 40) : '',
      s: typeof obj.s === 'string' ? obj.s.trim().slice(0, 140) : '',
      m: typeof obj.m === 'string' ? obj.m.trim().slice(0, 220) : '',
      sy: Array.isArray(obj.sy)
        ? obj.sy.filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 50)).slice(0, 5)
        : [],
      an: Array.isArray(obj.an)
        ? obj.an.filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 50)).slice(0, 5)
        : [],
      x: typeof obj.x === 'string' ? obj.x.trim().slice(0, 260) : '',
    });
  }
  return cleaned;
}

function sanitizeAvoidList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.trim().slice(0, 240))
    .filter((x) => x.length >= 8)
    .slice(0, 120);
}

function validateGeneratedQuestion(
  raw: Record<string, unknown>,
  allowedCategories: Set<PracticeCategory>,
  studySentences: string[],
  avoidPrompts: string[]
): GeneratedQuestionItem | null {
  const category = typeof raw.category === 'string' ? (raw.category.trim() as PracticeCategory) : null;
  if (!category || !allowedCategories.has(category)) return null;

  const diffRaw = typeof raw.difficulty === 'string' ? raw.difficulty.trim().toLowerCase() : 'medium';
  const difficulty: Difficulty =
    diffRaw === 'easy' || diffRaw === 'medium' || diffRaw === 'hard' ? diffRaw : 'medium';

  const targetWord = typeof raw.targetWord === 'string' ? raw.targetWord.trim().slice(0, 80) : '';
  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim().slice(0, 600) : '';
  const explanation = typeof raw.explanation === 'string' ? raw.explanation.trim().slice(0, 600) : '';
  const partOfSpeech = typeof raw.partOfSpeech === 'string' ? raw.partOfSpeech.trim().slice(0, 40) : 'Vocabulary';
  const englishMeaning = typeof raw.englishMeaning === 'string' ? raw.englishMeaning.trim().slice(0, 240) : '';
  const banglaMeaning = typeof raw.banglaMeaning === 'string' ? raw.banglaMeaning.trim().slice(0, 240) : '';
  const whyItFits = typeof raw.whyItFits === 'string' ? raw.whyItFits.trim().slice(0, 400) : explanation;
  const exampleSentence =
    typeof raw.exampleSentence === 'string' && raw.exampleSentence.trim().length >= 10
      ? raw.exampleSentence.trim().slice(0, 320)
      : undefined;

  if (!targetWord || prompt.length < 10 || !explanation || !englishMeaning || !BANGLA_RE.test(banglaMeaning)) {
    return null;
  }
  if (META_LEAK_RE.test(prompt) || META_LEAK_RE.test(explanation)) {
    return null;
  }

  if (!Array.isArray(raw.options) || raw.options.length !== 4) return null;
  const options = raw.options.map((o) => (typeof o === 'string' ? o.trim().slice(0, 180) : ''));
  if (options.some((o) => !o)) return null;
  const normOpts = new Set(options.map((o) => o.toLowerCase()));
  if (normOpts.size !== 4) return null;

  const idxNum = typeof raw.correctIndex === 'number' ? Math.round(raw.correctIndex) : -1;
  if (idxNum < 0 || idxNum > 3) return null;
  const correctIndex = idxNum as 0 | 1 | 2 | 3;

  // Reject target word leakage into fill_blank / one_word_sub / find_correct_word stems
  if (category === 'fill_blank' || category === 'one_word_sub' || category === 'find_correct_word') {
    const leakRe = new RegExp(`\\b${escapeRegExp(targetWord)}\\b`, 'i');
    if (leakRe.test(prompt)) return null;
  }

  if (category === 'fill_blank') {
    if (!prompt.includes('_____')) return null;
    if (/\b(a|an)\s+_____/i.test(prompt)) return null;
    if (/_____(?:ed|ing|s)\b/i.test(prompt)) return null;
  }

  // Reject Study sentence reuse / close paraphrasing or previously seen prompts
  const promptLower = prompt.toLowerCase();
  for (const s of studySentences) {
    if (s.length < 12) continue;
    if (promptLower.includes(s.toLowerCase()) || tokenJaccard(prompt, s) >= 0.55) {
      return null;
    }
    if (exampleSentence && tokenJaccard(exampleSentence, s) >= 0.65) {
      return null;
    }
  }
  for (const prev of avoidPrompts) {
    if (promptLower === prev.toLowerCase() || tokenJaccard(prompt, prev) >= 0.65) {
      return null;
    }
  }

  // Validate optionMeanings for all 4 options with Bangla meanings
  const rawOptionMeta = Array.isArray(raw.optionMeanings) ? raw.optionMeanings : [];
  const metaMap = new Map<string, GeneratedOptionMeta>();
  for (const m of rawOptionMeta) {
    if (!m || typeof m !== 'object') continue;
    const mo = m as Record<string, unknown>;
    const optStr = typeof mo.option === 'string' ? mo.option.trim() : '';
    const enStr = typeof mo.englishMeaning === 'string' ? mo.englishMeaning.trim().slice(0, 220) : '';
    const bnStr = typeof mo.banglaMeaning === 'string' ? mo.banglaMeaning.trim().slice(0, 220) : '';
    const whyStr = typeof mo.whyIncorrect === 'string' ? mo.whyIncorrect.trim().slice(0, 260) : '';
    if (optStr && enStr && BANGLA_RE.test(bnStr)) {
      metaMap.set(optStr.toLowerCase(), {
        option: optStr,
        englishMeaning: enStr,
        banglaMeaning: bnStr,
        ...(whyStr ? { whyIncorrect: whyStr } : {}),
      });
    }
  }

  const normalizedOptionMeta: GeneratedOptionMeta[] = [];
  for (let i = 0; i < 4; i++) {
    const opt = options[i];
    const matched = metaMap.get(opt.toLowerCase());
    if (!matched) {
      if (i === correctIndex) {
        normalizedOptionMeta.push({
          option: opt,
          englishMeaning,
          banglaMeaning,
        });
      } else {
        return null;
      }
    } else {
      normalizedOptionMeta.push({
        option: opt,
        englishMeaning: matched.englishMeaning,
        banglaMeaning: matched.banglaMeaning,
        whyIncorrect: matched.whyIncorrect,
      });
    }
  }

  const synonyms = Array.isArray(raw.synonyms)
    ? raw.synonyms.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean).slice(0, 5)
    : undefined;
  const antonyms = Array.isArray(raw.antonyms)
    ? raw.antonyms.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean).slice(0, 5)
    : undefined;

  return {
    category,
    difficulty,
    targetWord,
    prompt,
    options: [options[0], options[1], options[2], options[3]],
    correctIndex,
    explanation,
    partOfSpeech,
    englishMeaning,
    banglaMeaning,
    whyItFits,
    ...(exampleSentence ? { exampleSentence } : {}),
    ...(synonyms && synonyms.length > 0 ? { synonyms } : {}),
    ...(antonyms && antonyms.length > 0 ? { antonyms } : {}),
    optionMeanings: normalizedOptionMeta,
  };
}

const modelDailyCooldownUntil = new Map<string, number>();

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      aiAvailable: Boolean(getGeminiApiKey()),
    });
  });

  app.post('/api/questions/generate', async (req, res) => {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      res.status(503).json({
        ok: false,
        error: 'GEMINI_API_KEY is not configured on the server; offline question banks remain active.',
      });
      return;
    }

    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const rawCats = Array.isArray(body.categories) ? body.categories : [];
      const categories = rawCats
        .filter((c): c is PracticeCategory => typeof c === 'string' && ALLOWED_CATEGORIES.has(c as PracticeCategory))
        .slice(0, 12);
      const effectiveCategories: PracticeCategory[] =
        categories.length > 0
          ? categories
          : ['synonym', 'antonym', 'english_definition', 'find_correct_word', 'find_odd_word', 'one_word_sub', 'fill_blank'];

      const rawDiff = typeof body.difficulty === 'string' ? body.difficulty.trim().toLowerCase() : 'mixed';
      const difficulty = ALLOWED_DIFFICULTIES.has(rawDiff) ? rawDiff : 'mixed';

      const requestedCountRaw = typeof body.count === 'number' ? body.count : Number(body.count);
      const count = Number.isFinite(requestedCountRaw)
        ? Math.min(18, Math.max(1, Math.round(requestedCountRaw)))
        : 10;

      const words = sanitizeWordList(body.words).slice(0, 22);
      const avoidPrompts = sanitizeAvoidList(body.avoidPrompts);
      const studySentences = words.map((w) => w.x || '').filter((x) => x.length >= 10);

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const systemInstruction = `You are a competitive English vocabulary examiner (IBA MBA, Bangladesh Bank AD, BCS, GRE/GMAT).
Output valid JSON matching the schema cleanly and concisely:
1. Natural, idiomatic edited English only. Zero hints or target-word leaks in fill_blank/one_word_sub/find_correct_word. Never reuse FORBIDDEN_STUDY_SENTENCE.
2. Exactly 1 indisputably correct option and 3 plausible same-POS distractors (no synonym collisions, no "a _____", "an _____", or "_____ed/s/ing").
3. Keep explanation, whyItFits, and optionMeanings brief (1 short phrase/sentence each) and provide accurate Bangla meanings in Bangla script (বাংলা) for banglaMeaning and every optionMeanings entry (no Bangla sentence translations).`;

      const difficultyDirective =
        difficulty === 'mixed'
          ? `Difficulty mix: ~20% easy, ~50% medium, ~30% hard.`
          : `All questions difficulty: "${difficulty}".`;

      const wordContextText =
        words.length > 0
          ? words
              .map(
                (w, idx) =>
                  `${idx + 1}. ${w.w} (${w.p || 'Vocab'}): ${w.s || w.m || ''}${
                    w.x ? ` [avoid: "${w.x}"]` : ''
                  }`
              )
              .join('\n')
          : 'Select high-utility GRE/IBA/BCS competitive vocabulary.';

      const catQuotaLines = effectiveCategories.map((cat, idx) => {
        const base = Math.floor(count / effectiveCategories.length);
        const rem = idx < count % effectiveCategories.length ? 1 : 0;
        return `${cat}: ${base + rem}`;
      });

      const avoidText =
        avoidPrompts.length > 0
          ? `\nDo NOT repeat:\n${avoidPrompts.slice(-30).map((p) => `- ${p.slice(0, 90)}`).join('\n')}`
          : '';

      const userPrompt = `Generate exactly ${count} fresh competitive MCQs strictly matching: ${catQuotaLines.join(', ')}.
${difficultyDirective}
Vocabulary Pool:
${wordContextText}${avoidText}
Vary correctIndex fairly across 0-3. Match optionMeanings[].option exactly to options[].`;

      const MODEL_CHAIN = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
      const nowMs = Date.now();
      const activeModels = MODEL_CHAIN.filter(
        (m) => (modelDailyCooldownUntil.get(m) ?? 0) <= nowMs
      );
      const modelsToTry = activeModels.length > 0 ? activeModels : [...MODEL_CHAIN];

      let response;
      let lastAiErr: unknown;

      outerModelLoop: for (const modelName of modelsToTry) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            response = await ai.models.generateContent({
              model: modelName,
              contents: userPrompt,
              config: {
                systemInstruction,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    questions: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          category: { type: Type.STRING },
                          difficulty: { type: Type.STRING },
                          targetWord: { type: Type.STRING },
                          prompt: { type: Type.STRING },
                          options: {
                            type: Type.ARRAY,
                            items: { type: Type.STRING },
                          },
                          correctIndex: { type: Type.INTEGER },
                          explanation: { type: Type.STRING },
                          partOfSpeech: { type: Type.STRING },
                          englishMeaning: { type: Type.STRING },
                          banglaMeaning: { type: Type.STRING },
                          whyItFits: { type: Type.STRING },
                          optionMeanings: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                option: { type: Type.STRING },
                                englishMeaning: { type: Type.STRING },
                                banglaMeaning: { type: Type.STRING },
                                whyIncorrect: { type: Type.STRING },
                              },
                              required: ['option', 'englishMeaning', 'banglaMeaning'],
                            },
                          },
                        },
                        required: [
                          'category',
                          'difficulty',
                          'targetWord',
                          'prompt',
                          'options',
                          'correctIndex',
                          'explanation',
                          'partOfSpeech',
                          'englishMeaning',
                          'banglaMeaning',
                          'whyItFits',
                          'optionMeanings',
                        ],
                      },
                    },
                  },
                  required: ['questions'],
                },
              },
            });
            break outerModelLoop;
          } catch (aiErr) {
            lastAiErr = aiErr;
            const errStr = aiErr instanceof Error ? aiErr.message : String(aiErr);
            const isDailyQuota = /RequestsPerDay|PerDay|free_tier_requests|limit:\s*20|retry in \d+[hm]/i.test(errStr);
            if (isDailyQuota) {
              modelDailyCooldownUntil.set(modelName, Date.now() + 30 * 60 * 1000);
              continue outerModelLoop;
            }
            const isRpmRateLimit = /429|RESOURCE_EXHAUSTED|quota/i.test(errStr);
            const isTransient =
              isRpmRateLimit || /503|UNAVAILABLE|high demand|ECONNRESET|ETIMEDOUT|fetch failed/i.test(errStr);
            if (!isTransient || attempt >= 1) {
              if (isRpmRateLimit || /503|UNAVAILABLE/i.test(errStr)) {
                continue outerModelLoop;
              }
              throw aiErr;
            }
            const delayMs = isRpmRateLimit ? 2000 : 800;
            await new Promise((r) => setTimeout(r, delayMs));
          }
        }
      }
      if (!response) {
        throw lastAiErr instanceof Error ? lastAiErr : new Error('Empty AI response');
      }

      const rawText = response.text || '';
      if (!rawText) {
        res.status(502).json({ ok: false, error: 'Empty response from AI question generator.' });
        return;
      }

      const parsed = JSON.parse(rawText) as { questions?: unknown[] };
      const rawItems = Array.isArray(parsed.questions) ? parsed.questions : [];
      const allowedCatSet = new Set(effectiveCategories);
      const validated: GeneratedQuestionItem[] = [];
      const batchPromptSeen = new Set<string>();

      for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const clean = validateGeneratedQuestion(
          item as Record<string, unknown>,
          allowedCatSet,
          studySentences,
          avoidPrompts
        );
        if (!clean) continue;
        const pKey = `${clean.category}:${clean.prompt.toLowerCase()}`;
        if (batchPromptSeen.has(pKey)) continue;
        batchPromptSeen.add(pKey);
        validated.push(clean);
      }

      res.json({
        ok: true,
        questions: validated,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected server error';
      const isDailyQuota = /RequestsPerDay|PerDay|free_tier_requests|limit:\s*20|retry in \d+[hm]/i.test(msg);
      const isRateLimit = isDailyQuota || /429|RESOURCE_EXHAUSTED|quota/i.test(msg);
      const isAuthErr = /403|401|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg);
      const isHighDemand = /503|UNAVAILABLE|high demand/i.test(msg);
      if (isRateLimit || isHighDemand) {
        console.warn(`[api/questions/generate] skipped (${isDailyQuota ? 'daily quota' : isRateLimit ? 'rate limit' : '503 high demand'})`);
      } else {
        console.error('[api/questions/generate] failed:', msg);
      }
      const clientError = isDailyQuota
        ? 'Gemini AI free-tier daily quota has been reached for today. To expand quota, select a billing-enabled key in Settings > Secrets, or continue using your offline & cached question banks.'
        : isRateLimit
        ? 'Gemini API rate limit reached temporarily. Please wait a moment and try again, or use offline mode.'
        : isAuthErr
        ? 'Gemini API key permission or validation error. Please verify GEMINI_API_KEY in Settings > Secrets.'
        : isHighDemand
        ? 'Gemini AI is temporarily experiencing high demand. Please try again in a few seconds, or use the offline Start button.'
        : 'Unable to reach AI question generator right now; offline question banks remain active.';
      res.status(isRateLimit ? 429 : isAuthErr ? 403 : isHighDemand ? 503 : 502).json({
        ok: false,
        error: clientError,
      });
    }
  });

  const ALLOWED_MATH_CHAPTERS = new Set<string>([
    'Number System',
    'H.C.F and L.C.M',
    'Algebraic Expression',
    'Problems on Ages',
    'Percentage',
  ]);

  function normalizeMathStem(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\u0980-\u09ff.%+\-*/= ]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function validateGeneratedMathQuestion(
    raw: Record<string, unknown>,
    requestedChapter: string,
    avoidPrompts: string[]
  ) {
    const questionEn = typeof raw.questionEn === 'string' ? raw.questionEn.trim().slice(0, 700) : '';
    const questionBn =
      typeof raw.questionBn === 'string' && raw.questionBn.trim().length >= 8
        ? raw.questionBn.trim().slice(0, 700)
        : null;
    const explanation = typeof raw.explanation === 'string' ? raw.explanation.trim().slice(0, 1200) : '';
    const verificationCheck =
      typeof raw.verificationCheck === 'string' ? raw.verificationCheck.trim().slice(0, 400) : '';

    if (questionEn.length < 18 || explanation.length < 20) return null;

    const rawChapter = typeof raw.chapter === 'string' ? raw.chapter.trim() : requestedChapter;
    const chapter = ALLOWED_MATH_CHAPTERS.has(rawChapter)
      ? rawChapter
      : ALLOWED_MATH_CHAPTERS.has(requestedChapter)
      ? requestedChapter
      : 'Percentage';

    const rawDiff = typeof raw.difficulty === 'string' ? raw.difficulty.trim().toLowerCase() : 'medium';
    const difficulty: Difficulty =
      rawDiff === 'easy' || rawDiff === 'medium' || rawDiff === 'hard' ? rawDiff : 'medium';

    if (!Array.isArray(raw.options) || (raw.options.length !== 4 && raw.options.length !== 5)) {
      return null;
    }
    const options = raw.options.map((o) => (typeof o === 'string' ? o.trim().slice(0, 120) : ''));
    if (options.some((o) => !o)) return null;
    if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return null;

    const idx = typeof raw.correctIndex === 'number' ? Math.round(raw.correctIndex) : -1;
    if (idx < 0 || idx >= options.length) return null;

    if (!verificationCheck || verificationCheck.length < 6) return null;

    const normStem = normalizeMathStem(questionEn);
    for (const prev of avoidPrompts) {
      const normPrev = normalizeMathStem(prev);
      if (!normPrev) continue;
      if (normStem === normPrev || tokenJaccard(questionEn, prev) >= 0.68) {
        return null;
      }
    }

    return {
      chapter,
      difficulty,
      questionEn,
      questionBn,
      options,
      correctIndex: idx,
      explanation,
      verificationCheck,
    };
  }

  app.post('/api/math/generate', async (req, res) => {
    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      res.status(503).json({
        ok: false,
        error: 'GEMINI_API_KEY is not configured on the server; offline Mathematics banks remain active.',
      });
      return;
    }

    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const chapterRaw = typeof body.chapter === 'string' ? body.chapter.trim() : 'Mixed';
      const chapter = ALLOWED_MATH_CHAPTERS.has(chapterRaw) ? chapterRaw : 'Mixed';
      const diffRaw = typeof body.difficulty === 'string' ? body.difficulty.trim().toLowerCase() : 'mixed';
      const difficulty = ALLOWED_DIFFICULTIES.has(diffRaw) ? diffRaw : 'mixed';
      const examStyle =
        body.examStyle === 'IBA MBA' || body.examStyle === 'Bank Recruitment'
          ? body.examStyle
          : 'Competitive Mixed';
      const bilingual = Boolean(body.bilingual);
      const countRaw = typeof body.count === 'number' ? body.count : Number(body.count);
      const count = Number.isFinite(countRaw) ? Math.min(10, Math.max(1, Math.round(countRaw))) : 5;

      const sampleStems = Array.isArray(body.sampleStems)
        ? body.sampleStems.filter((s): s is string => typeof s === 'string').slice(0, 8)
        : [];
      const avoidPrompts = sanitizeAvoidList(body.avoidPrompts);

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const systemInstruction = `You are a senior quantitative aptitude examiner for Bangladesh IBA (MBA/BBA), Bangladesh Bank AD, and competitive Bank Officer exams.
Create completely ORIGINAL quantitative MCQs (NOT copies or reworded clones of reference questions):
1. Every question MUST be mathematically exact and unambiguously solvable. Solve the equations step by step and plug your answer back into the problem statement in "verificationCheck".
2. Provide 5 crisp MCQ options (matching IBA/Bank style, optionally ending with "None of these" only if genuinely applicable — never use "None of these" just to mask sloppy arithmetic!). Exactly 1 option at correctIndex (0-4) must match your verified result.
3. Provide clear Bangla-step explanation in "explanation" (using clean math symbols like ×, ⇒, ∴, % and concise Bangla steps matching competitive exam guide style)${bilingual ? ', plus an accurate Bangla translation of the question stem in "questionBn"' : ''}.
4. Do NOT duplicate or closely mirror any item in FORBIDDEN_QUESTIONS.`;

      const chapterDirective =
        chapter === 'Mixed'
          ? `Distribute evenly across the available chapters (${Array.from(ALLOWED_MATH_CHAPTERS).join(', ')}).`
          : `All questions MUST belong strictly to chapter "${chapter}".`;

      const difficultyDirective =
        difficulty === 'mixed'
          ? 'Mix difficulty levels across easy, medium, and hard.'
          : `All questions MUST be "${difficulty}" difficulty.`;

      const userPrompt = `Generate exactly ${count} original ${examStyle} style mathematics MCQs.
${chapterDirective}
${difficultyDirective}
Reference style examples (do NOT copy numbers or phrasing):
${sampleStems.map((s) => `- ${s}`).join('\n') || '- Standard IBA/Bank quantitative problems across Number System, H.C.F and L.C.M, Algebraic Expression, Problems on Ages, and Percentage'}

FORBIDDEN_QUESTIONS (never repeat or copy):
${avoidPrompts.slice(0, 40).map((s) => `- ${s.slice(0, 110)}`).join('\n') || '- None'}

Vary correctIndex fairly across 0-4.`;

      const MODEL_CHAIN = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
      const nowMs = Date.now();
      const activeModels = MODEL_CHAIN.filter((m) => (modelDailyCooldownUntil.get(m) ?? 0) <= nowMs);
      const modelsToTry = activeModels.length > 0 ? activeModels : [...MODEL_CHAIN];

      let response;
      let lastAiErr: unknown;

      outerMathLoop: for (const modelName of modelsToTry) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            response = await ai.models.generateContent({
              model: modelName,
              contents: userPrompt,
              config: {
                systemInstruction,
                thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    questions: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          chapter: { type: Type.STRING },
                          difficulty: { type: Type.STRING },
                          questionEn: { type: Type.STRING },
                          questionBn: { type: Type.STRING },
                          options: {
                            type: Type.ARRAY,
                            items: { type: Type.STRING },
                          },
                          correctIndex: { type: Type.INTEGER },
                          explanation: { type: Type.STRING },
                          verificationCheck: { type: Type.STRING },
                        },
                        required: [
                          'chapter',
                          'difficulty',
                          'questionEn',
                          'options',
                          'correctIndex',
                          'explanation',
                          'verificationCheck',
                        ],
                      },
                    },
                  },
                  required: ['questions'],
                },
              },
            });
            break outerMathLoop;
          } catch (aiErr) {
            lastAiErr = aiErr;
            const errStr = aiErr instanceof Error ? aiErr.message : String(aiErr);
            const isDailyQuota = /RequestsPerDay|PerDay|free_tier_requests|limit:\s*20|retry in \d+[hm]/i.test(errStr);
            if (isDailyQuota) {
              modelDailyCooldownUntil.set(modelName, Date.now() + 30 * 60 * 1000);
              continue outerMathLoop;
            }
            const isRpmRateLimit = /429|RESOURCE_EXHAUSTED|quota/i.test(errStr);
            const isTransient =
              isRpmRateLimit || /503|UNAVAILABLE|high demand|ECONNRESET|ETIMEDOUT|fetch failed/i.test(errStr);
            if (!isTransient || attempt >= 1) {
              if (isRpmRateLimit || /503|UNAVAILABLE/i.test(errStr)) {
                continue outerMathLoop;
              }
              throw aiErr;
            }
            await new Promise((r) => setTimeout(r, isRpmRateLimit ? 2000 : 800));
          }
        }
      }
      if (!response) {
        throw lastAiErr instanceof Error ? lastAiErr : new Error('Empty AI response');
      }

      const rawText = response.text || '';
      if (!rawText) {
        res.status(502).json({ ok: false, error: 'Empty response from AI mathematics generator.' });
        return;
      }

      const parsed = JSON.parse(rawText) as { questions?: unknown[] };
      const rawItems = Array.isArray(parsed.questions) ? parsed.questions : [];
      const validated = [];
      const seenBatch = new Set<string>();

      for (const rawItem of rawItems) {
        if (!rawItem || typeof rawItem !== 'object') continue;
        const clean = validateGeneratedMathQuestion(
          rawItem as Record<string, unknown>,
          chapter,
          avoidPrompts
        );
        if (!clean) continue;
        const key = normalizeMathStem(clean.questionEn);
        if (seenBatch.has(key)) continue;
        seenBatch.add(key);
        validated.push(clean);
      }

      res.json({
        ok: true,
        questions: validated,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unexpected server error';
      const isDailyQuota = /RequestsPerDay|PerDay|free_tier_requests|limit:\s*20|retry in \d+[hm]/i.test(msg);
      const isRateLimit = isDailyQuota || /429|RESOURCE_EXHAUSTED|quota/i.test(msg);
      const isAuthErr = /403|401|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg);
      const isHighDemand = /503|UNAVAILABLE|high demand/i.test(msg);
      const clientError = isDailyQuota
        ? 'Gemini AI free-tier daily quota has been reached for today. Offline Mathematics question banks remain fully active.'
        : isRateLimit
        ? 'Gemini API rate limit reached temporarily. Please wait a moment and try again.'
        : isAuthErr
        ? 'Gemini API key permission or validation error. Verify GEMINI_API_KEY in Settings > Secrets.'
        : isHighDemand
        ? 'Gemini AI is temporarily busy. Please try again shortly.'
        : 'Unable to reach the AI mathematics generator right now; offline question banks remain active.';
      res.status(isRateLimit ? 429 : isAuthErr ? 403 : isHighDemand ? 503 : 502).json({
        ok: false,
        error: clientError,
      });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
    app.use(express.static(distDir, { index: false }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      if (fs.existsSync(indexHtmlPath)) {
        res.sendFile(indexHtmlPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
