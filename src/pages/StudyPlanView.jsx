import React, { useEffect, useRef, useState } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { ArrowLeft, Loader2, FlaskConical } from "lucide-react";
import NotebookItemActions from "@/components/NotebookItemActions";
import VerseCard from "@/components/study/VerseCard";
import { runStudyResearch } from "@/lib/studyPlanResearch";

const PAGE_SIZE = 40;

export default function StudyPlanView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [plan, setPlan] = useState(null);
  const [verses, setVerses] = useState([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [passageError, setPassageError] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState("");
  const [shown, setShown] = useState(PAGE_SIZE);
  const recoveredPlans = useRef(new Set());

  async function loadAll() {
    try {
      const p = await base44.entities.StudyPlan.get(id);
      if (!p) {
        setNotFound(true);
        return;
      }
      try {
        const v = await base44.entities.StudyVerse.listForPlan(id);
        setVerses(v || []);
        setPassageError("");
      } catch {
        setPassageError("The plan opened, but its saved passages could not be loaded.");
      }
      setPlan(p);
    } catch {
      setNotFound(true);
    } finally {
      setLoading(false);
    }
  }

  async function handleRetry() {
    if (!plan || retrying) return;
    setRetrying(true);
    setRetryError("");
    try {
      await base44.entities.StudyPlan.update(id, { status: "researching" });
      setPlan({ ...plan, status: "researching" });
      runStudyResearch(plan, plan.study_query || plan.topic);
    } catch (error) {
      setRetryError(error?.message || "Could not restart research. Try again.");
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    setShown(PAGE_SIZE);
    setVerses([]);
    setPassageError("");
    setRetryError("");
    setLoading(true);
    setNotFound(false);
    loadAll();
  }, [id]);

  useEffect(() => {
    if (plan?.id !== id || plan.status !== "researching") return;
    void runStudyResearch(plan);
    // Scripture hits land first; poll quickly so the plan fills while extended texts finish.
    const t = setInterval(loadAll, 1200);
    return () => clearInterval(t);
  }, [id, plan?.id, plan?.status]);

  useEffect(() => {
    if (loading || passageError || plan?.id !== id || plan.status !== "complete" || !plan.verse_count || verses.length) return;
    if (recoveredPlans.current.has(id)) return;
    recoveredPlans.current.add(id);
    void handleRetry();
  }, [id, loading, passageError, plan, verses.length]);

  if (loading)
    return (
      <div className="flex justify-center py-24">
        <Loader2 className="w-8 h-8 animate-spin text-[#b08d3c]" />
      </div>
    );

  if (notFound)
    return (
      <div className="text-center py-24">
        <p className="font-display text-2xl text-[#2b2620] mb-4">Study plan not found.</p>
        <Link to="/notebook">
          <Button>Back to study plans</Button>
        </Link>
      </div>
    );

  const ordered = [
    ...verses.filter((verse) => verse.source === "canon"),
    ...verses.filter((verse) => verse.source !== "canon"),
  ];
  const visible = ordered.slice(0, shown);
  const planExportBody = () =>
    ordered.map((v) => `${v.reference || ""}\n${v.text || ""}`)
      .filter(Boolean)
      .join("\n\n");

  return (
    <div>
      <Link to="/notebook" className="inline-flex items-center gap-1.5 text-sm text-[#8a7f6f] hover:text-[#2b2620] mb-4">
        <ArrowLeft className="w-4 h-4" /> All study plans
      </Link>
      <header className="mb-8">
        <h1 className="font-display text-4xl text-[#2b2620] capitalize mb-2">{plan.topic}</h1>
        <div className="flex flex-wrap items-center gap-4 mt-3 text-sm text-[#8a7f6f]">
          <span>
            {verses.length} passage{verses.length === 1 ? "" : "s"}
            {shown < verses.length ? ` · showing ${shown}` : ""}
          </span>
          <NotebookItemActions
            kind="Study plan"
            item={plan}
            text={() =>
              [
                `The Truth — Study plan`,
                plan.topic ? `Topic: ${plan.topic}` : "",
                plan.status ? `Status: ${plan.status}` : "",
                "",
                planExportBody(),
              ]
                .filter((line) => line != null)
                .join("\n")
                .trim() + "\n"
            }
            onDelete={async () => {
              await base44.entities.StudyVerse.deleteMatching({ plan_id: id });
              await base44.entities.StudyPlan.delete(id);
              navigate("/notebook");
            }}
          />
        </div>
        {plan.status === "complete" && plan.derivatives && verses.length > 0 && (
          <button type="button" className="truth-btn-sm mt-3" onClick={handleRetry} disabled={retrying}>
            Rebuild plan
          </button>
        )}
      </header>

      {plan.status === "researching" && (
        <div className="flex items-center gap-2 text-[#b08d3c] mb-6">
          <Loader2 className="w-4 h-4 animate-spin" /> Searching the texts… first search may take a moment while the books load.
        </div>
      )}
      {retryError && <p role="alert" className="mb-6 text-[#7a2e2e]">{retryError}</p>}
      {passageError && (
        <div role="alert" className="mb-6 text-[#7a2e2e]">
          <p>{passageError}</p>
          <button type="button" className="truth-btn-sm mt-2" onClick={loadAll}>Reload passages</button>
        </div>
      )}
      {!passageError && plan.status === "complete" && verses.length === 0 && (
        <div className="py-12 text-center text-[#8a7f6f]">
          <p>{plan.verse_count > 0 ? "This plan is missing its saved passages." : "No passages were found for this topic."}</p>
          {plan.verse_count > 0 && (
            <button type="button" className="truth-btn-sm mt-4" onClick={handleRetry} disabled={retrying}>Rebuild plan</button>
          )}
        </div>
      )}
      {plan.status === "failed" && (
        <div className="text-center py-12">
          <p className="text-[#7a2e2e] mb-4">
            {plan.description || "Research could not finish. Please try again."}
          </p>
          <Button onClick={handleRetry} disabled={retrying}>
            {retrying ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null} Try again
          </Button>
        </div>
      )}

      <div className="bg-white/60 rounded-2xl border border-[#e8ddc7] px-5 sm:px-8">
        {visible.map((v, i) => (
          <React.Fragment key={v.id || i}>
            {(i === 0 || (v.source !== "canon" && visible[i - 1]?.source === "canon")) && (
              <h2 className="font-display text-2xl text-[#2b2620] pt-5">
                {v.source === "canon" ? "Scripture passages" : "Supporting texts and records"}
              </h2>
            )}
            <VerseCard verse={v} index={i} topic={plan.topic} />
          </React.Fragment>
        ))}
        {shown < verses.length ? (
          <div className="py-6 text-center">
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE_SIZE)}
              className="truth-btn-sm h-10 px-4"
            >
              Further passages · {Math.min(PAGE_SIZE, verses.length - shown)} more
              {verses.length - shown > PAGE_SIZE ? ` (${verses.length - shown} remaining)` : ""}
            </button>
          </div>
        ) : null}
      </div>

      <div className="mt-8 text-center">
        <Link to="/evidence">
          <Button variant="outline" className="border-[#b08d3c]/40 text-[#7a2e2e]">
            <FlaskConical className="w-4 h-4 mr-2" /> Browse all empirical evidence
          </Button>
        </Link>
      </div>
    </div>
  );
}
