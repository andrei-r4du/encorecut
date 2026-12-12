"use client";

import { useMemo, useState } from "react";
import { Download, Search, Users } from "lucide-react";
import type { ClipJob } from "@/lib/schema";

interface FanCrmTabProps {
  jobs: ClipJob[];
  compact?: boolean;
}

export function FanCrmTab({ jobs, compact = false }: FanCrmTabProps) {
  const [query, setQuery] = useState("");
  const [artistFilter, setArtistFilter] = useState("ALL");

  const eligibleJobs = useMemo(
    () =>
      jobs.filter((j) => {
        if (!j.fan.ugc_consent) return false;
        if (j.meta?.rejected) return false;
        if (j.status === "failed") return false;
        if (!j.fan.contact.trim()) return false;
        return true;
      }),
    [jobs]
  );

  const artists = useMemo(() => {
    const map = new Map<string, string>();
    for (const j of eligibleJobs) {
      const name = j.audio_match.artist.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (!map.has(key)) map.set(key, name);
    }
    return ["ALL", ...Array.from(map.values())];
  }, [eligibleJobs]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return eligibleJobs.filter((j) => {
      if (
        artistFilter !== "ALL" &&
        j.audio_match.artist.trim().toLowerCase() !==
          artistFilter.trim().toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      return (
        j.fan.contact.toLowerCase().includes(q) ||
        j.audio_match.artist.toLowerCase().includes(q) ||
        j.audio_match.track_title.toLowerCase().includes(q) ||
        j.fan.stage_qr.toLowerCase().includes(q) ||
        (j.meta?.stage_label ?? "").toLowerCase().includes(q)
      );
    });
  }, [artistFilter, eligibleJobs, query]);

  const uniqueFanCount = useMemo(() => {
    const contacts = new Set<string>();
    for (const j of filtered) {
      contacts.add(j.fan.contact.trim().toLowerCase());
    }
    return contacts.size;
  }, [filtered]);

  const handleExportCsv = () => {
    if (filtered.length === 0) return;
    const header = [
      "job_id",
      "fan_contact",
      "channel",
      "artist_filmed",
      "track_title",
      "stage_qr",
      "ugc_consent",
      "viral_score",
      "status",
      "created_at",
    ];

    const escapeCsv = (val: unknown) => {
      const str = String(val ?? "");
      if (str.includes(",") || str.includes('"') || str.includes("\n")) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const rows = filtered.map((j) =>
      [
        j.job_id,
        j.fan.contact,
        j.fan.channel,
        j.audio_match.artist,
        j.audio_match.track_title,
        j.fan.stage_qr,
        j.fan.ugc_consent,
        j.video_analysis.viral_score,
        j.status,
        j.meta?.created_at ?? "",
      ]
        .map(escapeCsv)
        .join(",")
    );

    const csv = [header.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const suffix =
      artistFilter === "ALL"
        ? "all-artists"
        : artistFilter.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    a.download = `encorecut-fan-crm-${suffix}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className={`glass-panel ${compact ? "p-4 sm:p-5" : "p-6"}`}>
      <div className={`flex flex-wrap items-end justify-between gap-3 ${compact ? "mb-4" : "mb-6"}`}>
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[10px] font-semibold tracking-[0.2em] uppercase text-[#7DD3FC]">
            <Users className="h-3.5 w-3.5 shrink-0" />
            Opted-In Live Audience
          </div>
          <h2 className={`mt-1 font-bold text-[#F5F7FB] ${compact ? "text-base" : "text-xl"}`}>
            Artist-Tagged Fan CRM
          </h2>
          <p className="mt-0.5 font-mono-tech text-[11px] text-[#9AA3B2]">
            {uniqueFanCount} unique {uniqueFanCount === 1 ? "contact" : "contacts"}{" "}
            • {filtered.length} opted-in {filtered.length === 1 ? "clip" : "clips"}
          </p>
        </div>

        <button
          type="button"
          disabled={filtered.length === 0}
          onClick={handleExportCsv}
          className="liquid-cta inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold uppercase transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Download className="h-3.5 w-3.5 shrink-0" />
          Export Targeted CSV ({filtered.length})
        </button>
      </div>

      {/* Clean Search & Artist Filter */}
      <div className="mb-5 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#667085]" />
          <input
            type="text"
            aria-label="Search Fan CRM"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              compact
                ? "Search contact, artist, stage..."
                : "Search by contact, artist, track, or stage..."
            }
            className="w-full rounded-full border border-white/12 bg-white/5 py-2 pr-4 pl-10 text-xs text-[#F5F7FB] placeholder-[#667085] focus:border-[#7DD3FC] focus:outline-none sm:text-sm"
          />
        </div>

        <select
          aria-label="Filter CRM by Artist"
          value={artistFilter}
          onChange={(e) => setArtistFilter(e.target.value)}
          className="rounded-full border border-white/12 bg-white/5 px-3.5 py-2 text-xs text-[#F5F7FB] focus:border-[#7DD3FC] focus:outline-none sm:text-sm"
        >
          {artists.map((a) => (
            <option
              key={a}
              value={a}
              className="bg-[#0F131C] text-[#F5F7FB]"
            >
              {a === "ALL" ? "All Artists" : a}
            </option>
          ))}
        </select>
      </div>

      {/* Compact Stacked Cards in Moon Workspace vs Full Table */}
      {filtered.length === 0 ? (
        <div className="glass-inset py-10 text-center text-xs text-[#9AA3B2]">
          No opted-in fan contacts match the current filter.
        </div>
      ) : compact ? (
        <div className="space-y-2.5">
          {filtered.map((job) => (
            <div
              key={job.job_id}
              className="glass-inset flex items-center justify-between gap-3 px-3.5 py-3"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono-tech truncate text-xs font-bold text-[#F5F7FB]">
                    {job.fan.contact}
                  </span>
                  <span className="rounded-full border border-white/12 bg-white/5 px-2 py-0.5 font-mono-tech text-[9px] font-semibold uppercase text-[#9AA3B2]">
                    {job.fan.channel}
                  </span>
                </div>
                <div className="mt-1 truncate text-xs text-[#9AA3B2]">
                  <span className="font-semibold text-[#F5F7FB]">
                    {job.audio_match.artist}
                  </span>{" "}
                  — {job.audio_match.track_title}
                </div>
                <div className="mt-0.5 font-mono-tech text-[10px] text-[#667085]">
                  {job.meta?.stage_label ?? job.fan.stage_qr}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono-tech text-lg font-bold text-[#D9FF00]">
                  {job.status === "processing"
                    ? "…"
                    : job.video_analysis.viral_score}
                </div>
                <div className="font-mono-tech text-[9px] uppercase text-[#667085]">
                  {job.status === "processing" ? "live" : "viral"}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-white/10 text-[11px] font-semibold uppercase tracking-wider text-[#9AA3B2]">
                <th className="py-3 pr-4">Fan Contact</th>
                <th className="py-3 px-4">Channel</th>
                <th className="py-3 px-4">Artist Filmed</th>
                <th className="py-3 px-4">Stage</th>
                <th className="py-3 pl-4 text-right">Score</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/8 text-sm">
              {filtered.map((job) => (
                <tr key={job.job_id} className="hover:bg-white/[0.03]">
                  <td className="font-mono-tech py-4 pr-4 font-semibold text-[#F5F7FB]">
                    {job.fan.contact}
                  </td>
                  <td className="py-4 px-4 text-xs font-medium uppercase text-[#9AA3B2]">
                    {job.fan.channel}
                  </td>
                  <td className="py-4 px-4">
                    <div className="font-semibold text-[#F5F7FB]">
                      {job.audio_match.artist}
                    </div>
                    <div className="text-xs text-[#9AA3B2]">
                      {job.audio_match.track_title}
                    </div>
                  </td>
                  <td className="py-4 px-4 text-xs text-[#9AA3B2]">
                    {job.meta?.stage_label ?? job.fan.stage_qr}
                  </td>
                  <td className="font-mono-tech py-4 pl-4 text-right font-bold text-[#D9FF00]">
                    {job.status === "processing"
                      ? "…"
                      : job.video_analysis.viral_score}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
