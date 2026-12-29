/**
 * Study-plan research queue + corpus index speed helpers.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAJOR_STUDY_TOPICS } from "../src/data/majorStudyTopics.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createServer } from "vite";
import { IDBFactory } from "fake-indexeddb";
import { candidateIndexes, indexCorpusRows } from "../src/lib/corpusIndex.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "src/lib/studyPlanResearch.js"), "utf8");
assert.match(source, /enqueueStudyResearch/);
assert.match(source, /MAX_PARALLEL/);
assert.match(source, /warmStudyCorpus|prefetchCorpus/);
assert.match(source, /yieldToUi|requestAnimationFrame/);

const planView = readFileSync(join(root, "src/pages/StudyPlanView.jsx"), "utf8");
assert.match(planView, /PAGE_SIZE/);
assert.match(planView, /Further passages/);
assert.match(planView, /runStudyResearch/);
assert.match(planView, /StudyPlan\.delete/);
assert.match(planView, /setInterval\(loadAll, 1200\)/);

const myStudy = readFileSync(join(root, "src/pages/MyStudy.jsx"), "utf8");
assert.match(myStudy, /from "@\/lib\/studyPlanResearch"/);
assert.match(myStudy, /createWithFeedback/);
assert.match(myStudy, /MAJOR_STUDY_TOPICS/);
assert.match(myStudy, /from "@\/data\/majorStudyTopics"/);
assert.match(myStudy, /Loader2/);
assert.match(myStudy, /Create all \{MAJOR_STUDY_TOPICS\.length\}/);
assert.doesNotMatch(myStudy, /functions\.invoke\("research_topic"/);

const majorTopics = readFileSync(join(root, "src/data/majorStudyTopics.js"), "utf8");
for (const id of ["marriage", "divorce", "tithing", "forgiveness"]) {
  assert.match(majorTopics, new RegExp(`id: "${id}"`));
}

const localFunctions = readFileSync(join(root, "src/api/localFunctions.js"), "utf8");
assert.match(localFunctions, /STUDY_SCRIPTURE_SOURCES/);
assert.match(localFunctions, /STUDY_EXTENDED_SOURCES/);
assert.match(localFunctions, /scriptureFound/);
assert.match(localFunctions, /extendedFound/);
assert.match(localFunctions, /StudyVerse\.replaceForPlan/);
assert.match(planView, /StudyVerse\.listForPlan/);
assert.doesNotMatch(planView, /Word forms searched/);

for (const topic of MAJOR_STUDY_TOPICS) {
  for (const passage of topic.keyPassages.split("; ")) {
    const [, book, chapter, start, end = start] = passage.match(/^(.+) (\d+):(\d+)(?:-(\d+))?$/);
    const sourceBook = JSON.parse(readFileSync(join(root, "public/corpus/bible", `${book.replaceAll(" ", "")}.json`), "utf8"));
    const verses = sourceBook.chapters.find((row) => String(row.chapter) === chapter)?.verses || [];
    for (let i = Number(start); i <= Number(end); i++) {
      assert.ok(verses.some((row) => Number(row.verse) === i && row.text), `${topic.title}: ${book} ${chapter}:${i}`);
    }
  }
}

const rows = [
  { text: "For God so loved the world", source: "canon", reference: "John 3:16" },
  { text: "Repent, and be baptized every one of you", source: "canon", reference: "Acts 2:38" },
  { text: "Abraham paid tithes of all", source: "canon", reference: "Hebrews 7:2" },
  { text: "Unrelated fishing story about nets", source: "other", reference: "Extra 1" },
];
const { rows: indexed, index } = indexCorpusRows(rows);
assert.equal(indexed[0].folded.includes("loved"), true);
assert.ok(index.get("baptized")?.length >= 1);
assert.ok(index.get("tithes")?.length >= 1);

const prepared = [
  { exact: false, requirePhrase: false, needles: ["baptized"], foldedPhrase: "" },
  { exact: false, requirePhrase: false, needles: ["tithes"], foldedPhrase: "" },
];
const candidates = candidateIndexes(index, prepared);
assert.equal(candidates.has(1), true);
assert.equal(candidates.has(2), true);
assert.equal(candidates.has(3), false);

const MAX_PARALLEL = 2;
let active = 0;
const waiting = [];
const order = [];
function pump() {
  while (active < MAX_PARALLEL && waiting.length) {
    const job = waiting.shift();
    active += 1;
    Promise.resolve()
      .then(job.run)
      .then(job.resolve, job.reject)
      .finally(() => {
        active -= 1;
        pump();
      });
  }
}
function enqueue(id, ms) {
  return new Promise((resolve, reject) => {
    waiting.push({
      resolve,
      reject,
      run: async () => {
        order.push(`start:${id}`);
        await new Promise((r) => setTimeout(r, ms));
        order.push(`end:${id}`);
      },
    });
    pump();
  });
}

await Promise.all([enqueue("a", 40), enqueue("b", 40), enqueue("c", 10)]);
assert.equal(order[0], "start:a");
assert.equal(order[1], "start:b");
assert.ok(order.indexOf("start:c") > order.indexOf("start:b"));
assert.ok(order.includes("end:a") && order.includes("end:b") && order.includes("end:c"));

// Exercise the same storage API as the Notebook with an older localStorage plan.
const entries = new Map();
globalThis.window = {
  addEventListener() {},
  localStorage: {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: (key) => entries.delete(key),
  },
};
const createTestServer = () => createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: { "@": join(root, "src") } },
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom",
});
const app = await createTestServer();
const originalFetch = globalThis.fetch;
try {
  const { localEntities: entities } = await app.ssrLoadModule("/src/api/localEntities.js");
  const plan = await entities.StudyPlan.create({ topic: "Forgiveness", status: "researching" });
  await entities.StudyVerse.create({ plan_id: plan.id, reference: "Old passage", chronological_order: 1 });
  const otherPlan = await entities.StudyPlan.create({ topic: "Prayer" });
  await entities.StudyVerse.create({ plan_id: otherPlan.id, reference: "Unrelated passage", chronological_order: 1 });

  assert.equal((await entities.StudyVerse.listForPlan(plan.id))[0].reference, "Old passage");
  const replacements = [
    { reference: "Matthew 6:14", chronological_order: 1 },
    { reference: "Ephesians 4:32", chronological_order: 2 },
  ];
  await entities.StudyVerse.replaceForPlan(plan.id, replacements);
  await entities.StudyVerse.replaceForPlan(plan.id, replacements);
  assert.deepEqual(
    (await entities.StudyVerse.listForPlan(plan.id)).map((row) => row.reference),
    ["Matthew 6:14", "Ephesians 4:32"],
    "the saved passages survive a fresh database read and retry does not duplicate them",
  );
  assert.equal((await entities.StudyVerse.listForPlan(otherPlan.id))[0].reference, "Unrelated passage");

  // Use stored text for the cited passage and a broad-keyword false positive.
  globalThis.fetch = async (url) => {
    const name = decodeURIComponent(String(url)).split("/").at(-1);
    if (!["Acts.json", "1Kings.json", "Matthew.json"].includes(name)) return new Response(null, { status: 404 });
    return new Response(readFileSync(join(root, "public/corpus/bible", name), "utf8"), {
      headers: { "Content-Type": "application/json" },
    });
  };
  const { invokeFunction } = await app.ssrLoadModule("/src/api/localFunctions.js");
  const repentance = await entities.StudyPlan.create({
    topic: "Repentance, forgiveness, and remission of sins",
    major_topic_id: "repentance-forgiveness",
    status: "researching",
    derivatives: "repents, repentes",
  });
  const result = await invokeFunction("research_topic", {
    topic: "repent repentance forgive forgiveness remission sins confession mercy pardon",
    plan_id: repentance.id,
  });
  assert.equal(result.error, undefined);
  const passages = await entities.StudyVerse.listForPlan(repentance.id);
  assert.equal(passages[0].reference, "Acts 2:37");
  assert.match(passages[0].text, /pricked in their heart/);
  assert.equal(passages[1].reference, "Acts 2:38");
  assert.ok(!passages.some((row) => row.reference === "1 Kings 8:23"), "mercy alone is not a forgiveness passage");
  const savedPlan = await entities.StudyPlan.get(repentance.id);
  assert.equal(savedPlan.verse_count, passages.length);
  assert.equal(savedPlan.derivatives, "");

  const custom = await entities.StudyPlan.create({ topic: "Matthew 6:14-15" });
  const customResult = await invokeFunction("research_topic", { topic: custom.topic, plan_id: custom.id });
  assert.equal(customResult.error, undefined);
  assert.deepEqual(customResult.verses.map((row) => row.reference), ["Matthew 6:14", "Matthew 6:15"]);
} finally {
  globalThis.fetch = originalFetch;
  await app.close();
}

const dbKey = "searchingfortruth_db_v1";
const db = JSON.parse(entries.get(dbKey));
const [first, second] = db.entities.StudyPlan;
db.entities.Note.push({ id: "existing-note", text: "Preserve this note." });
entries.set(dbKey, JSON.stringify(db));
const legacySnapshot = entries.get(dbKey);
window.localStorage.setItem = (key, value) => {
  if (key === dbKey) throw new DOMException("Storage is full", "QuotaExceededError");
  entries.set(key, String(value));
};

globalThis.indexedDB = new IDBFactory();
await new Promise((resolve, reject) => {
  const opening = indexedDB.open("searchingfortruth_study_passages", 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore("plans").put([
      { reference: "Saved in version 1", owner_id: first.created_by_id, chronological_order: 1 },
    ], first.id);
  };
  opening.onsuccess = () => {
    opening.result.close();
    resolve();
  };
  opening.onerror = () => reject(opening.error);
});
const acceptingPlans = await createTestServer();
let newPlan;
try {
  const { localEntities: entities } = await acceptingPlans.ssrLoadModule("/src/api/localEntities.js");
  assert.equal((await entities.StudyVerse.listForPlan(first.id))[0].reference, "Saved in version 1");
  assert.equal((await entities.StudyVerse.listForPlan(second.id))[0].reference, "Unrelated passage");
  newPlan = await entities.StudyPlan.create({ topic: "New plan at the localStorage limit", status: "researching" });
  await entities.StudyVerse.replaceForPlan(newPlan.id, [{ reference: "John 3:16", chronological_order: 1 }]);
  await Promise.all([
    entities.StudyPlan.update(newPlan.id, { status: "complete" }),
    entities.StudyPlan.update(newPlan.id, { verse_count: 1 }),
  ]);
  await entities.StudyPlan.delete(first.id);
  await assert.rejects(entities.StudyVerse.replaceForPlan(first.id, []), { status: 404 });
  assert.equal(entries.get(dbKey), legacySnapshot, "a rejected localStorage write leaves the original data intact");
} finally {
  await acceptingPlans.close();
}

const reopened = await createTestServer();
try {
  const { localEntities: entities } = await reopened.ssrLoadModule("/src/api/localEntities.js");
  await assert.rejects(entities.StudyPlan.get(first.id), { status: 404 });
  const restored = await entities.StudyPlan.get(newPlan.id);
  assert.equal(restored.status, "complete");
  assert.equal(restored.verse_count, 1);
  assert.equal((await entities.StudyVerse.listForPlan(newPlan.id))[0].reference, "John 3:16");
  assert.equal((await entities.StudyVerse.listForPlan(second.id))[0].reference, "Unrelated passage");
} finally {
  await reopened.close();
  delete globalThis.indexedDB;
  delete globalThis.window;
}

console.log("study-plan-research: ok");
