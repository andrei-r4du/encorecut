"use client";

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, Smartphone, X } from "lucide-react";
import { sanitizeExternalUrl } from "@/components/security/sanitize";

interface StageQrModalProps {
  open: boolean;
  onClose: () => void;
  stageQr: string;
  stageName: string;
}

export function StageQrModal({
  open,
  onClose,
  stageQr,
  stageName,
}: StageQrModalProps) {
  const [lanInfo, setLanInfo] = useState<{
    ip: string;
    port: string;
    stageUrl: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch(`/api/system/network?stage=${encodeURIComponent(stageQr)}`)
      .then((r) => r.json())
      .then((data) => {
        if (active) setLanInfo(data);
      })
      .catch(() => {
        if (active && typeof window !== "undefined") {
          setLanInfo({
            ip: window.location.hostname,
            port: window.location.port || "3000",
            stageUrl: `${window.location.origin}/stage/${encodeURIComponent(stageQr)}`,
          });
        }
      });
    return () => {
      active = false;
    };
  }, [open, stageQr]);

  if (!open) return null;

  const encodedStageQr = encodeURIComponent(stageQr);
  const fallbackStageUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/stage/${encodedStageQr}`
      : `http://127.0.0.1:3000/stage/${encodedStageQr}`;
  const targetUrl = sanitizeExternalUrl(lanInfo?.stageUrl) ?? fallbackStageUrl;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(targetUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Stage QR for ${stageName}`}
      data-covers-scene="mobile"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
    >
      <div className="glass-modal w-full max-w-md rounded-3xl p-6">
        <div className="flex items-center justify-between pb-4">
          <div>
            <div className="text-[11px] font-medium tracking-[0.18em] uppercase text-[#7DD3FC]">
              Stage QR Access
            </div>
            <h3 className="mt-0.5 text-lg font-bold tracking-tight text-[#F5F7FB]">
              {stageName}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="glass-pill rounded-full p-2 text-[#9AA3B2] hover:text-white transition-colors cursor-pointer"
            aria-label="Close Stage QR Modal"
          >
            <X className="pointer-events-none h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col items-center gap-5 pt-2">
          <p className="text-center text-sm text-[#9AA3B2]">
            Scan from any phone on the same Wi-Fi or hotspot to open this stage
            directly—no app install required.
          </p>

          <div className="rounded-2xl border border-white/25 bg-white p-4 shadow-2xl">
            <QRCodeSVG
              value={targetUrl}
              size={220}
              bgColor="#FFFFFF"
              fgColor="#090B10"
              level="M"
            />
          </div>

          <div className="glass-inset flex w-full items-center justify-between gap-2 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <Smartphone className="h-4 w-4 shrink-0 text-[#7DD3FC]" />
              <span className="font-mono-tech truncate text-xs text-[#F5F7FB]">
                {targetUrl}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="flex shrink-0 items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-[#F5F7FB] hover:bg-white hover:text-[#090B10] transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" /> Copy
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
