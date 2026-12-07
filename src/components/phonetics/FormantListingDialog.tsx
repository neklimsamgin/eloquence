"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Copy, Download, LoaderCircle } from "lucide-react";
import type { FormantListing } from "@/lib/phonetics-types";

const LISTING_UNDEFINED = "--undefined--";

function listingCellText(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return LISTING_UNDEFINED;
  return v.toFixed(2);
}

/** Tab-separated listing, the format Praat's Info window shows for "Listing". */
function listingText(l: FormantListing): string {
  const header = ["time(s)"];
  for (let n = 1; n <= 5; n++) header.push(`F${n}(Hz)`, `B${n}(Hz)`);
  const lines = [header.join("\t")];
  for (const fr of l.frames) {
    const row = [fr.t.toFixed(6)];
    for (let n = 0; n < 5; n++) row.push(listingCellText(fr.f[n]), listingCellText(fr.b[n]));
    lines.push(row.join("\t"));
  }
  return lines.join("\n");
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fetched whenever the dialog is open; identity of the listing itself. */
  fetchUrl: string;
  /** Changes whenever the underlying data changes (word / interval / ceiling). */
  cacheKey: string;
  title: string;
  /** e.g. 'inside the word' / 'inside the selected interval' */
  scopeLabel: string;
  /** Fallback ceiling shown in the description before data arrives. */
  fallbackFormantMax: number;
  /** File-name stem for the .txt download. */
  downloadStem: string;
  onPlayRange: (t: number, stopT: number) => void;
};

/**
 * Praat-style "Formant listing" pop-up: one row per analysis frame with
 * time(s), F1..F5 and bandwidths B1..B5 in Hz — exactly what Praat's Listing
 * button shows. Shared by the word popup (word window), the interval
 * selection on the word window and the interval selection on the main window.
 */
export default function FormantListingDialog({
  open, onOpenChange, fetchUrl, cacheKey, title, scopeLabel,
  fallbackFormantMax, downloadStem, onPlayRange,
}: Props) {
  type ListingState = { key: string; listing: FormantListing | null; error: string | null };
  const [state, setState] = useState<ListingState>({ key: "", listing: null, error: null });

  // loading is derived: the dialog is open but this listing was not loaded yet
  const loading = open && state.key !== cacheKey;
  const listing = state.key === cacheKey ? state.listing : null;
  const error = state.key === cacheKey ? state.error : null;

  // fetch the listing whenever the dialog is open for this scope / ceiling
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const key = cacheKey;
    fetch(fetchUrl)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("listing unavailable"))))
      .then((d: FormantListing) => {
        if (!cancelled) setState({ key, listing: d, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setState({ key, listing: null, error: "Could not load the formant listing." });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, cacheKey, fetchUrl]);

  const copyListing = useCallback(async () => {
    if (!listing) return;
    try {
      await navigator.clipboard.writeText(listingText(listing));
      toast.success("Formant listing copied to the clipboard");
    } catch {
      toast.error("Could not copy — use the .txt download instead");
    }
  }, [listing]);

  const downloadListing = useCallback(() => {
    if (!listing) return;
    const blob = new Blob([listingText(listing)], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${downloadStem}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }, [listing, downloadStem]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Praat “To Formant (burg)”: {(listing?.meta.numFormants ?? 5)} formants,
            ceiling {(listing?.formantMax ?? fallbackFormantMax)} Hz, window{" "}
            {(listing?.meta.window ?? 0.025).toFixed(3)} s, pre-emphasis{" "}
            {(listing?.meta.preEmphasis ?? 50)} Hz, time step{" "}
            {((listing?.meta.timeStep ?? 0.00625) * 1000).toFixed(2)} ms. One row per
            analysis frame — exactly what Praat’s “Listing” button shows. Click a row to
            play from that time.
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="flex items-center justify-center py-12 gap-2 text-sm text-slate-500">
            <LoaderCircle className="h-4 w-4 animate-spin text-teal-700" aria-hidden />
            Measuring formants…
          </div>
        ) : error ? (
          <div className="py-12 text-center text-sm text-red-600">{error}</div>
        ) : listing ? (
          <div className="min-h-0 flex-1 overflow-auto rounded-md border border-slate-200">
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="sticky top-0 bg-slate-100 z-10">
                <tr>
                  <th className="px-2 py-1.5 text-left font-semibold text-slate-600 border-b border-slate-200 whitespace-nowrap">
                    time(s)
                  </th>
                  {Array.from({ length: 5 }, (_, n) => (
                    <Fragment key={n}>
                      <th className="px-2 py-1.5 text-right font-semibold text-slate-600 border-b border-slate-200 whitespace-nowrap">
                        F{n + 1}(Hz)
                      </th>
                      <th className="px-2 py-1.5 text-right font-semibold text-slate-600 border-b border-slate-200 whitespace-nowrap">
                        B{n + 1}(Hz)
                      </th>
                    </Fragment>
                  ))}
                </tr>
              </thead>
              <tbody>
                {listing.frames.map((fr, i) => {
                  const inScope =
                    listing.wordStart != null &&
                    listing.wordEnd != null &&
                    fr.t >= listing.wordStart &&
                    fr.t <= listing.wordEnd;
                  return (
                    <tr
                      key={i}
                      className={`cursor-pointer border-b border-slate-100 hover:bg-slate-100 ${
                        inScope ? "bg-teal-50/50" : ""
                      }`}
                      onClick={() => onPlayRange(fr.t, listing.t1)}
                      title={`Play from ${fr.t.toFixed(3)} s`}
                    >
                      <td className="px-2 py-1 text-left text-slate-500 whitespace-nowrap">{fr.t.toFixed(6)}</td>
                      {Array.from({ length: 5 }, (_, n) => (
                        <Fragment key={n}>
                          <td className="px-2 py-1 text-right text-slate-800 whitespace-nowrap">
                            {fr.f[n] == null ? (
                              <span className="text-slate-300">{LISTING_UNDEFINED}</span>
                            ) : (
                              fr.f[n]!.toFixed(2)
                            )}
                          </td>
                          <td className="px-2 py-1 text-right text-slate-500 whitespace-nowrap">
                            {fr.b[n] == null ? (
                              <span className="text-slate-300">{LISTING_UNDEFINED}</span>
                            ) : (
                              fr.b[n]!.toFixed(2)
                            )}
                          </td>
                        </Fragment>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
        <DialogFooter className="sm:justify-between gap-2 items-center">
          <span className="text-[11px] text-slate-400">
            {listing?.wordStart != null
              ? `Shaded rows are ${scopeLabel}; `
              : `Rows are ${scopeLabel}; `}
            “{LISTING_UNDEFINED}” means no formant was found in that frame (as Praat
            reports).
          </span>
          <div className="flex gap-2 shrink-0">
            <Button size="sm" variant="outline" onClick={copyListing} disabled={!listing}>
              <Copy className="h-4 w-4 mr-1" aria-hidden />
              Copy
            </Button>
            <Button size="sm" variant="outline" onClick={downloadListing} disabled={!listing}>
              <Download className="h-4 w-4 mr-1" aria-hidden />
              .txt
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
