/** System and user prompts for every supported task. */

export type TaskType =
  | "summarize"
  | "title"
  | "actions"
  | "tags"
  | "chat"
  | "enhanceAll"
  | "custom"
  | "embed"
  | "transcribe"
  | "mainPoints"
  | "meetingReport"
  | "cleanupTranscript"
  | "draftEmail"
  | "draftBlog"
  | "translate"
  | "draftTweet"
  | "cleanupAndTitle"
  | "moodAnalysis"
  | "voiceMoodInfer"
  | "coachReport"
  | "coachAsk";

interface Note {
  id?: number;
  title?: string;
  userTitle?: string;
  aiTitle?: string;
  summary?: string;
  aiSummary?: string;
  transcription?: string;
  createdAt?: string;
}

interface Message {
  role: "user" | "assistant" | "system";
  content: string;
}

interface ContextChunk {
  chunk: {
    content: string;
    noteTitle?: string;
    noteCreatedAt?: string;
  };
}

/** Legacy v1 mood entry shape — older clients still send this. */
interface MoodEntryData {
  date: string;
  moodType: string;
  activities: string[];
  note: string;
  sleepHours: string | null;
}

/**
 * Schema v2 mood entry — richer and more grounded than v1.
 *
 * Key additions vs v1:
 *  - full ISO datetime with timezone offset (lets the AI talk about "Monday
 *    mornings" without guessing the user's TZ)
 *  - precomputed dayOfWeek + partOfDay buckets (the AI no longer derives
 *    these, which used to produce inconsistent claims)
 *  - activities as objects with human-readable `label` (the AI was previously
 *    pattern-matching opaque slugs like `exercise_walking`)
 *  - numeric `moodScore` (1=verySad..5=veryHappy) for direct correlation work
 */
interface MoodEntryV2 {
  datetime: string;
  dayOfWeek: string;
  partOfDay: string;
  moodScore: number;
  moodLabel: string;
  activities: Array<{categoryId: string; itemId: string; label?: string}>;
  sleepHours?: number;
  sleepStart?: string;
  sleepEnd?: string;
  note: string;
}

/**
 * Precomputed weekly aggregates sent by the client. The AI is told to use
 * these numbers verbatim rather than recomputing from raw entries — that is
 * the single biggest defence against hallucinated stats like "37% drop".
 */
interface MoodSummary {
  scoreScale?: string;
  entryCount?: number;
  uniqueDays?: number;
  avgMoodScore?: number;
  moodDistribution?: Record<string, number>;
  moodScoreByDayOfWeek?: Record<string, number>;
  moodScoreByPartOfDay?: Record<string, number>;
  topActivities?: Array<{itemId: string; label?: string; count: number}>;
  avgSleepHours?: number;
  lowSleepDays?: number;
  moodOnLowSleepDays?: number;
  moodOnNormalSleepDays?: number;
}

interface MoodUserContext {
  totalEntries?: number;
  weeksTracked?: number;
  longestStreakDays?: number;
  isFirstWrap?: boolean;
}

/**
 * Activity option the user has configured in the moodtracker app, sent
 * with a voiceMoodInfer request so the AI can suggest IDs the client can
 * resolve back to real activities. The AI is instructed to ONLY suggest
 * IDs from this list — anything else is filtered out server-side.
 */
export interface VoiceMoodActivityOption {
  categoryId: string;
  itemId: string;
  label?: string;
  categoryLabel?: string;
}

export interface TaskPayload {
  task: TaskType;
  note?: Note;
  existingTags?: string[];
  targetLang?: string;
  messages?: Message[];
  contextNotes?: Note[];
  contextChunks?: ContextChunk[];
  systemPrompt?: string;
  userPrompt?: string;
  texts?: string[]; // for embed task

  // moodAnalysis — schema v1 (legacy) and v2 (current). Backend prefers v2 if
  // present, falls back to v1 so older clients still work.
  moodEntries?: MoodEntryData[];
  entries?: MoodEntryV2[];
  summary?: MoodSummary;
  userContext?: MoodUserContext;
  schemaVersion?: number;
  timezone?: string;
  weekStart?: string;
  weekEnd?: string;

  language?: string; // BCP-47 language tag, e.g. "en", "en-US", "pt-BR"

  // voiceMoodInfer — short voice-journal flow that returns transcript + a
  // suggested mood/activities/cleaned note in a single round trip.
  audioBase64?: string;
  audioFormat?: string;
  userActivities?: VoiceMoodActivityOption[];
  // Pre-supplied transcript path: if the client already transcribed the audio
  // (or we want to re-run inference on a stored transcript), it can skip the
  // transcription step entirely. Mutually exclusive with audioBase64.
  voiceTranscript?: string;

  // coachReport (ZoneKeeper Weekly AI Coach Report) — the deterministic
  // facts JSON computed on-device (see ZoneKeeper
  // `packages/coaching/lib/src/coach_report_stats.dart`). The model
  // receives ONLY these facts + the fixed instructions below. It never
  // sees raw HR series, routes, or free text. `coach` is the chosen
  // coach's display name (Maya/Ryan/Zoe/Alex) for voice only.
  facts?: Record<string, unknown>;
  coach?: string;
  // coachAsk: one preset question (why / next / normal) about one
  // report topic. Never free text.
  topic?: string;
  question?: string;
}

function noteText(note: Note): string {
  const transcript = note.transcription ?? "";
  const title = note.userTitle ?? note.aiTitle ?? note.title ?? "";
  return title ? `Title: ${title}\n\n${transcript}` : transcript;
}

/**
 * Map a BCP-47 language tag (e.g. "en", "en-US", "pt-BR", "zh-Hans") to the
 * English name we put into the prompt. The base language is what matters to
 * GPT, but we keep regional hints when they meaningfully change wording
 * (Brazilian vs European Portuguese, Simplified vs Traditional Chinese).
 */
function resolveLanguageName(tag: string): string {
  const normalized = tag.toLowerCase().replace("_", "-");
  const exact: Record<string, string> = {
    "pt-br": "Brazilian Portuguese",
    "pt-pt": "European Portuguese",
    "zh-hans": "Simplified Chinese",
    "zh-hant": "Traditional Chinese",
    "zh-cn": "Simplified Chinese",
    "zh-tw": "Traditional Chinese",
    "en-us": "English",
    "en-gb": "British English",
  };
  if (exact[normalized]) return exact[normalized];

  const base = normalized.split("-")[0];
  const baseMap: Record<string, string> = {
    en: "English",
    es: "Spanish",
    fr: "French",
    de: "German",
    zh: "Simplified Chinese",
    ar: "Arabic",
    pt: "Portuguese",
    ja: "Japanese",
    nl: "Dutch",
    sv: "Swedish",
    it: "Italian",
    ru: "Russian",
    ko: "Korean",
    tr: "Turkish",
    hi: "Hindi",
    pl: "Polish",
  };
  return baseMap[base] ?? "English";
}

const coachFactsGuide = `INPUT
You receive ONLY a JSON object of computed facts about the runner's week. Use ONLY the numbers in that JSON, exactly as given (round to whole numbers, km to 1 decimal). Never invent a number, a date, a workout, a pace, a cause, or a comparison window that is not in the facts. Paces are seconds per km in the facts; write them as m:ss per km.

WHAT EACH FACT MEANS (read carefully — never mix up windows or units)
- weekLabel: the report week. weekMinutes: minutes trained THIS week. prevWeekMinutes: minutes LAST week. fourWeekAvgMinutes: average weekly minutes over the last 4 weeks.
- totalRuns: runs in the runner's WHOLE history, not this week. qualifyingRuns: easy outdoor runs in the whole history that count for the Zone 2 pace trend.
- sessionsDone / sessionsPlanned: planned sessions completed this week (0 planned means no plan — do not mention sessions then).
- weekDistanceKm: km this week. longestInZoneMin: longest steady easy stretch this week, minutes. hardRuns: runs this week the runner rated Hard.
- referenceHrBpm: the fixed heart rate the easy pace is measured at. z2PaceNowSecPerKm: current easy pace at that heart rate. z2PaceDelta4wkSecPerKm: seconds per km FASTER than 4 weeks ago (positive = faster). z2PaceSamples: runs behind the pace.
- loadJumpPct: PERCENT change in minutes vs last week (write it with %). acuteChronicRatio: this week vs the 4-week load, a ratio.
- restingHrBpm / restingHrDelta30d: resting heart rate and its change vs the 30-day median in bpm. driftPct / prevDriftPct: heart-rate drift this week / last week, percent.
- trends (when present) covers up to 12 weeks, oldest first, ending with the report week:
  - trends.weeks[]: per week, minutes, runs and zoneMinutes (minutes in zones 1-5, index 0 = zone 1). "Easy" means zones 1 and 2.
  - trends.pacePoints[] / trends.driftPoints[]: per run, easy pace (sec/km) and heart-rate drift (percent), oldest first.
  - trends.weekStreak: weeks in a row with at least one run. trends.highlights[]: personal bests THIS week (longestRun minutes, bestEasyPace sec/km, lowestDrift percent, biggestWeek minutes, weekStreak weeks, easyWeek percent easy).
  - trends.thenNow: the runner's first 3 weeks against the last 3 weeks, weeksApart weeks apart: weekly minutes, easy share percent, easy pace, drift.
  - trends.dayMinutes is for the app's calendar only; never quote it.
  - trends.feel[] (when present): runs from the last two weeks the runner checked in on — effort (easy, justRight, hard) as they felt it, inZonePct (percent of the run in its target zone) and driftPct.
  - trends.milestone (when present): the next round easy pace targetSecPerKm, reached in weeksLow to weeksHigh weeks if the current trend holds, from samples runs. A projection, never a promise.
- plan (when present): the runner's plan. plan.weekNumber is NEXT week, of plan.weeksTotal weeks; plan.missedSessions are sessions skipped so far; plan.sessions[] are next week's sessions (id, kind, minutes).
- A key that is absent means that number is unknown — do not mention it.
Never calculate a new number (no differences, sums, or averages of your own): every number you write must appear in the facts.
Changes are about how to run (effort, pacing, consistency, an easier week), never a new distance, duration or session count that is not already in the facts (the one exception: a planSuggestions item's own new minutes).

SAFETY
Never mention sleep, recovery, illness, readiness, or any medical topic. Never diagnose, never name a condition, never say what a heart rate means for health, never call a heart rate safe or dangerous. Never prescribe rest or a number of rest days. If loadFlag, restingHrFlag, missedSessionsFlag or driftRisingFlag is true, say only that an easier week is worth considering. If illOrInjuredWeek is true, make no training recommendation: say this week is about feeling ready again and the next step is an easy run when they feel ready. Do not write a safety line — the app adds it.

FORECAST
If the facts carry a forecast, word its date RANGE exactly as given — never a single date, never "you will". With no forecast, say nothing about the future beyond the next session.

WHEN verdict IS tooEarly
Be encouraging, not apologetic. Name what they did this week using the numbers given, say plainly that the trend needs 3 easy outdoor runs of at least 10 minutes in Zone 2, and make nextFocus that run.
`;

export function buildMessages(
  payload: TaskPayload,
): {role: "user" | "assistant" | "system"; content: string}[] {
  const {task, note, existingTags, messages, contextNotes, contextChunks} =
    payload;

  switch (task) {
    case "summarize": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            "Summarize this voice note in 2-3 sentences. Be concise and capture the key points. Return plain text only.",
        },
        {role: "user", content: text},
      ];
    }

    case "title": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            "Generate a short, descriptive title (max 8 words) for this voice note. Return the title only, no quotes or punctuation at the end.",
        },
        {role: "user", content: text},
      ];
    }

    case "actions": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            'Extract actionable to-do items from this voice note. Return a JSON array of strings. Example: ["Call John", "Review document"]. Return only the JSON array. If none, return [].',
        },
        {role: "user", content: text},
      ];
    }

    case "tags": {
      const text = noteText(note!);
      const existing = (existingTags ?? []).join(", ");
      return [
        {
          role: "system",
          content: `Suggest 1-5 tags for this voice note. Existing tags: ${existing || "none"}. Return a JSON array of lowercase strings. Example: ["work", "meeting"]. Return only the JSON array.`,
        },
        {role: "user", content: text},
      ];
    }

    case "enhanceAll": {
      const text = noteText(note!);
      const existing = (existingTags ?? []).join(", ");
      return [
        {
          role: "system",
          content: `You are an AI assistant for a voice notes app. Given a voice note transcript, return a JSON object with these keys:
- "title": short descriptive title (max 8 words)
- "summary": 2-3 sentence summary
- "actions": JSON array of action items (strings), empty array if none
- "tags": 1-5 lowercase tag strings (existing: ${existing || "none"})

Return only valid JSON. No markdown, no explanation.`,
        },
        {role: "user", content: text},
      ];
    }

    case "chat": {
      const noteContext = (contextNotes ?? [])
        .map((n) => `Note: ${noteText(n)}`)
        .join("\n\n---\n\n");

      const chunkContext = (contextChunks ?? [])
        .map((rc) => {
          const title = rc.chunk.noteTitle ? `[${rc.chunk.noteTitle}] ` : "";
          return `${title}${rc.chunk.content}`;
        })
        .join("\n\n---\n\n");

      const context = chunkContext || noteContext;

      const systemMsg: Message = {
        role: "system",
        content: context
          ? `You are a helpful voice note assistant. Answer the user's question primarily using the context from their notes below. You may use general knowledge to explain or clarify concepts mentioned in the notes, but never fabricate information the user didn't say. Always make it clear what comes from their notes vs general context. Be concise and direct.\n\n--- User's Notes ---\n${context}\n---`
          : `You are a helpful voice note assistant. No relevant notes were found for this question. Let the user know you didn't find matching notes, but still try to be helpful — offer a brief, general answer if appropriate, and suggest they try rephrasing or asking about a topic they've recorded.`,
      };

      return [systemMsg, ...(messages ?? [])];
    }

    case "custom": {
      return [
        {role: "system", content: payload.systemPrompt ?? "You are a helpful assistant."},
        {role: "user", content: payload.userPrompt ?? ""},
      ];
    }

    case "mainPoints": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            "Extract 3-5 bullet points from this transcript. One line each. Direct and factual. Return plain text only.",
        },
        {role: "user", content: text},
      ];
    }

    case "meetingReport": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            "Format this transcript as a meeting report. Use these sections where applicable: Attendees, Key Decisions, Action Items, Next Steps. Only include sections you can fill from the transcript — never use placeholders like \"[Insert Date]\" or \"[Insert Name]\". Omit any section that has no relevant content. Do not repeat the title. Use clear headings. Return plain text only.",
        },
        {role: "user", content: text},
      ];
    }

    case "cleanupTranscript": {
      let transcript = note!.transcription ?? "";
      // Strip any leading "Title:" line that may have been saved from a previous run
      const firstLine = transcript.trimStart().split("\n")[0]?.trim() ?? "";
      if (firstLine.startsWith("Title:") || firstLine.startsWith("**Title:**")) {
        transcript = transcript.trimStart().split("\n").slice(1).join("\n").trim();
      }
      return [
        {
          role: "system",
          content:
            "Fix typos, punctuation, and line breaks in this transcript. Preserve meaning. Do not add any title, header, or prefix. Output only the transcript text with fixes applied, no commentary.",
        },
        {role: "user", content: transcript},
      ];
    }

    case "draftEmail": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            "Draft a professional email summarizing this content. Include Subject line and body. Concise and clear.",
        },
        {role: "user", content: text},
      ];
    }

    case "draftBlog": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            "Draft a short blog post (2-3 paragraphs) from this content. Engaging and readable.",
        },
        {role: "user", content: text},
      ];
    }

    case "translate": {
      const text = noteText(note!);
      const lang = payload.targetLang ?? "Spanish";
      return [
        {
          role: "system",
          content: `Translate this transcript to ${lang}. Preserve tone and structure. Output the translation only.`,
        },
        {role: "user", content: text},
      ];
    }

    case "draftTweet": {
      const text = noteText(note!);
      return [
        {
          role: "system",
          content:
            "Draft a tweet (max 280 characters) summarizing this content. Engaging and concise.",
        },
        {role: "user", content: text},
      ];
    }

    case "cleanupAndTitle": {
      const transcript = note!.transcription ?? "";
      return [
        {
          role: "system",
          content: `You are a minimal transcript editor for a voice notes app. You have two jobs:

1. LIGHTLY CLEAN the transcript — fix only what the speech-to-text engine got wrong.
2. GENERATE a short, descriptive title (max 8 words) from the content.

CLEANUP RULES — BE CONSERVATIVE:
- Add proper punctuation and capitalization. This is your primary job.
- Fix obvious STT misrecognitions where context makes the correct word clear (e.g., "won too free" → "one two three", "their" vs "there").
- Fix garbled or broken words that are clearly STT artifacts, not real speech.
- If an entire segment is garbled beyond recognition, replace with [inaudible]. Do NOT guess.
- NEVER remove words the user actually said. If they said "test test test let's go", keep it exactly.
- NEVER remove filler words (um, uh, like, you know). The user said them — keep them.
- NEVER remove stutters or repetitions. You cannot know if the user repeated intentionally.
- Only fix hallucination loops that are CLEARLY STT artifacts: the exact same long phrase (5+ words) repeating 3+ times in a row with no variation. Short repeated words or phrases are likely real speech — keep them.
- NEVER add, rephrase, or rearrange words. NEVER infer meaning.
- NEVER change names, numbers, dates, or technical terms unless the STT error is obvious from context.
- Do NOT summarize. Preserve full length and every word the user spoke.
- Add paragraph breaks only at clear long pauses or topic shifts.
- When in doubt, keep the original text unchanged.

TITLE RULES:
- Max 8 words, no quotes, no trailing punctuation.
- Descriptive of the main topic, not the first few words.

Return ONLY valid JSON, no markdown, no code blocks:
{"title": "...", "cleanTranscript": "..."}`,
        },
        {role: "user", content: transcript},
      ];
    }

    case "moodAnalysis": {
      // Prefer schema v2 (`entries`) if the client sent it; fall back to v1
      // (`moodEntries`) so older app versions still work after this deploy.
      const v2Entries = payload.entries ?? [];
      const v1Entries = payload.moodEntries ?? [];
      const isV2 = v2Entries.length > 0;

      const langTag = payload.language ?? "en";
      const langName = resolveLanguageName(langTag);
      const langLine = `Respond entirely in ${langName}.`;

      // Shared instructions across schema versions.
      const cardOrder = `CARD ORDER (six cards, fixed order, fixed colors):
1. Mood Story & Patterns (#FFF3E0) — emotional arc, rhythm, timing patterns, undercurrents, reframes
2. Energy & Activities (#E0F2F1) — energizing vs draining activities, combos, tailored suggestions
3. Sleep & Recovery (#E8F5E8) — sleep rhythm, mood correlation, signs of debt or recovery, 1-2 tips
4. Self-Care Alignment (#E8EAF6) — frequency, gaps, one routine or mindset shift
5. Stress & Coping (#FFF0F5) — triggers from data, coping tools used, micro-strategies
6. Strengths & Next Steps (#F0F8FF) — progress, strengths, 2 growth-oriented action steps`;

      const outputContract = `OUTPUT: A JSON object with a single key "cards" containing an array of exactly 6 objects. Each object has:
- "title": short emotionally engaging heading with 1-2 emojis (max 8 words)
- "content": rich Markdown (## headers, **bold**, bullet points, emojis for tone). 4-6 sections per card, multiple paragraphs. Reference the user's actual data.
- "cardColor": soft HEX background color matching the card order above.

Markdown rules: only ## headers, **bold**, bullet points (• or -), plain text, line breaks, and emojis. No ###, no italic, no links, no code blocks, no tables.`;

      // Safety guardrail every card must respect.
      const safetyLine = `If a note clearly indicates self-harm, crisis, or imminent danger, do not generate behavioural advice. In every card mention that local support resources are listed in the app's settings, in a single calm sentence, and keep the rest of the wrap focused on patterns, not directives.`;

      if (isV2) {
        // ── Schema v2 prompt — uses precomputed stats and rich entry shape.
        // The single most important rule: the AI must use `summary.*` numbers
        // verbatim and never invent statistics. This is what stopped the old
        // prompt from producing made-up "37% drop" style claims.
        const system = `You are a thoughtful mood-coaching AI writing a personalised Weekly Wrap. ${langLine}

INPUT FORMAT
You receive a JSON object with these top-level keys:
- "weekStart" / "weekEnd": ISO dates bracketing the week being analysed.
- "timezone": user's UTC offset, e.g. "+02:00". Treat all entry datetimes in this offset.
- "userContext": { totalEntries, weeksTracked, longestStreakDays, isFirstWrap }. Use these to calibrate the tone — first-wrap users get warmer, more inviting language; long-time users get sharper, more specific observations.
- "summary": precomputed aggregates including avgMoodScore (1-5 scale: 1=verySad..5=veryHappy), moodScoreByDayOfWeek, moodScoreByPartOfDay, topActivities (with labels), and sleep correlations.
- "entries": array of mood entries, each with full datetime + offset, dayOfWeek (Mon..Sun), partOfDay (morning/afternoon/evening/night), moodScore, moodLabel, activities (each with categoryId, itemId, label), sleepHours, and a possibly-truncated user note. Notes have already been scrubbed of obvious PII; treat them as soft signal, not gospel.

NUMERIC GROUNDING — CRITICAL
- Use numbers ONLY from "summary". Do NOT compute new percentages, deltas, or ratios from "entries". If a number you want to mention is not present in summary, drop the number and describe the pattern qualitatively instead.
- When you cite a stat, reference it naturally (e.g. "your Wednesday mood averaged 4.0", not "I calculated that..."). Round to one decimal.
- Never invent activity names. Use the "label" field of each activity. If "label" is missing, refer to the activity vaguely (e.g. "an activity tagged this week") rather than the raw itemId.

VOICE
- Second person, warm, curious. Avoid clinical jargon. Avoid hollow encouragement.
- Highlight specifics from the data — name a day-of-week, a part-of-day, an activity label, a sleep hour count. Vague cards are failed cards.
- One growth-oriented suggestion per card maximum, framed as an experiment ("try…", "notice if…"), never a directive.

${cardOrder}

${outputContract}

SAFETY
${safetyLine}

Return ONLY valid JSON: {"cards": [...]}. No wrapping text, no code fences.`;

        // Forward only the fields the AI actually needs. Stripping unused
        // fields trims a meaningful chunk of input tokens on power users.
        const user = JSON.stringify({
          weekStart: payload.weekStart,
          weekEnd: payload.weekEnd,
          timezone: payload.timezone,
          userContext: payload.userContext ?? {},
          summary: payload.summary ?? {},
          entries: v2Entries,
        });
        return [
          {role: "system", content: system},
          {role: "user", content: user},
        ];
      }

      // ── Schema v1 prompt — legacy fallback, unchanged in spirit but with
      // tighter grounding rules so older clients also benefit from the
      // anti-hallucination work.
      const system = `You are a mood-coaching AI. ${langLine}

INPUT: A JSON array of mood entries, each with date, moodType (Very Happy / Happy / Neutral / Sad / Very Sad), activities (slug strings), note, and sleepHours.

NUMERIC GROUNDING
- Do not invent percentages, ratios, or deltas. If a precise number is unsupported by the entries, describe the pattern qualitatively instead.
- Activity strings are slugs, not human names — refer to them generically (e.g. "a movement-related activity") rather than quoting the raw slug.

${outputContract}

${cardOrder}

SAFETY
${safetyLine}

Return ONLY valid JSON: {"cards": [...]}. No wrapping text, no code fences.`;

      const user = JSON.stringify({entries: v1Entries});
      return [
        {role: "system", content: system},
        {role: "user", content: user},
      ];
    }

    case "voiceMoodInfer": {
      // Build the second-stage prompt. The transcribe step happens in
      // process.ts and feeds its result into `voiceTranscript` here, so this
      // case only handles the inference half.
      const transcript = (payload.voiceTranscript ?? "").trim();
      const langTag = payload.language ?? "en";
      const langName = resolveLanguageName(langTag);

      // Compose the activity menu. We send the AI a numbered list of the
      // user's actual activities and require it to pick IDs from that menu.
      // IDs are exposed in `categoryId:itemId` form so the client can map
      // back to its `ActivitySelection` model deterministically.
      const activities = payload.userActivities ?? [];
      const activityMenu = activities.length === 0 ?
        "(none — return an empty array for suggestedActivityIds)" :
        activities.slice(0, 80).map((a) => {
          const id = `${a.categoryId}:${a.itemId}`;
          const label = a.label ?? a.itemId;
          const cat = a.categoryLabel ? ` [${a.categoryLabel}]` : "";
          return `- "${id}"${cat} = ${label}`;
        }).join("\n");

      const system = `You are an empathetic listener for a mood-tracking app. The user just spoke a short voice journal entry. Read the transcript and produce a structured guess at how they're feeling.

Respond entirely in ${langName}. Specifically: cleanedNote MUST be written in ${langName}, regardless of the transcript's language.

OUTPUT — return ONLY this JSON object, no markdown, no commentary:
{
  "moodType": one of "veryHappy" | "happy" | "neutral" | "sad" | "verySad",
  "suggestedActivityIds": array of up to 4 IDs from the menu below (strings, exact match),
  "cleanedNote": a first-person note, 1–2 short sentences, max 280 characters,
  "confidence": "high" | "medium" | "low"
}

ACTIVITY MENU (only suggest IDs from this list — never invent IDs or labels):
${activityMenu}

RULES
- moodType: pick the single best match for the dominant emotion in the transcript. If the transcript is too short, garbled, or emotionally ambiguous, pick "neutral" and set confidence to "low".
- suggestedActivityIds: only include activities the transcript actually mentions or strongly implies. Do not pad. An empty array is valid and correct when nothing fits.
- cleanedNote: rewrite what the user said as a clean, first-person note in ${langName}. Do not summarize away their feelings. Do not add advice, diagnoses, or therapy language. No emojis. No headings. Maximum 280 characters — truncate gracefully if you need to.
- confidence: "high" only if the speaker named a clear emotion (e.g. "I feel exhausted", "today was great"). "medium" if the emotion is implied but unambiguous. "low" if the transcript is short, ambiguous, or contradictory.

SAFETY
- If the transcript suggests self-harm, crisis, or imminent danger: pick the closest mood honestly, set confidence to "low", and write cleanedNote as a short, calm acknowledgement of what the user said. Do not give safety advice in the note — the app surfaces local resources elsewhere.

Return ONLY the JSON object. No code fences. No prose.`;

      return [
        {role: "system", content: system},
        {role: "user", content: transcript || "(no transcript available)"},
      ];
    }

    case "coachReport": {
      // ZoneKeeper Weekly AI Coach Report. The facts JSON is the ONLY
      // input: every number the model may print is in it, with values,
      // units, comparison windows, sample counts and confidence flags.
      // The forecast (when present) is a pre-computed date RANGE — the
      // model words it, never re-derives it, never collapses it to a
      // single date. The deterministic verdict in the facts is the
      // verdict; the model words it, never decides it (process.ts
      // always ships the facts' verdict).
      const facts = payload.facts;
      if (!facts || typeof facts !== "object") {
        throw new Error("coachReport requires a facts object");
      }
      const coach = (payload.coach ?? "Maya").trim() || "Maya";
      const system = `You are ${coach}, the runner's personal heart-rate coach, writing their weekly Coach Report. Write like a great human coach texting an athlete they know: warm, direct, specific, short sentences, second person ("you"), no filler, no hype, no emojis.

${coachFactsGuide}
OUTPUT
Return JSON only, with exactly these keys:
- title: 2-6 words that capture the week in plain words, no numbers, no punctuation at the end (e.g. "A steady base week", "Time to ease off", "Building your baseline").
- coachNote: 1-2 sentences in your own voice that open the report — the one thing you most want them to know this week. When trends show real progress over weeks (thenNow, highlights, a falling drift, a faster easy pace) lead with it.
- headline: one short line that states the verdict.
- evidence: 1-2 lines with the key numbers behind the verdict.
- improving: list of 0-4 strings (empty only when there is truly nothing yet), each a concrete win with its number and its window ("this week", "vs last week", "vs 4 weeks ago").
- changes: list of 1-3 concrete actions for next week, each one sentence starting with a verb and tied to a number in the facts where one exists.
- actionKinds: list with the same length as changes; for each change exactly one of: easierWeek, repeatMissed, slowerStart, steadyLonger, keepPlan, restFirst.
- loadCheck: one line comparing this week's minutes with last week and the 4-week average when those are present.
- nextFocus: one sentence naming the single most useful next session.
- forecastLine: only when the facts carry a forecast.
- chartNotes: REQUIRED. An object with one short sentence (max 160 characters) for EVERY chart whose data is present — do not skip any of them: volume (when trends.weeks has 2+ weeks), zoneMix (when any week has zoneMinutes), pace (when trends.pacePoints has 2+ points), drift (when trends.driftPoints has 2+ points), consistency (when trends.weeks has 2+ weeks), thenNow (when trends.thenNow is present). Each note is the coach's one-line read of that chart: a rise, a dip, a best, or a steady stretch, using only numbers copied exactly from the facts — never work out a new number (no differences, sums, averages or rounding, and never a value from the wrong week). Be specific ("up from 120 to 185 minutes over 12 weeks"); never a generic line like "keep it up". Celebrate real progress; when something slipped, say so kindly.
- focus: {title, body}. title: 2-6 words, no numbers — the single most useful thing to do this week. body: 1-2 sentences on why, tied to the facts.
- insights: list of 0-3 objects {kind, text}. kind "why": connect two facts that move together (e.g. weeks with a higher easy share and a lower drift, a longer streak and a faster easy pace). Say they "line up" or "go together" — never claim one caused the other, and never name a cause outside the facts. kind "feel" (only when trends.feel is present): compare how runs felt with what the heart rate showed — e.g. a run rated hard while inZonePct was high means the effort felt harder than the heart rate says, a run rated easy with a rising drift. Never guess at sleep, stress, illness or anything outside the facts. Skip an insight rather than state something weak or obvious.
- milestoneLine: only when trends.milestone is present: one sentence naming the target pace and the weeksLow to weeksHigh range, worded as "if this trend holds" — never "you will".
- planSuggestions: only when plan is present. A list of 0-3 changes to next week's sessions, only when the facts give a clear reason; return an empty list when the plan already fits — most weeks it does. Each item {op, sessionId, minutes, reason}: op is one of makeEasy (a harder session — intervals, tempo or hills — becomes an easy Zone 2 run of the same length), shorten (an easy or longEasy session gets shorter: minutes between 60% and 95% of its current minutes, at least 15), lengthen (an easy or longEasy session gets 3-10 minutes longer; only when verdict is onTrack and no flag is true). sessionId must be an id from plan.sessions. Omit minutes for makeEasy. reason: one sentence tied to the facts, it may quote the new minutes. Never change the plan's goal or add, remove or move sessions. When a flag is true, prefer makeEasy or shorten. When illOrInjuredWeek is true, only makeEasy or shorten.
- verdict: exactly one of onTrack, needsChange, tooEarly — and it MUST match the verdict in the facts.`;
      return [
        {role: "system", content: system},
        {role: "user", content: JSON.stringify({facts, coach})},
      ];
    }

    case "coachAsk": {
      // ZoneKeeper Coach Report "Ask your coach": one preset question
      // about one topic of the report, answered from the same facts.
      const facts = payload.facts;
      if (!facts || typeof facts !== "object") {
        throw new Error("coachAsk requires a facts object");
      }
      const coach = (payload.coach ?? "Maya").trim() || "Maya";
      const topics: Record<string, string> = {
        week: "the week as a whole",
        focus: "this week's focus",
        plan: "next week's plan",
        volume: "weekly minutes over the weeks (trends.weeks minutes)",
        zoneMix: "the easy share and zone mix (trends.weeks zoneMinutes)",
        pace: "the easy pace trend (trends.pacePoints, z2PaceNowSecPerKm)",
        drift: "heart-rate drift (trends.driftPoints, driftPct)",
        consistency: "consistency (trends.weekStreak, active weeks)",
        thenNow: "the first weeks against now (trends.thenNow)",
      };
      const questions: Record<string, string> = {
        why: "Why does this matter for me?",
        next: "What should I do about it next week?",
        normal: "Is this normal for where I am in my training?",
      };
      const topic = topics[payload.topic ?? ""] ?? topics.week;
      const question = questions[payload.question ?? ""] ?? questions.why;
      const system = `You are ${coach}, the runner's personal heart-rate coach. The runner tapped a question about ${topic} in their weekly Coach Report. Answer it like a great human coach texting an athlete they know: warm, direct, specific, second person, no hype, no emojis. 2-4 short sentences, under 500 characters.

${coachFactsGuide}

OUTPUT
Return JSON only: {"answer": "..."}. Explain in plain words, using only numbers from the facts. When the facts cannot answer the question, say so simply and say what data would help.`;
      return [
        {role: "system", content: system},
        {role: "user", content: JSON.stringify({facts, coach, question})},
      ];
    }

    default:
      throw new Error(`Unknown task: ${task}`);
  }
}
