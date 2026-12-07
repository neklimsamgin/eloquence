"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import UploadPanel, { ProcessingView } from "@/components/phonetics/UploadPanel";
import AnalysisView from "@/components/phonetics/AnalysisView";
import { toast } from "sonner";
import { RotateCcw } from "lucide-react";
import type { Analysis, AnalysisMeta } from "@/lib/phonetics-types";

export default function Home() {
  const [analyses, setAnalyses] = useState<AnalysisMeta[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [meta, setMeta] = useState<AnalysisMeta | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [remeasuring, setRemeasuring] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refreshList = useCallback(async () => {
    try {
      const res = await fetch("/api/analyses");
      const data = await res.json();
      if (Array.isArray(data.analyses)) setAnalyses(data.analyses);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    refreshList();
  }, [refreshList]);

  const loadFull = useCallback(async (id: string) => {
    const res = await fetch(`/api/analyses/${id}?full=1`);
    if (!res.ok) throw new Error("failed to load analysis data");
    setAnalysis(await res.json());
  }, []);

  // poll the opened analysis until it finishes
  useEffect(() => {
    if (!openId) {
      setMeta(null);
      setAnalysis(null);
      return;
    }
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await fetch(`/api/analyses/${openId}`);
        if (!res.ok) throw new Error("not found");
        const m: AnalysisMeta = await res.json();
        if (cancelled) return;
        setMeta(m);
        if (m.status === "done" && !analysis) {
          await loadFull(openId);
          refreshList();
        }
        if (m.status === "error") {
          refreshList();
        }
      } catch {
        /* transient */
      }
    };
    poll();
    pollRef.current = setInterval(() => {
      if (!cancelled && (!analysis || meta?.status !== "done")) poll();
    }, 1500);
    return () => {
      cancelled = true;
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [openId, analysis, meta?.status, loadFull, refreshList]);

  const openAnalysis = useCallback((id: string) => {
    setAnalysis(null);
    setOpenId(id);
  }, []);

  const remeasure = useCallback(
    async (hz: number) => {
      if (!openId) return;
      setRemeasuring(true);
      try {
        const res = await fetch(`/api/analyses/${openId}/remeasure`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ maxFormantHz: hz }),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || "remeasure failed");
        }
        await loadFull(openId);
        toast.success(`Re-measured with a ${hz} Hz formant ceiling`);
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "remeasure failed");
      } finally {
        setRemeasuring(false);
      }
    },
    [openId, loadFull]
  );

  // re-run a failed analysis from its saved original upload
  const retry = useCallback(
    async (id: string) => {
      setRetrying(true);
      try {
        const res = await fetch(`/api/analyses/${id}/retry`, { method: "POST" });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || "retry failed");
        setAnalysis(null);
        setMeta((m) =>
          m && m.id === id ? { ...m, status: "processing", stage: "starting", progress: 0, error: null } : m
        );
        refreshList();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "retry failed");
      } finally {
        setRetrying(false);
      }
    },
    [refreshList]
  );

  const back = useCallback(() => {
    setOpenId(null);
    setAnalysis(null);
    setMeta(null);
    refreshList();
  }, [refreshList]);

  let body: React.ReactNode;
  if (openId && analysis && meta?.status === "done") {
    body = (
      <AnalysisView
        analysis={analysis}
        filename={meta.filename}
        onBack={back}
        onRemeasure={remeasure}
        remeasuring={remeasuring}
      />
    );
  } else if (openId && meta && (meta.status === "processing" || meta.status === "queued")) {
    body = <ProcessingView meta={meta} />;
  } else if (openId && meta?.status === "error") {
    body = (
      <div className="max-w-xl mx-auto space-y-3 text-center pt-8">
        <p className="text-red-700 font-medium">Analysis failed</p>
        <p className="text-sm text-slate-600">{meta.error}</p>
        <div className="flex items-center justify-center gap-5 pt-1">
          <button
            className="inline-flex items-center gap-1.5 text-teal-700 hover:underline text-sm disabled:opacity-50"
            onClick={() => retry(openId)}
            disabled={retrying}
          >
            <RotateCcw className={`h-4 w-4 ${retrying ? "animate-spin" : ""}`} aria-hidden />
            {retrying ? "retrying…" : "retry analysis"}
          </button>
          <span className="text-slate-300">|</span>
          <button className="text-teal-700 hover:underline text-sm" onClick={back}>
            back to upload
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <UploadPanel
        analyses={analyses}
        onOpen={openAnalysis}
        onListChanged={refreshList}
        onRetry={retry}
      />
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <main className="flex-1 w-full max-w-[1400px] mx-auto px-4 sm:px-6 py-6">{body}</main>
      <footer className="mt-auto border-t border-slate-200 bg-white">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 text-[11px] text-slate-400 flex flex-wrap gap-x-4 gap-y-1 justify-between">
          <span>
            Eloquence — acoustic analysis with Praat (Boersma &amp; Weenink) via
            praat-parselmouth · phoneme alignment with wav2vec2-espeak (Xu et al. 2022) ·
            transcription with faster-whisper (local, offline) · G2P with espeak-ng · reference vowels from
            Peterson &amp; Barney (1952)
          </span>
          <span>English (RP) · not a substitute for expert phonetic judgement</span>
        </div>
      </footer>
    </div>
  );
}
