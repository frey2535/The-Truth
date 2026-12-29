import { localEntities } from "./localEntities";
import { requireAdmin, requireUser } from "./localAuth";
import { LOCAL_ASSISTANT_ATTESTATION, normalizeSource } from "@/lib/truthMandate";
import {
  corpusCoverage,
  extractReferencesFromQuestion,
  findReferencedPassages,
  KJV_TOPIC_ALIASES,
  matchesToResearchVerses,
  partitionMatches,
  searchCorpus,
  searchCorpusMany,
  SEARCH_CORPORA,
} from "@/lib/localCorpusSearch";
import { recordAssistantLearning } from "@/lib/assistantLearn";
import { buildAssistantAnswer, slimPassage } from "@/lib/assistantAnswer";
import { askHistory } from "@/lib/assistantSafety";
import { understandQuestion } from "@/lib/questionUnderstand";
import { MAJOR_STUDY_TOPICS } from "@/data/majorStudyTopics";
import { topicTermsFrom } from "@/lib/questionTopics";
import { recordedWordForms } from "@/lib/wordFamilies";
import { ARCHIVE_NOTICE, searchArchive } from "@/data/inAppArchive";
import { cleanStudyWord, hasStoredLexicon, studyCardFromLexicon, versesFromMatches } from "@/lib/wordStudy";
import { looksLikeAppShell } from "@/lib/fetchStoredText";
import { publicUrl } from "@/lib/publicUrl";
import { yieldToBrowser } from "@/lib/localCorpusSearch";

function wrapResult(result) {
  if (result && typeof result === "object") {
    return { data: result, ...result };
  }
  return { data: result };
}

function fail(message) {
  return { error: message };
}

function studyTopicQueries(plan, topic) {
  const preset = MAJOR_STUDY_TOPICS.find(({ id, title }) =>
    plan.major_topic_id === id || plan.topic?.toLowerCase() === title.toLowerCase()
  );
  const references = preset?.keyPassages || extractReferencesFromQuestion(topic).map((ref) => ref.label).join("; ");
  const subject = references && !preset
    ? references.split("; ").reduce((value, ref) => value.replace(ref, " "), topic)
    : topic;
  const requiredTerms = preset ? [] : topicTermsFrom(subject).map(recordedWordForms);
  const terms = preset?.searchTerms || [...new Set(requiredTerms.flat())];
  return {
    references,
    queries: terms.map((q) => ({ q, exact: true, requirePhrase: /\s/.test(q) })),
    requiredTerms,
  };
}

function studyHits(matches, requiredTerms) {
  if (requiredTerms.length < 2) return matches;
  return matches.filter((row) => {
    const text = ` ${String(row.text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
    return requiredTerms.every((forms) => forms.some((form) => text.includes(` ${form} `)));
  });
}

function sortStudyHits(rows) {
  return [...rows].sort((a, b) =>
    Number(b.source === "canon") - Number(a.source === "canon") || (b.score || 0) - (a.score || 0)
  );
}

const STUDY_SCRIPTURE_SOURCES = ["canon", "apocrypha"];
const STUDY_EXTENDED_SOURCES = [
  "enoch",
  "dead_sea_scrolls",
  "fathers",
  "josephus",
  "philo",
  "other",
  "archaeology",
  "science",
  "government",
  "vatican",
  "modern",
  "user",
];

function passageKey(row) {
  return `${row.source || ""}|${row.reference || ""}|${String(row.text || "").slice(0, 80)}`;
}

function uniqueMatchRows(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows || []) {
    const key = passageKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function studyVerseRecords(verses) {
  return verses
    .map((v, i) => ({
      reference: String(v.reference || "").trim(),
      source: normalizeSource(v.source),
      text: String(v.text || "").trim(),
      book: String(v.book || "").trim(),
      chapter: v.chapter,
      verse: v.verse,
      chronological_order: i + 1,
      era: String(v.era || "").trim(),
      context_note: String(v.context_note || "").trim(),
    }))
    .filter((v) => v.reference && v.text);
}

function studySummary(verses) {
  const scripture = verses.filter((row) => row.source === "canon").length;
  const supporting = verses.length - scripture;
  const parts = [];
  if (scripture) parts.push(`${scripture} King James Bible passage${scripture === 1 ? "" : "s"}`);
  if (supporting) parts.push(`${supporting} supporting passage${supporting === 1 ? "" : "s"}`);
  return `${parts.join(" and ")} for this topic. Open a reference to read it in context.`;
}

async function research_topic({ topic, plan_id }) {
  const planId = String(plan_id || "").trim();
  const t = String(topic || "").trim();
  if (!t) return fail("A topic is required.");
  if (!planId) return fail("A study plan id is required.");

  const plan = await localEntities.StudyPlan.get(planId);
  const { references, queries, requiredTerms } = studyTopicQueries(plan, t);

  try {
    const keyPassages = references ? await findReferencedPassages(references, { sources: ["canon"] }) : [];
    const searchOptions = { limit: Infinity, mustHitAll: false };
    const scriptureFound = await searchCorpusMany(queries, {
      ...searchOptions,
      sources: STUDY_SCRIPTURE_SOURCES,
      clipLong: false,
      preferCanon: true,
    });
    const scripture = uniqueMatchRows([...keyPassages, ...sortStudyHits(studyHits(scriptureFound.matches, requiredTerms))]);
    const scriptureVerses = studyVerseRecords(matchesToResearchVerses(scripture));
    if (scriptureVerses.length) {
      await localEntities.StudyVerse.replaceForPlan(planId, scriptureVerses);
      await localEntities.StudyPlan.update(planId, {
        verse_count: scriptureVerses.length,
        description: "",
        derivatives: "",
      });
      await yieldToBrowser();
    }

    const extendedFound = await searchCorpusMany(queries, {
      ...searchOptions,
      sources: STUDY_EXTENDED_SOURCES,
      clipLong: true,
    });
    const merged = uniqueMatchRows([...scripture, ...sortStudyHits(studyHits(extendedFound.matches, requiredTerms))]);
    const verses = studyVerseRecords(matchesToResearchVerses(merged));
    if (!verses.length) {
      await localEntities.StudyPlan.update(planId, {
        status: "failed",
        verse_count: 0,
        derivatives: "",
        description: `No stored passages matched “${plan.topic || t}”. Try a more specific topic or a Bible reference.`,
      });
      return fail("No matching passages were found in the texts.");
    }

    await localEntities.StudyVerse.replaceForPlan(planId, verses);
    const summary = studySummary(verses);
    await localEntities.StudyPlan.update(planId, {
      status: "complete",
      verse_count: verses.length,
      description: "",
      derivatives: "",
    });

    return { verses, summary };
  } catch (error) {
    const message = error?.message || "The plan could not be researched. Try again.";
    await localEntities.StudyPlan.update(planId, { status: "failed", description: message }).catch(() => {});
    return fail(message);
  }
}

async function investigate_claim({ query }) {
  requireUser();
  const q = String(query || "").trim();
  if (!q) return fail("A claim or question is required.");
  try {
    const found = await searchCorpus(q, { limit: Infinity });
    const parts = partitionMatches(found.matches);
    const toItems = (rows) =>
      rows.map((m) => ({
        title: m.reference,
        reference: m.reference,
        description: m.text,
      }));
    const canon = parts.scripture.filter((m) => m.source === "canon");
    const manuscripts = parts.scripture.filter((m) => m.source !== "canon");
    return {
      dossier: {
        query: q,
        verdict:
          found.matches.length === 0
            ? "No matching wording was found in this app. Nothing was invented to fill the gap."
            : "These are the actual words stored in this app — Scripture, early writings, and published records. No AI verdict is given.",
        biblical_record: toItems(canon),
        manuscript_evidence: toItems(manuscripts),
        archaeological_evidence: toItems(parts.archaeology),
        historical_evidence: toItems(parts.government),
        scientific_evidence: toItems(parts.science),
        prophecy_evidence: toItems(parts.modern),
        supporting_evidence: found.matches.slice(0, 12).map((m) => m.reference),
        challenging_evidence: [],
        alternative_interpretations: [
          "This search quotes wording stored in the app only. It does not decide history, science, or doctrine.",
        ],
        scholarly_positions: [],
        primary_sources: found.matches.slice(0, 20).map((m) => ({
          title: m.reference,
          type: m.source,
          url: "",
          tier: m.source === "canon" ? "A" : "B",
        })),
        conclusion: {
          established: found.matches.length
            ? [`${found.matches.length} record(s) in this app contain that wording.`]
            : [],
          strongly_supported: [],
          disputed: [],
          cannot_demonstrate: [
            "A word search cannot prove or disprove a historical claim. It can only show what the stored texts say.",
          ],
          summary: ARCHIVE_NOTICE,
        },
      },
    };
  } catch (error) {
    return fail(error.message);
  }
}

const ASK_SCRIPTURE_SOURCES = [
  "canon",
  "apocrypha",
  "enoch",
  "dead_sea_scrolls",
  "fathers",
  "josephus",
  "philo",
  "other",
  "user",
];

const SOURCE_ORDER = [
  "canon",
  "apocrypha",
  "enoch",
  "dead_sea_scrolls",
  "fathers",
  "josephus",
  "philo",
  "other",
  "user",
  "archaeology",
  "science",
  "government",
  "vatican",
  "modern",
];

function sourceRank(source, lead) {
  if (lead && lead !== "canon" && source === lead) return -1;
  const i = SOURCE_ORDER.indexOf(source);
  return i < 0 ? SOURCE_ORDER.length : i;
}

function uniquePassages(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const key = `${row.source}|${row.reference}|${String(row.text || "").slice(0, 80)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

function askSearchQueries(asked) {
  const out = [];
  const add = (value, requirePhrase = false) => {
    const q = String(value || "").trim();
    if (!q || out.some((item) => item.q === q)) return;
    out.push({ q, requirePhrase });
  };
  const topics = asked.topics || asked.words || [];
  for (const w of topics) {
    add(w);
    for (const alias of KJV_TOPIC_ALIASES[String(w).toLowerCase()] || []) {
      add(alias, /\s/.test(alias));
    }
  }
  if (asked.search && topics.length <= 1) add(asked.search);
  for (const extra of asked.extraSearches || []) add(extra, /\s/.test(extra));
  return out.length ? out : [{ q: asked.question, requirePhrase: false }];
}

function sortAskPassages(rows, asked) {
  const lead = asked?.leadSource || "canon";
  return [...rows].sort((a, b) => {
    const rank = sourceRank(a.source, lead) - sourceRank(b.source, lead);
    if (rank) return rank;
    const cited = (b.askedReference ? 1 : 0) - (a.askedReference ? 1 : 0);
    if (cited) return cited;
    return (b.score || 0) - (a.score || 0);
  });
}

function quoteOnlyAnswer(question, passages, asked) {
  const { markdown, related } = buildAssistantAnswer(question, uniquePassages(passages || []), asked);
  return {
    answer: `${markdown}\n---\n**Completeness attestation:** ${LOCAL_ASSISTANT_ATTESTATION} ${ARCHIVE_NOTICE}`,
    passages: related.map(slimPassage),
  };
}

async function searchAskSources(asked, sources) {
  const found = await searchCorpusMany(askSearchQueries(asked), {
    limit: Infinity,
    sources,
    contentWords: [],
    boostWords: asked.boostWords,
    preferSpeech: asked.preferSpeech,
    preferCanon: sources.includes("canon"),
    mustHitAll: false,
    clipLong: true,
  });
  return found.matches;
}

const ASK_ALL_SOURCES = ASK_SCRIPTURE_SOURCES.concat([
  "archaeology",
  "science",
  "government",
  "vatican",
  "modern",
]);

function sourcesForAsk(asked) {
  if (asked.restrictSources?.length) return asked.restrictSources;
  return ASK_ALL_SOURCES;
}

async function gatherAskPassages(asked) {
  const cited = await findReferencedPassages(asked.question);
  const sources = sourcesForAsk(asked);
  const found = await searchAskSources(asked, sources);
  return uniquePassages([...cited, ...sortAskPassages(found, asked)]);
}

async function study_assistant({ question, history, corpus }) {
  requireUser();
  const q = String(question || "").trim();
  if (!q) return fail("A question is required.");
  const asked = understandQuestion(q, { history: askHistory(history), corpus });
  let coverage;
  try {
    coverage = await corpusCoverage();
  } catch (error) {
    return fail(error.message);
  }
  if (!coverage.canonVerses) {
    return fail(
      "The King James text is not loaded in this browser session. Open Library and read a book once, or run npm run vendor-corpus, then ask again. Nothing was invented."
    );
  }
  let passages = [];
  try {
    passages = await gatherAskPassages(asked);
  } catch (error) {
    return fail(error.message);
  }
  const slim = passages.map(slimPassage);
  recordAssistantLearning({ topics: asked.topics || asked.words, passages: slim });
  try {
    return quoteOnlyAnswer(asked.question, slim, asked);
  } catch (error) {
    return fail(error.message || "The Assistant could not finish that answer.");
  }
}

async function define_word({ word, reference }) {
  requireUser();
  const w = cleanStudyWord(word);
  if (!w) return fail("A word is required.");
  const card = studyCardFromLexicon(w);
  try {
    const found = await searchCorpus(w, { limit: Infinity, exact: true, clipLong: false });
    const verses = versesFromMatches(found.matches, w);
    if (!hasStoredLexicon(w) && !verses.verse_count) {
      return fail(`No Strong's entry and no verse stored in this app uses “${w}”. Nothing was invented.`);
    }
    return {
      ...card,
      ...verses,
      reference: String(reference || "").trim(),
    };
  } catch (error) {
    return fail(error.message);
  }
}

async function search_texts({ query, corpus, exact, clipLong, sources }) {
  requireUser();
  const q = String(query || "").trim();
  if (!q) return fail("A search word is required.");
  const chosen = SEARCH_CORPORA.find((c) => c.id === corpus) || SEARCH_CORPORA[0];
  const onlyWord = Boolean(exact);
  const sourceList = Array.isArray(sources) && sources.length ? sources : chosen.sources;
  try {
    const found = await searchCorpus(q, {
      limit: Infinity,
      sources: sourceList || undefined,
      exact: onlyWord,
      clipLong: clipLong !== false,
    });
    return {
      query: q,
      corpus: chosen.id,
      label: chosen.label,
      exact: onlyWord,
      forms: found.forms || [],
      total: found.total ?? found.matches.length,
      matches: found.matches,
    };
  } catch (error) {
    return fail(error.message);
  }
}

function stripHtml(html) {
  let s = html.replace(/<head[\s\S]*?<\/head>/gi, " ");
  s = s.replace(/<script[\s\S]*?<\/script>/gi, " ");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, " ");
  s = s.replace(/<a[\s\S]*?<\/a>/gi, " ");
  s = s.replace(/<hr[^>]*>/gi, "\n");
  s = s.replace(/<br[^>]*>/gi, "\n");
  s = s.replace(/<\/p>/gi, "\n\n");
  s = s.replace(/<[^>]+>/g, " ");
  s = s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  s = s.replace(/[ \t]+/g, " ");
  s = s.replace(/\n[ \t]+/g, "\n");
  s = s.replace(/\n{3,}/g, "\n\n");
  const cut = s.search(/This is the updated World English Bible|HTML generated with/i);
  if (cut > 0) s = s.slice(0, cut);
  return s.trim();
}

async function fetch_apocrypha_text({ bookId, chapter }) {
  requireUser();
  const BOOKS = {
    additions_esther: { code: "ESG", title: "Additions to Esther (Greek Esther)", chapters: 10 },
    psalm_151: { code: "PS2", title: "Psalm 151", chapters: 1 },
    "3_maccabees": { code: "3MA", title: "3 Maccabees", chapters: 7 },
    "4_maccabees": { code: "4MA", title: "4 Maccabees", chapters: 18 },
  };
  const meta = BOOKS[String(bookId || "")];
  if (!meta) return fail("Unknown book.");
  const chNum = Math.max(1, parseInt(chapter, 10) || 1);
  const ch = String(chNum).padStart(2, "0");
  const localUrl = publicUrl(`/corpus/web/${bookId}/${ch}.htm`);
  let html = "";
  try {
    const res = await fetch(localUrl);
    if (res.ok) {
      const body = await res.text();
      if (!looksLikeAppShell(body)) html = body;
    }
  } catch {
    /* missing local chapter */
  }
  if (!html) return fail("This chapter is not stored in the app.");
  const text = stripHtml(html);
  return { title: meta.title, chapter: chNum, text, hasNext: chNum < meta.chapters, sourceUrl: "" };
}

async function research_evidence({ reference, topic }) {
  requireUser();
  const q = String(reference || topic || "").trim();
  if (!q) return fail("A scripture reference or topic is required.");
  const evidence = searchArchive(q, "archaeology");
  if (!evidence.length) return fail(`No archaeological record stored in this app matches “${q}”.`);
  return { evidence, created: 0, notice: ARCHIVE_NOTICE };
}

async function research_modern_fulfillment({ reference, topic }) {
  requireUser();
  const q = String(reference || topic || "").trim();
  if (!q) return fail("A prophecy reference or topic is required.");
  const items = searchArchive(q, "modern");
  if (!items.length) return fail(`No dated public record stored in this app matches “${q}”.`);
  return { items, created: 0, notice: ARCHIVE_NOTICE };
}

async function research_scientific_confirmation({ reference, topic }) {
  requireUser();
  const q = String(reference || topic || "").trim();
  if (!q) return fail("A scripture reference or topic is required.");
  const confirmations = searchArchive(q, "science");
  if (!confirmations.length) return fail(`No scientific record stored in this app matches “${q}”.`);
  return { confirmations, created: 0, notice: ARCHIVE_NOTICE };
}

async function research_government_documents({ topic, reference }) {
  requireUser();
  const q = String(topic || reference || "").trim();
  if (!q) return fail("A topic or scripture reference is required.");
  const documents = searchArchive(q, "government");
  if (!documents.length) return fail(`No dated public record stored in this app matches “${q}”.`);
  return { documents, created: 0, notice: ARCHIVE_NOTICE };
}

async function research_cross_references({ reference, topic }) {
  requireUser();
  const q = String(topic || reference || "").trim();
  if (!q) return fail("A scripture reference is required.");
  try {
    const found = await searchCorpus(q, { limit: 40 });
    const references = found.matches.map((m) => ({
      reference: m.reference,
      source: normalizeSource(m.source),
      text: m.text,
      relationship: "Matching wording stored in this app",
      direction: "",
    }));
    return { references };
  } catch (error) {
    return fail(error.message);
  }
}

async function refresh_document_links() {
  requireAdmin();
  return { refreshed: 0, message: "Documents are stored in this app. Outside links are not used." };
}

const HANDLERS = {
  research_topic,
  investigate_claim,
  study_assistant,
  define_word,
  search_texts,
  fetch_apocrypha_text,
  research_evidence,
  research_modern_fulfillment,
  research_scientific_confirmation,
  research_government_documents,
  research_cross_references,
  refresh_document_links,
};

export async function invokeFunction(name, payload = {}) {
  const handler = HANDLERS[name];
  if (!handler) throw new Error(`Unknown function: ${name}`);
  try {
    const result = await handler(payload);
    return wrapResult(result);
  } catch (error) {
    return wrapResult({ error: error.message || "Function failed" });
  }
}
