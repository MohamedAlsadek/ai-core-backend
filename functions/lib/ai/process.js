"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.processAi = void 0;
exports.firestoreReachable = firestoreReachable;
const functions = __importStar(require("firebase-functions/v2"));
const admin = __importStar(require("firebase-admin"));
const openai_1 = __importDefault(require("openai"));
const params_1 = require("firebase-functions/params");
const prompts_1 = require("./prompts");
const tracker_1 = require("../usage/tracker");
const auth_1 = require("../auth");
const rate_limiter_1 = require("../rate-limiter");
const openaiKey = (0, params_1.defineSecret)("OPENAI_API_KEY");
// ── Model lockdown ───────────────────────────────────────────────────────────
// These are the ONLY models this backend will ever call. Model selection is
// 100% server-controlled — never read from the request body. To change a model
// you must edit and redeploy this file. Do not refactor this to read from
// `body`, environment variables, or anything client-influenced.
const MODELS = Object.freeze({
    chat: "gpt-4o-mini",
    embed: "text-embedding-3-small",
    // All STT in this service uses gpt-4o-mini-transcribe (the `transcribe` task
    // and the voiceMoodInfer pipeline). Server-controlled; never from the client.
    transcribe: "gpt-4o-mini-transcribe",
});
const MODEL = MODELS.chat;
const EMBED_MODEL = MODELS.embed;
const TRANSCRIBE_MODEL = MODELS.transcribe;
/** Long transcript cleanup must return nearly full input length; default 512 truncates. */
function maxCompletionTokens(task) {
    switch (task) {
        case "chat":
            return 1024;
        case "custom":
            // Fitness100 sends a full workout or weekly report through this
            // task. 512 cuts the JSON off.
            return 2048;
        case "cleanupTranscript":
        case "cleanupAndTitle":
            return 16384;
        case "moodAnalysis":
            return 4096;
        case "voiceMoodInfer":
            // Output is a small JSON object with a 280-char note; 600 is plenty
            // of headroom even with multi-byte characters.
            return 600;
        case "coachAsk":
            return 400;
        case "coachReport":
            // A weekly report with title, coach note, tagged actions and
            // chart notes is ~1100 output tokens; 2000 is headroom without
            // room for a rambling rewrite. Focus, insights and plan
            // suggestions add ~500.
            return 2600;
        default:
            return 512;
    }
}
// Tasks that return a JSON object (enhanceAll). actions/tags return arrays — must use plain text.
const JSON_TASKS = new Set(["enhanceAll", "cleanupAndTitle", "moodAnalysis", "voiceMoodInfer", "coachReport", "coachAsk"]);
// ── coachReport contract (ZoneKeeper Weekly AI Coach Report) ───────────────
// The facts JSON is versioned and bounded: a few hundred tokens of computed
// aggregates, never raw series, routes, or free text. The server validates
// the shape at the boundary and the verdict + output shape after generation;
// the client re-checks every number on-device before showing it.
const COACH_REPORT_FACTS_VERSION = "1";
const MAX_FACTS_CHARS = 8192;
const COACH_REPORT_VERDICTS = new Set(["onTrack", "needsChange", "tooEarly"]);
const COACH_REPORT_ACTION_KINDS = new Set([
    "easierWeek", "repeatMissed", "slowerStart", "steadyLonger", "keepPlan", "restFirst",
]);
const COACH_REPORT_CHART_KEYS = new Set([
    "volume", "zoneMix", "pace", "drift", "consistency", "thenNow",
]);
// Facts-schema allow-list (review round 1, m4): the facts object is
// exactly CoachReportFacts.toJson() v1 — no extra keys, no per-field
// type surprises. The client only ever sends these keys; anything
// else is rejected at the boundary so extra fields can't ride into
// the prompt via JSON.stringify({facts, coach}). A future facts
// version adds its keys here alongside the version bump.
const COACH_REPORT_FACTS_SHAPE = {
    version: "string",
    weekStartMs: "number",
    weekLabel: "string",
    qualifyingRuns: "number",
    totalRuns: "number",
    runsSinceMs: "number",
    sessionsDone: "number",
    sessionsPlanned: "number",
    weekMinutes: "number",
    prevWeekMinutes: "number",
    fourWeekAvgMinutes: "number",
    verdict: "string",
    referenceHrBpm: "number",
    z2PaceNowSecPerKm: "number",
    z2PaceDelta4wkSecPerKm: "number",
    z2PaceSamples: "number",
    weekDistanceKm: "number",
    restingHrBpm: "number",
    restingHrDelta30d: "number",
    driftPct: "number",
    prevDriftPct: "number",
    loadJumpPct: "number",
    acuteChronicRatio: "number",
    loadFlag: "boolean",
    restingHrFlag: "boolean",
    missedSessionsFlag: "boolean",
    driftRisingFlag: "boolean",
    illOrInjuredWeek: "boolean",
    streakPauseActive: "boolean",
    longestInZoneMin: "number",
    hardRuns: "number",
    forecast: "forecast",
    goalLabel: "string",
    targetPaceSecPerKm: "number",
    trends: "trends",
    plan: "plan",
};
const COACH_REPORT_PLAN_KINDS = new Set(["easy", "longEasy", "strides", "intervals", "tempo", "hills"]);
const COACH_REPORT_PLAN_OPS = new Set(["makeEasy", "shorten", "lengthen"]);
const COACH_REPORT_EFFORTS = new Set(["easy", "justRight", "hard"]);
const COACH_ASK_TOPICS = new Set([
    "week", "focus", "plan", "volume", "zoneMix", "pace", "drift", "consistency", "thenNow",
]);
const COACH_ASK_QUESTIONS = new Set(["why", "next", "normal"]);
const COACH_REPORT_FACTS_REQUIRED = [
    "version", "weekStartMs", "weekLabel", "qualifyingRuns", "totalRuns",
    "runsSinceMs", "sessionsDone", "sessionsPlanned", "weekMinutes",
    "prevWeekMinutes", "fourWeekAvgMinutes", "verdict", "loadFlag",
    "restingHrFlag", "missedSessionsFlag", "driftRisingFlag",
    "illOrInjuredWeek", "streakPauseActive", "hardRuns",
];
const COACH_REPORT_FORECAST_SHAPE = {
    earliestMs: "number",
    latestMs: "number",
    sampleRuns: "number",
    confidence: "string",
    targetPaceSecPerKm: "number",
};
const COACH_REPORT_HIGHLIGHT_KINDS = new Set([
    "longestRun", "bestEasyPace", "lowestDrift", "biggestWeek", "weekStreak", "easyWeek",
]);
const COACH_REPORT_THEN_NOW_KEYS = new Set([
    "weeksApart", "thenWeeklyMinutes", "nowWeeklyMinutes", "thenEasyPct", "nowEasyPct",
    "thenPaceSecPerKm", "nowPaceSecPerKm", "thenDriftPct", "nowDriftPct",
]);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
function isPlainObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
}
/** Exact-shape check of facts.trends (CoachReportTrends.toJson, narrator view). */
function coachReportTrendsError(value) {
    if (!isPlainObject(value))
        return "coachReport facts.trends must be an object";
    const allowed = new Set([
        "weeks", "pacePoints", "driftPoints", "weekStreak", "highlights", "thenNow", "feel", "milestone",
    ]);
    for (const key of Object.keys(value)) {
        if (!allowed.has(key))
            return `coachReport facts.trends has unknown key: ${key}`;
    }
    const weeks = value["weeks"];
    if (!Array.isArray(weeks) || weeks.length > 12)
        return "coachReport facts.trends.weeks invalid";
    for (const w of weeks) {
        if (!isPlainObject(w) || Object.keys(w).length !== 4 || !isNum(w["weekStartMs"]) ||
            !isNum(w["minutes"]) || !isNum(w["runs"]) || !Array.isArray(w["zoneMinutes"]) ||
            w["zoneMinutes"].length !== 5 || !w["zoneMinutes"].every(isNum)) {
            return "coachReport facts.trends.weeks invalid";
        }
    }
    for (const key of ["pacePoints", "driftPoints"]) {
        const pts = value[key];
        if (!Array.isArray(pts) || pts.length > 60)
            return `coachReport facts.trends.${key} invalid`;
        for (const pt of pts) {
            if (!isPlainObject(pt) || Object.keys(pt).length !== 2 || !isNum(pt["atMs"]) || !isNum(pt["value"])) {
                return `coachReport facts.trends.${key} invalid`;
            }
        }
    }
    if (!isNum(value["weekStreak"]))
        return "coachReport facts.trends.weekStreak invalid";
    const highlights = value["highlights"];
    if (!Array.isArray(highlights) || highlights.length > 6)
        return "coachReport facts.trends.highlights invalid";
    for (const h of highlights) {
        if (!isPlainObject(h) || Object.keys(h).length !== 2 || typeof h["kind"] !== "string" ||
            !COACH_REPORT_HIGHLIGHT_KINDS.has(h["kind"]) || !isNum(h["value"])) {
            return "coachReport facts.trends.highlights invalid";
        }
    }
    const thenNow = value["thenNow"];
    if (thenNow !== undefined) {
        if (!isPlainObject(thenNow))
            return "coachReport facts.trends.thenNow invalid";
        for (const [k, v] of Object.entries(thenNow)) {
            if (!COACH_REPORT_THEN_NOW_KEYS.has(k) || !isNum(v))
                return "coachReport facts.trends.thenNow invalid";
        }
    }
    const feel = value["feel"];
    if (feel !== undefined) {
        if (!Array.isArray(feel) || feel.length > 10)
            return "coachReport facts.trends.feel invalid";
        for (const f of feel) {
            if (!isPlainObject(f) || !isNum(f["atMs"]) || typeof f["effort"] !== "string" ||
                !COACH_REPORT_EFFORTS.has(f["effort"])) {
                return "coachReport facts.trends.feel invalid";
            }
            for (const [k, v] of Object.entries(f)) {
                if (k === "atMs" || k === "effort")
                    continue;
                if ((k !== "inZonePct" && k !== "driftPct") || !isNum(v))
                    return "coachReport facts.trends.feel invalid";
            }
        }
    }
    const milestone = value["milestone"];
    if (milestone !== undefined) {
        const keys = ["targetSecPerKm", "weeksLow", "weeksHigh", "samples"];
        if (!isPlainObject(milestone) || Object.keys(milestone).length !== keys.length ||
            !keys.every((k) => isNum(milestone[k]))) {
            return "coachReport facts.trends.milestone invalid";
        }
    }
    return null;
}
/** Exact-shape check of facts.plan (CoachReportPlanFacts.toJson). */
function coachReportPlanError(value) {
    if (!isPlainObject(value))
        return "coachReport facts.plan must be an object";
    const keys = ["weekNumber", "weeksTotal", "missedSessions", "sessions"];
    if (Object.keys(value).length !== keys.length || !keys.every((k) => k in value)) {
        return "coachReport facts.plan invalid";
    }
    if (!isNum(value["weekNumber"]) || !isNum(value["weeksTotal"]) || !isNum(value["missedSessions"])) {
        return "coachReport facts.plan invalid";
    }
    const sessions = value["sessions"];
    if (!Array.isArray(sessions) || sessions.length > 7)
        return "coachReport facts.plan.sessions invalid";
    for (const sn of sessions) {
        if (!isPlainObject(sn) || Object.keys(sn).length !== 3 || typeof sn["id"] !== "string" ||
            sn["id"].length > 24 || typeof sn["kind"] !== "string" || !COACH_REPORT_PLAN_KINDS.has(sn["kind"]) ||
            !isNum(sn["minutes"])) {
            return "coachReport facts.plan.sessions invalid";
        }
    }
    return null;
}
/** First schema violation in a coachReport facts object, or null when it matches v1 exactly. */
function coachReportFactsError(facts) {
    if (!facts || typeof facts !== "object" || Array.isArray(facts)) {
        return "coachReport requires a facts object";
    }
    const record = facts;
    for (const key of Object.keys(record)) {
        const expected = COACH_REPORT_FACTS_SHAPE[key];
        if (expected === undefined)
            return `coachReport facts has unknown key: ${key}`;
        const value = record[key];
        if (expected === "forecast") {
            if (!value || typeof value !== "object" || Array.isArray(value)) {
                return "coachReport facts.forecast must be an object";
            }
            const forecast = value;
            for (const fkey of Object.keys(forecast)) {
                const fExpected = COACH_REPORT_FORECAST_SHAPE[fkey];
                if (fExpected === undefined)
                    return `coachReport facts.forecast has unknown key: ${fkey}`;
                if (typeof forecast[fkey] !== fExpected)
                    return `coachReport facts.forecast.${fkey} must be a ${fExpected}`;
            }
            for (const fkey of Object.keys(COACH_REPORT_FORECAST_SHAPE)) {
                if (!(fkey in forecast))
                    return `coachReport facts.forecast missing key: ${fkey}`;
            }
        }
        else if (expected === "trends") {
            const trendsError = coachReportTrendsError(value);
            if (trendsError !== null)
                return trendsError;
        }
        else if (expected === "plan") {
            const planError = coachReportPlanError(value);
            if (planError !== null)
                return planError;
        }
        else if (typeof value !== expected) {
            return `coachReport facts.${key} must be a ${expected}`;
        }
    }
    for (const key of COACH_REPORT_FACTS_REQUIRED) {
        if (!(key in record))
            return `coachReport facts missing key: ${key}`;
    }
    return null;
}
/** Strip leading "Title:" or "**Title:**" line from cleanup transcript output. */
function stripLeadingTitle(text) {
    var _a, _b;
    const trimmed = text.trimStart();
    const firstLine = (_b = (_a = trimmed.split("\n")[0]) === null || _a === void 0 ? void 0 : _a.trim()) !== null && _b !== void 0 ? _b : "";
    if (firstLine.startsWith("Title:") || firstLine.startsWith("**Title:**")) {
        return trimmed.split("\n").slice(1).join("\n").trim();
    }
    return text.trim();
}
/** Extract JSON array from raw text (handles markdown code blocks or extra text). */
function extractJsonArray(raw) {
    const trimmed = raw.trim();
    const start = trimmed.indexOf("[");
    const end = trimmed.lastIndexOf("]");
    if (start === -1 || end === -1 || end <= start)
        return [];
    const slice = trimmed.substring(start, end + 1);
    try {
        const parsed = JSON.parse(slice);
        return Array.isArray(parsed) ? parsed.map(String) : [];
    }
    catch (_a) {
        return [];
    }
}
/**
 * Validate + sanitize a coachReport model response against the facts it
 * was asked to narrate. Returns the allowlisted sections object, or null
 * when the output breaks the contract (bad JSON, missing/extra sections,
 * facts with no valid verdict (the facts' verdict always ships), a
 * forecast line with no forecast in the facts, or an over-long field).
 * A null here is a 502 to the client, which falls back to its on-device
 * template rendering — never a half-valid report.
 */
function sanitizeCoachReport(raw, body) {
    var _a, _b;
    const facts = ((_a = body.facts) !== null && _a !== void 0 ? _a : {});
    const expectedVerdict = facts["verdict"];
    const hasForecast = typeof facts["forecast"] === "object" && facts["forecast"] !== null;
    let parsed;
    try {
        const trimmed = raw.trim();
        const start = trimmed.indexOf("{");
        const end = trimmed.lastIndexOf("}");
        if (start === -1 || end === -1 || end <= start)
            return null;
        parsed = JSON.parse(trimmed.substring(start, end + 1));
    }
    catch (_c) {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return null;
    }
    const p = parsed;
    const cleanStr = (v, max) => {
        if (typeof v !== "string")
            return null;
        const s = v.trim();
        if (s.length === 0 || s.length > max)
            return null;
        return s;
    };
    const cleanList = (v, maxItems, maxLen) => {
        if (!Array.isArray(v) || v.length === 0 || v.length > maxItems)
            return null;
        const out = [];
        for (const item of v) {
            const s = cleanStr(item, maxLen);
            if (s === null)
                return null;
            out.push(s);
        }
        return out;
    };
    const reject = (reason) => {
        functions.logger.warn("[processAi] coachReport rejected", { reason });
        return null;
    };
    const headline = cleanStr(p["headline"], 280);
    const evidence = cleanStr(p["evidence"], 560);
    const loadCheck = cleanStr(p["loadCheck"], 560);
    const nextFocus = cleanStr(p["nextFocus"], 560);
    // An early week can honestly have nothing improving yet.
    const improving = Array.isArray(p["improving"]) && p["improving"].length === 0 ?
        [] :
        cleanList(p["improving"], 6, 280);
    const changes = cleanList(p["changes"], 3, 280);
    if (headline === null)
        return reject("headline");
    if (evidence === null)
        return reject("evidence");
    if (loadCheck === null)
        return reject("loadCheck");
    if (nextFocus === null)
        return reject("nextFocus");
    if (improving === null)
        return reject("improving");
    if (changes === null)
        return reject("changes");
    // The verdict is decided by the facts, never by the model, so the
    // facts' verdict is what ships whatever the model echoed.
    if (typeof expectedVerdict !== "string" || !COACH_REPORT_VERDICTS.has(expectedVerdict)) {
        return reject("verdict");
    }
    const verdict = expectedVerdict;
    // A forecast line is only legal with a forecast in the facts. An
    // empty or unsupported one is dropped, never published.
    const forecastRaw = p["forecastLine"];
    const forecastLine = hasForecast ? (_b = cleanStr(forecastRaw, 280)) !== null && _b !== void 0 ? _b : undefined : undefined;
    // Optional presentation fields. A bad optional field is dropped, never
    // fatal: the client has a template for each.
    let title = cleanStr(p["title"], 60);
    if (title !== null && /\d/.test(title))
        title = null;
    const coachNote = cleanStr(p["coachNote"], 320);
    let actionKinds = null;
    const kindsRaw = p["actionKinds"];
    if (Array.isArray(kindsRaw) && kindsRaw.length === changes.length &&
        kindsRaw.every((k) => typeof k === "string" && COACH_REPORT_ACTION_KINDS.has(k))) {
        actionKinds = kindsRaw;
    }
    if (facts["illOrInjuredWeek"] === true && actionKinds !== null &&
        actionKinds.some((k) => k !== "restFirst" && k !== "keepPlan")) {
        actionKinds = null;
    }
    const chartNotes = {};
    const notesRaw = p["chartNotes"];
    if (notesRaw && typeof notesRaw === "object" && !Array.isArray(notesRaw)) {
        for (const [key, value] of Object.entries(notesRaw)) {
            if (!COACH_REPORT_CHART_KEYS.has(key))
                continue;
            const note = cleanStr(value, 200);
            if (note !== null)
                chartNotes[key] = note;
        }
    }
    let focus = null;
    const focusRaw = p["focus"];
    if (isPlainObject(focusRaw)) {
        const fTitle = cleanStr(focusRaw["title"], 50);
        const fBody = cleanStr(focusRaw["body"], 240);
        if (fTitle !== null && fBody !== null && !/\d/.test(fTitle))
            focus = { title: fTitle, body: fBody };
    }
    const insights = [];
    const insightsRaw = p["insights"];
    if (Array.isArray(insightsRaw)) {
        for (const item of insightsRaw.slice(0, 3)) {
            if (!isPlainObject(item))
                continue;
            const kind = item["kind"];
            const text = cleanStr(item["text"], 260);
            if ((kind === "why" || kind === "feel") && text !== null)
                insights.push({ kind, text });
        }
    }
    const hasMilestone = isPlainObject(facts["trends"]) &&
        isPlainObject(facts["trends"]["milestone"]);
    const milestoneLine = hasMilestone ? cleanStr(p["milestoneLine"], 240) : null;
    // Plan suggestions: shape only here; the app re-checks each one
    // against the plan rules before the runner sees it.
    const planSuggestions = [];
    const plan = facts["plan"];
    const planIds = new Set();
    if (isPlainObject(plan) && Array.isArray(plan["sessions"])) {
        for (const sn of plan["sessions"]) {
            if (isPlainObject(sn) && typeof sn["id"] === "string")
                planIds.add(sn["id"]);
        }
    }
    const suggestionsRaw = p["planSuggestions"];
    if (planIds.size > 0 && Array.isArray(suggestionsRaw)) {
        for (const item of suggestionsRaw.slice(0, 3)) {
            if (!isPlainObject(item))
                continue;
            const op = item["op"];
            const sessionId = item["sessionId"];
            const reason = cleanStr(item["reason"], 240);
            if (typeof op !== "string" || !COACH_REPORT_PLAN_OPS.has(op))
                continue;
            if (typeof sessionId !== "string" || !planIds.has(sessionId) || reason === null)
                continue;
            const minutes = item["minutes"];
            if (op !== "makeEasy" && !(isNum(minutes) && Number.isInteger(minutes)))
                continue;
            planSuggestions.push(Object.assign({ op, sessionId, reason }, (op !== "makeEasy" ? { minutes } : {})));
        }
    }
    return Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign(Object.assign({ headline,
        evidence,
        improving,
        changes,
        loadCheck,
        nextFocus }, (Object.keys(chartNotes).length > 0 ? { chartNotes } : {})), (focus !== null ? { focus } : {})), (insights.length > 0 ? { insights } : {})), (milestoneLine !== null ? { milestoneLine } : {})), (planSuggestions.length > 0 ? { planSuggestions } : {})), (forecastLine !== undefined ? { forecastLine } : {})), (title !== null ? { title } : {})), (coachNote !== null ? { coachNote } : {})), (actionKinds !== null ? { actionKinds } : {})), { verdict });
}
const MAX_AUDIO_BYTES = 25 * 1024 * 1024; // max upload for `transcribe` task
// Tasks that don't go through the chat completions path
const NON_CHAT_TASKS = new Set(["embed", "transcribe"]);
// Explicit allowlist of every task this backend will accept. Anything else is
// rejected at the request boundary so a client can't probe for hidden tasks
// or force a code path that bypasses model lockdown.
const ALLOWED_TASKS = new Set([
    "summarize", "title", "actions", "tags", "chat", "enhanceAll", "custom",
    "embed", "transcribe", "mainPoints", "meetingReport", "cleanupTranscript",
    "draftEmail", "draftBlog", "translate", "draftTweet", "cleanupAndTitle",
    "moodAnalysis", "voiceMoodInfer", "coachReport", "coachAsk",
]);
// Fields a client is NEVER allowed to set. Stripped before any downstream
// code reads from the body so a future refactor can't accidentally honor
// them. Keeps model selection, token caps, etc. server-controlled.
const FORBIDDEN_BODY_FIELDS = [
    "model", "modelId", "modelName", "engine",
    "temperature", "max_tokens", "maxTokens", "top_p", "topP",
    "response_format", "responseFormat",
];
// Allowed app IDs — add new apps here when onboarding them
const ALLOWED_APP_IDS = new Set([
    "voicenote",
    "fitness",
    "journal",
    "moodtracker",
    "zonekeeper",
    "default",
]);
exports.processAi = functions.https.onRequest({
    secrets: [openaiKey],
    // Long transcript cleanup + 16k completion can exceed 60s
    timeoutSeconds: 300,
    memory: "512MiB",
    cors: true,
    invoker: "public",
}, async (req, res) => {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m, _o, _p, _q, _r, _s, _t, _u, _v, _w, _x, _y, _z, _0, _1, _2, _3, _4, _5, _6, _7, _8, _9, _10;
    // ── Method ─────────────────────────────────────────────────────────────
    if (req.method !== "POST") {
        res.status(405).json({ error: "Method not allowed" });
        return;
    }
    // ── Parse body ──────────────────────────────────────────────────────────
    let body;
    try {
        body =
            typeof req.body === "string" ? JSON.parse(req.body) : (_a = req.body) !== null && _a !== void 0 ? _a : {};
    }
    catch (_11) {
        res.status(400).json({ error: "Invalid JSON body" });
        return;
    }
    // Defensive: drop any client-supplied field that could influence model
    // selection or generation params. Model lockdown is enforced here too,
    // not just by the absence of these fields in TaskPayload.
    const bodyAsRecord = body;
    for (const f of FORBIDDEN_BODY_FIELDS) {
        if (f in bodyAsRecord)
            delete bodyAsRecord[f];
    }
    const { task, appId = "default" } = body;
    if (!task) {
        res.status(400).json({ error: "Missing required field: task" });
        return;
    }
    if (!ALLOWED_TASKS.has(task)) {
        res.status(400).json({ error: `Unknown task: ${task}` });
        return;
    }
    if (!ALLOWED_APP_IDS.has(appId)) {
        res.status(400).json({ error: `Unknown appId: ${appId}` });
        return;
    }
    const TASKS_REQUIRING_NOTE = new Set([
        "summarize", "title", "actions", "tags", "enhanceAll",
        "mainPoints", "meetingReport", "cleanupTranscript",
        "draftEmail", "draftBlog", "translate", "draftTweet",
        "cleanupAndTitle",
    ]);
    if (TASKS_REQUIRING_NOTE.has(task) && (!body.note || !body.note.transcription)) {
        res.status(400).json({ error: `Task "${task}" requires a note with transcription` });
        return;
    }
    if (task === "moodAnalysis") {
        // Schema v2 clients send `entries`, v1 clients send `moodEntries`.
        // Either is valid; require at least 2 of whichever was provided.
        const v2Count = Array.isArray(body.entries) ? body.entries.length : 0;
        const v1Count = Array.isArray(body.moodEntries) ? body.moodEntries.length : 0;
        if (v2Count < 2 && v1Count < 2) {
            res.status(400).json({ error: "moodAnalysis requires at least 2 mood entries" });
            return;
        }
    }
    if (task === "coachReport" || task === "coachAsk") {
        // Facts-JSON-only input, bounded and versioned. Anything else is
        // not a coach report — reject it at the boundary so a client
        // can't smuggle raw series, routes, or free text past the prompt.
        const facts = body["facts"];
        const factsJson = typeof facts === "object" && facts !== null ?
            JSON.stringify(facts) :
            "";
        if (!facts || typeof facts !== "object" || Array.isArray(facts)) {
            res.status(400).json({ error: "coachReport requires a facts object" });
            return;
        }
        const schemaError = coachReportFactsError(facts);
        if (schemaError) {
            res.status(400).json({ error: schemaError });
            return;
        }
        if (factsJson.length > MAX_FACTS_CHARS) {
            res.status(400).json({ error: `coachReport facts too large (${factsJson.length} chars). Max ${MAX_FACTS_CHARS}.` });
            return;
        }
        const factsRecord = facts;
        if (factsRecord["version"] !== COACH_REPORT_FACTS_VERSION) {
            res.status(400).json({ error: `coachReport facts version must be ${COACH_REPORT_FACTS_VERSION}` });
            return;
        }
        const verdict = factsRecord["verdict"];
        if (typeof verdict !== "string" || !COACH_REPORT_VERDICTS.has(verdict)) {
            res.status(400).json({ error: "coachReport facts need a valid verdict (onTrack, needsChange, tooEarly)" });
            return;
        }
        const coach = body["coach"];
        if (coach !== undefined && (typeof coach !== "string" || coach.length > 40)) {
            res.status(400).json({ error: "coachReport coach must be a short string" });
            return;
        }
        if (task === "coachAsk") {
            const record = body;
            const topic = record["topic"];
            const question = record["question"];
            if (typeof topic !== "string" || !COACH_ASK_TOPICS.has(topic) ||
                typeof question !== "string" || !COACH_ASK_QUESTIONS.has(question)) {
                res.status(400).json({ error: "coachAsk needs a known topic and question" });
                return;
            }
        }
    }
    const MAX_INPUT_CHARS = 50000;
    if (((_b = body.note) === null || _b === void 0 ? void 0 : _b.transcription) && body.note.transcription.length > MAX_INPUT_CHARS) {
        res.status(400).json({ error: `Transcript too long (${body.note.transcription.length} chars). Max ${MAX_INPUT_CHARS}.` });
        return;
    }
    // ── Auth ───────────────────────────────────────────────────────────────
    // Tokens from cross-project apps (e.g. voicenote using ai-voice-note-29b96)
    // can't be verified here — fall back to device-ID rate limiting instead.
    const auth = await (0, auth_1.verifyAuth)(req);
    // ── Rate limit ─────────────────────────────────────────────────────────
    const clientId = (0, rate_limiter_1.getClientId)(req, auth.uid);
    const { allowed, remaining } = await (0, rate_limiter_1.checkRateLimit)(clientId, appId);
    if (!allowed) {
        res.status(429).json({
            error: "Rate limit exceeded. Try again tomorrow.",
            code: "RATE_LIMIT_EXCEEDED",
        });
        return;
    }
    // Expose remaining requests in headers
    if (remaining >= 0) {
        res.setHeader("X-RateLimit-Remaining", remaining);
    }
    // ── Validate API key ───────────────────────────────────────────────────
    const apiKey = openaiKey.value().trim();
    if (!apiKey) {
        res.status(500).json({ error: "OPENAI_API_KEY not configured" });
        return;
    }
    const openai = new openai_1.default({ apiKey });
    // ── Embed task (separate path) ─────────────────────────────────────────
    if (NON_CHAT_TASKS.has(task)) {
        if (task === "embed") {
            const texts = (_c = body.texts) !== null && _c !== void 0 ? _c : [];
            if (!Array.isArray(texts) || texts.length === 0) {
                res.status(400).json({ error: "embed task requires a non-empty texts array" });
                return;
            }
            if (texts.length > 2048) {
                res.status(400).json({ error: "Max 2048 texts per embed request" });
                return;
            }
            try {
                const response = await openai.embeddings.create({
                    model: EMBED_MODEL,
                    input: texts,
                });
                const embeddings = Array(texts.length).fill(null);
                for (const item of (_d = response.data) !== null && _d !== void 0 ? _d : []) {
                    if (item.index >= 0 && item.index < texts.length) {
                        embeddings[item.index] = item.embedding;
                    }
                }
                const totalTokens = (_f = (_e = response.usage) === null || _e === void 0 ? void 0 : _e.total_tokens) !== null && _f !== void 0 ? _f : 0;
                (0, tracker_1.trackUsage)({ appId, userId: clientId, feature: "embed", model: EMBED_MODEL, promptTokens: totalTokens, completionTokens: 0 }).catch(() => { });
                res.json({ result: embeddings, tokensUsed: totalTokens });
            }
            catch (e) {
                const err = e;
                functions.logger.error("[processAi] embed error", { msg: err.message, appId });
                res.status(502).json({ error: (_g = err.message) !== null && _g !== void 0 ? _g : "Embed error" });
            }
            return;
        }
        if (task === "transcribe") {
            const audioBase64 = body["audioBase64"];
            const audioFormat = (_h = body["audioFormat"]) !== null && _h !== void 0 ? _h : "m4a";
            if (!audioBase64 || audioBase64.length === 0) {
                res.status(400).json({ error: "transcribe task requires audioBase64 field" });
                return;
            }
            const audioBuffer = Buffer.from(audioBase64, "base64");
            if (audioBuffer.length > MAX_AUDIO_BYTES) {
                res.status(400).json({ error: `Audio too large (${Math.round(audioBuffer.length / 1024 / 1024)}MB). Max 25MB.` });
                return;
            }
            try {
                const file = new File([audioBuffer], `audio.${audioFormat}`, {
                    type: `audio/${audioFormat}`,
                });
                const response = await openai.audio.transcriptions.create({
                    model: TRANSCRIBE_MODEL,
                    file,
                    response_format: "text",
                });
                (0, tracker_1.trackUsage)({ appId, userId: clientId, feature: "transcribe", model: TRANSCRIBE_MODEL, promptTokens: 0, completionTokens: 0 }).catch(() => { });
                res.json({ result: response, tokensUsed: 0 });
            }
            catch (e) {
                const err = e;
                functions.logger.error("[processAi] transcribe error", { msg: err.message, appId });
                res.status(502).json({ error: (_j = err.message) !== null && _j !== void 0 ? _j : "Transcription error" });
            }
            return;
        }
    }
    // ── voiceMoodInfer (separate path) ────────────────────────────────────
    // Two-step pipeline: (1) gpt-4o-mini-transcribe, (2) chat-completion
    // mood inference. Done server-side in one HTTP round trip so the client
    // sees ~3s end-to-end instead of ~6s. If the inference step fails after
    // a successful transcription, we still return the transcript — the
    // user already paid the latency cost, don't make them pay it again.
    if (task === "voiceMoodInfer") {
        // Tighter audio cap than the standalone transcribe task. 60s of m4a
        // mono 32kbps is ~240KB; 5MB gives ~20× headroom for higher bitrates
        // and bounds the worst-case OpenAI bill per request.
        const VOICE_MOOD_MAX_AUDIO_BYTES = 5 * 1024 * 1024;
        const reqBody = body;
        const audioBase64 = reqBody["audioBase64"];
        const audioFormat = (_k = reqBody["audioFormat"]) !== null && _k !== void 0 ? _k : "m4a";
        const presuppliedTranscript = (_l = reqBody["voiceTranscript"]) === null || _l === void 0 ? void 0 : _l.trim();
        if (!audioBase64 && !presuppliedTranscript) {
            res.status(400).json({ error: "voiceMoodInfer requires either audioBase64 or voiceTranscript" });
            return;
        }
        // ── Step 1: transcribe (or use the presupplied transcript) ────────
        let transcript = presuppliedTranscript !== null && presuppliedTranscript !== void 0 ? presuppliedTranscript : "";
        let transcribeTokens = 0;
        if (!presuppliedTranscript) {
            const audioBuffer = Buffer.from(audioBase64, "base64");
            if (audioBuffer.length > VOICE_MOOD_MAX_AUDIO_BYTES) {
                res.status(400).json({ error: `Audio too large for voiceMoodInfer (${Math.round(audioBuffer.length / 1024 / 1024)}MB). Max 5MB.` });
                return;
            }
            try {
                const file = new File([audioBuffer], `audio.${audioFormat}`, {
                    type: `audio/${audioFormat}`,
                });
                const stt = await openai.audio.transcriptions.create({
                    model: TRANSCRIBE_MODEL,
                    file,
                    response_format: "text",
                });
                transcript = String(stt).trim();
            }
            catch (e) {
                const err = e;
                functions.logger.error("[processAi] voiceMoodInfer transcribe error", { msg: err.message, appId });
                res.status(502).json({ error: (_m = err.message) !== null && _m !== void 0 ? _m : "Transcription error", code: "TRANSCRIBE_FAILED" });
                return;
            }
            (0, tracker_1.trackUsage)({ appId, userId: clientId, feature: "voiceMoodInfer.transcribe", model: TRANSCRIBE_MODEL, promptTokens: 0, completionTokens: 0 }).catch(() => { });
        }
        // ── Step 2: mood inference (best-effort — never fails the call) ────
        // Defaults returned if inference is skipped or fails. The client can
        // distinguish "no inference" from "inference said neutral with high
        // confidence" via the `confidence` field.
        let moodType = null;
        let suggestedActivityIds = [];
        let cleanedNote = "";
        let confidence = "low";
        let inferTokens = 0;
        // Skip inference if the transcript is too short to be meaningful.
        // Threshold tuned to roughly "did the user say more than a single
        // word." The client renders this as "Couldn't catch the mood" and
        // falls back to manual entry.
        const MIN_TRANSCRIBABLE_CHARS = 4;
        if (transcript.length >= MIN_TRANSCRIBABLE_CHARS) {
            try {
                // buildMessages reads the transcript from `payload.voiceTranscript`
                // — pass the just-resolved transcript through, regardless of how
                // we obtained it.
                const inferMessages = (0, prompts_1.buildMessages)(Object.assign(Object.assign({}, body), { task: "voiceMoodInfer", voiceTranscript: transcript }));
                const completion = await openai.chat.completions.create({
                    model: MODEL,
                    messages: inferMessages,
                    temperature: 0.3,
                    max_tokens: maxCompletionTokens("voiceMoodInfer"),
                    response_format: { type: "json_object" },
                });
                const raw = (_q = (_p = (_o = completion.choices[0]) === null || _o === void 0 ? void 0 : _o.message) === null || _p === void 0 ? void 0 : _p.content) !== null && _q !== void 0 ? _q : "";
                inferTokens = ((_s = (_r = completion.usage) === null || _r === void 0 ? void 0 : _r.prompt_tokens) !== null && _s !== void 0 ? _s : 0) + ((_u = (_t = completion.usage) === null || _t === void 0 ? void 0 : _t.completion_tokens) !== null && _u !== void 0 ? _u : 0);
                try {
                    const parsed = JSON.parse(raw);
                    // ── Sanitize: never trust the model's output, always allowlist.
                    const VALID_MOODS = new Set(["veryHappy", "happy", "neutral", "sad", "verySad"]);
                    const rawMood = String((_v = parsed["moodType"]) !== null && _v !== void 0 ? _v : "").trim();
                    moodType = VALID_MOODS.has(rawMood) ? rawMood : null;
                    // Filter suggested IDs against what the client actually has.
                    const userActivities = Array.isArray(body.userActivities) ? body.userActivities : [];
                    const userIdSet = new Set(userActivities.map((a) => `${a.categoryId}:${a.itemId}`));
                    const rawIds = Array.isArray(parsed["suggestedActivityIds"]) ?
                        parsed["suggestedActivityIds"].map(String) :
                        [];
                    suggestedActivityIds = rawIds
                        .filter((id) => userIdSet.has(id))
                        .slice(0, 4);
                    // Truncate the cleaned note to keep storage and AI Wrap input
                    // bounded. The 280-char limit matches the prompt contract.
                    const rawNote = String((_w = parsed["cleanedNote"]) !== null && _w !== void 0 ? _w : "").trim();
                    cleanedNote = rawNote.length > 280 ? rawNote.slice(0, 280) : rawNote;
                    const VALID_CONFIDENCE = new Set(["high", "medium", "low"]);
                    const rawConf = String((_x = parsed["confidence"]) !== null && _x !== void 0 ? _x : "").trim();
                    confidence = (VALID_CONFIDENCE.has(rawConf) ? rawConf : "medium");
                }
                catch (_12) {
                    functions.logger.warn("[processAi] voiceMoodInfer parse failed — returning transcript only", { appId });
                }
            }
            catch (e) {
                const err = e;
                functions.logger.warn("[processAi] voiceMoodInfer inference call failed — returning transcript only", { msg: err.message, appId });
            }
            (0, tracker_1.trackUsage)({ appId, userId: clientId, feature: "voiceMoodInfer.infer", model: MODEL, promptTokens: 0, completionTokens: inferTokens }).catch(() => { });
        }
        res.json({
            result: {
                transcript,
                moodType,
                suggestedActivityIds,
                cleanedNote,
                confidence,
            },
            tokensUsed: transcribeTokens + inferTokens,
        });
        return;
    }
    // ── Build messages ─────────────────────────────────────────────────────
    let messages;
    try {
        messages = (0, prompts_1.buildMessages)(body);
    }
    catch (e) {
        res.status(400).json({ error: e.message });
        return;
    }
    // ── Chat completion ────────────────────────────────────────────────────
    try {
        const isJson = JSON_TASKS.has(task);
        const completion = await openai.chat.completions.create(Object.assign({ model: MODEL, messages, temperature: 0.3, max_tokens: maxCompletionTokens(task) }, (isJson ? { response_format: { type: "json_object" } } : {})));
        const raw = (_0 = (_z = (_y = completion.choices[0]) === null || _y === void 0 ? void 0 : _y.message) === null || _z === void 0 ? void 0 : _z.content) !== null && _0 !== void 0 ? _0 : "";
        const promptTokens = (_2 = (_1 = completion.usage) === null || _1 === void 0 ? void 0 : _1.prompt_tokens) !== null && _2 !== void 0 ? _2 : 0;
        const completionTokens = (_4 = (_3 = completion.usage) === null || _3 === void 0 ? void 0 : _3.completion_tokens) !== null && _4 !== void 0 ? _4 : 0;
        const totalTokens = promptTokens + completionTokens;
        // ── Parse result ────────────────────────────────────────────────────
        let result;
        if (task === "moodAnalysis") {
            try {
                const parsed = JSON.parse(raw);
                const cards = parsed["cards"];
                result = Array.isArray(cards) ? cards : [parsed];
            }
            catch (_13) {
                result = raw.trim();
            }
        }
        else if (task === "enhanceAll") {
            try {
                const parsed = JSON.parse(raw);
                result = {
                    title: ((_5 = parsed["title"]) !== null && _5 !== void 0 ? _5 : "").trim(),
                    summary: ((_6 = parsed["summary"]) !== null && _6 !== void 0 ? _6 : "").trim(),
                    actions: Array.isArray(parsed["actions"])
                        ? parsed["actions"].map(String)
                        : [],
                    tags: Array.isArray(parsed["tags"])
                        ? parsed["tags"].map(String)
                        : [],
                };
            }
            catch (_14) {
                result = { title: "", summary: raw.trim(), actions: [], tags: [] };
            }
        }
        else if (task === "cleanupAndTitle") {
            try {
                const parsed = JSON.parse(raw);
                result = {
                    title: ((_7 = parsed["title"]) !== null && _7 !== void 0 ? _7 : "").trim(),
                    cleanTranscript: ((_8 = parsed["cleanTranscript"]) !== null && _8 !== void 0 ? _8 : "").trim(),
                };
            }
            catch (_15) {
                result = { title: "", cleanTranscript: raw.trim() };
            }
        }
        else if (task === "coachReport") {
            // ── Sanitize: never trust the model's output, always allowlist.
            // The verdict always comes from the facts — the model words it,
            // never decides it. A forecast line is only
            // legal when the facts carry a forecast. Anything else fails
            // validation and the client falls back to its template rendering.
            const sanitized = sanitizeCoachReport(raw, body);
            if (sanitized === null) {
                (0, tracker_1.trackUsage)({
                    appId,
                    userId: clientId,
                    feature: task,
                    model: MODEL,
                    promptTokens,
                    completionTokens,
                }).catch(() => { });
                res.status(502).json({ error: "Coach report output failed validation" });
                return;
            }
            result = sanitized;
        }
        else if (task === "coachAsk") {
            let answer = null;
            try {
                const trimmed = raw.trim();
                const start = trimmed.indexOf("{");
                const end = trimmed.lastIndexOf("}");
                const parsed = JSON.parse(trimmed.substring(start, end + 1));
                const a = parsed["answer"];
                if (typeof a === "string" && a.trim().length > 0 && a.trim().length <= 600)
                    answer = a.trim();
            }
            catch (_16) {
                answer = null;
            }
            if (answer === null) {
                res.status(502).json({ error: "Coach answer failed validation" });
                return;
            }
            result = { answer };
        }
        else if (task === "actions" || task === "tags") {
            result = extractJsonArray(raw);
        }
        else if (task === "cleanupTranscript") {
            result = stripLeadingTitle(raw.trim());
        }
        else {
            result = raw.trim();
        }
        // ── Track usage (fire-and-forget) ────────────────────────────────────
        (0, tracker_1.trackUsage)({
            appId,
            userId: clientId,
            feature: task,
            model: MODEL,
            promptTokens,
            completionTokens,
        }).catch(() => { });
        res.json({ result, tokensUsed: totalTokens });
    }
    catch (e) {
        const err = e;
        functions.logger.error("[processAi] OpenAI error", {
            msg: err.message,
            cause: String((_9 = err.cause) !== null && _9 !== void 0 ? _9 : ""),
            status: err.status,
            code: err.code,
            task,
            appId,
        });
        res.status(502).json({ error: (_10 = err.message) !== null && _10 !== void 0 ? _10 : "OpenAI error" });
    }
});
// ── Helper: verify Firestore is reachable (called by health check) ────────────
async function firestoreReachable() {
    try {
        await admin.firestore().collection("_health").limit(1).get();
        return true;
    }
    catch (_a) {
        return false;
    }
}
//# sourceMappingURL=process.js.map