"use client";

import { useEffect, useState } from "react";
import { Loader2, Sparkles, UserPlus, LogIn, X } from "lucide-react";
import {
  HANDLE_REGEX,
  normalizeHandle,
  type PublicSocialUser,
  type UserBadge,
} from "@/lib/social/schema";

export interface AuthSessionResponse {
  authenticated: boolean;
  user: PublicSocialUser | null;
  likedPostIds: string[];
  bookmarkedPostIds: string[];
  followingUserIds: string[];
  demoAccount?: {
    handle: string;
    displayName: string;
    badge: UserBadge;
  } | null;
}

interface AuthSheetModalProps {
  open: boolean;
  initialMode?: "login" | "register";
  reason?: string | null;
  demoAccount?: {
    handle: string;
    displayName: string;
    badge: UserBadge;
  } | null;
  onClose: () => void;
  onAuthSuccess: (data: AuthSessionResponse) => void;
}

export function AuthSheetModal({
  open,
  initialMode = "login",
  reason,
  demoAccount,
  onClose,
  onAuthSuccess,
}: AuthSheetModalProps) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [badge, setBadge] = useState<UserBadge>("creator");
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    handle?: string;
    displayName?: string;
    password?: string;
  }>({});

  // Reset stale inputs and validation errors whenever modal opens or closes
  useEffect(() => {
    setMode(initialMode);
    setHandle("");
    setDisplayName("");
    setPassword("");
    setBadge("creator");
    setBusy(false);
    setDemoBusy(false);
    setError(null);
    setFieldErrors({});
  }, [open, initialMode]);

  if (!open) return null;

  const normalizedHandle = normalizeHandle(handle);

  const validateFields = (): boolean => {
    const nextErrors: {
      handle?: string;
      displayName?: string;
      password?: string;
    } = {};

    if (!normalizedHandle) {
      nextErrors.handle = "Enter your creator handle (e.g. @alex_frontrow).";
    } else if (!HANDLE_REGEX.test(normalizedHandle)) {
      nextErrors.handle =
        "Handle must be 3–24 lowercase letters, numbers, or underscores.";
    }

    if (mode === "register") {
      const trimmedName = displayName.trim();
      if (!trimmedName) {
        nextErrors.displayName = "Enter a display name.";
      } else if (trimmedName.length > 48) {
        nextErrors.displayName = "Display name must be at most 48 characters.";
      }
    }

    if (!password) {
      nextErrors.password = "Enter your password.";
    } else if (mode === "register" && password.length < 6) {
      nextErrors.password = "Password must be at least 6 characters.";
    } else if (password.length > 128) {
      nextErrors.password = "Password must be at most 128 characters.";
    }

    setFieldErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!validateFields()) {
      return;
    }
    setBusy(true);
    try {
      const endpoint =
        mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const payload =
        mode === "register"
          ? {
              handle: normalizedHandle,
              displayName: displayName.trim(),
              password,
              badge,
            }
          : { handle: normalizedHandle, password };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as AuthSessionResponse & {
        error?: string;
      };
      if (!res.ok || !data.user) {
        throw new Error(data.error || "Authentication failed.");
      }
      onAuthSuccess(data);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleQuickDemo = async () => {
    setError(null);
    setDemoBusy(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ demo: true }),
      });
      const data = (await res.json()) as AuthSessionResponse & {
        error?: string;
      };
      if (!res.ok || !data.user) {
        throw new Error(data.error || "Quick Demo Login failed.");
      }
      onAuthSuccess(data);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Quick Demo Login failed."
      );
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-md sm:items-center sm:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="EncoreCut Account Sign In"
    >
      <div
        className="w-full max-w-md border-t border-white/15 bg-[#07070A]/96 px-6 pt-5 pb-7 text-[#F7F7F2] sm:rounded-3xl sm:border sm:border-white/15 sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="font-mono-tech text-[10px] font-bold tracking-[0.22em] uppercase text-[#00E5FF]">
              PULSE FEED · ACCOUNT
            </div>
            <h2 className="mt-1 text-xl font-bold tracking-tight text-[#F7F7F2]">
              {mode === "register"
                ? "Create Creator Account"
                : "Sign In to EncoreCut"}
            </h2>
            {reason && (
              <p className="mt-1 text-xs text-[#D9FF00]">{reason}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in sheet"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-white/12 text-[#9CA3AF] transition-colors hover:border-white/30 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 1-Click Quick Demo Login (shown only when enabled by /api/auth/me) */}
        {demoAccount && (
          <button
            type="button"
            onClick={() => void handleQuickDemo()}
            disabled={demoBusy || busy}
            className="mt-5 flex w-full items-center justify-between gap-3 rounded-2xl border border-[#D9FF00]/45 bg-[#D9FF00]/10 px-4 py-3 text-left transition-all hover:bg-[#D9FF00]/18 disabled:opacity-50 cursor-pointer"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-mono-tech text-[10px] font-bold tracking-[0.16em] uppercase text-[#D9FF00]">
                <Sparkles className="h-3.5 w-3.5 shrink-0" />
                <span>1-Click Quick Demo Login</span>
              </div>
              <div className="mt-0.5 truncate text-xs text-[#F7F7F2]/85">
                Jump in instantly as{" "}
                <span className="font-semibold text-white">
                  @{demoAccount.handle}
                </span>{" "}
                ({demoAccount.displayName})
              </div>
            </div>
            {demoBusy ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#D9FF00]" />
            ) : (
              <span className="shrink-0 font-mono-tech text-[10px] font-bold uppercase text-[#D9FF00]">
                Enter →
              </span>
            )}
          </button>
        )}

        {/* Mode Switcher */}
        <div className="mt-5 flex items-center gap-5 border-b border-white/10">
          <button
            type="button"
            onClick={() => {
              setMode("login");
              setError(null);
              setFieldErrors({});
            }}
            className={`pb-2.5 font-mono-tech text-[11px] font-bold tracking-[0.16em] uppercase transition-colors cursor-pointer ${
              mode === "login"
                ? "border-b-2 border-[#00E5FF] text-[#00E5FF]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            Log In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("register");
              setError(null);
              setFieldErrors({});
            }}
            className={`pb-2.5 font-mono-tech text-[11px] font-bold tracking-[0.16em] uppercase transition-colors cursor-pointer ${
              mode === "register"
                ? "border-b-2 border-[#D9FF00] text-[#D9FF00]"
                : "text-[#9CA3AF] hover:text-white"
            }`}
          >
            Sign Up
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="auth-handle-input"
                className="block font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]"
              >
                Handle
              </label>
              {mode === "register" && (
                <span className="font-mono-tech text-[9px] text-[#636878]">
                  3–24 chars: a-z, 0-9, _
                </span>
              )}
            </div>
            <input
              id="auth-handle-input"
              type="text"
              autoComplete="username"
              aria-invalid={Boolean(fieldErrors.handle)}
              aria-describedby={
                fieldErrors.handle ? "auth-handle-error" : undefined
              }
              value={handle}
              onChange={(e) => {
                setHandle(e.target.value);
                if (fieldErrors.handle) {
                  setFieldErrors((prev) => ({ ...prev, handle: undefined }));
                }
                if (error) setError(null);
              }}
              placeholder="@your_handle"
              className={`mt-1 w-full border-b bg-transparent py-2 font-mono-tech text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:outline-none sm:text-sm ${
                fieldErrors.handle
                  ? "border-[#FF4D1C] focus:border-[#FF4D1C]"
                  : "border-white/20 focus:border-[#00E5FF]"
              }`}
            />
            {fieldErrors.handle && (
              <p
                id="auth-handle-error"
                role="alert"
                className="mt-1.5 text-[11px] text-[#FF4D1C]"
              >
                {fieldErrors.handle}
              </p>
            )}
          </div>

          {mode === "register" && (
            <>
              <div>
                <label
                  htmlFor="auth-displayname-input"
                  className="block font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]"
                >
                  Display Name
                </label>
                <input
                  id="auth-displayname-input"
                  type="text"
                  aria-invalid={Boolean(fieldErrors.displayName)}
                  aria-describedby={
                    fieldErrors.displayName
                      ? "auth-displayname-error"
                      : undefined
                  }
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    if (fieldErrors.displayName) {
                      setFieldErrors((prev) => ({
                        ...prev,
                        displayName: undefined,
                      }));
                    }
                    if (error) setError(null);
                  }}
                  placeholder="Alex Rivera"
                  className={`mt-1 w-full border-b bg-transparent py-2 text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:outline-none sm:text-sm ${
                    fieldErrors.displayName
                      ? "border-[#FF4D1C] focus:border-[#FF4D1C]"
                      : "border-white/20 focus:border-[#D9FF00]"
                  }`}
                />
                {fieldErrors.displayName && (
                  <p
                    id="auth-displayname-error"
                    role="alert"
                    className="mt-1.5 text-[11px] text-[#FF4D1C]"
                  >
                    {fieldErrors.displayName}
                  </p>
                )}
              </div>

              <div>
                <div className="font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]">
                  Badge
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  {(["fan", "creator", "artist"] as UserBadge[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBadge(b)}
                      className={`rounded-full border px-3 py-1 font-mono-tech text-[10px] font-bold tracking-[0.14em] uppercase transition-colors cursor-pointer ${
                        badge === b
                          ? "border-[#D9FF00] bg-[#D9FF00]/15 text-[#D9FF00]"
                          : "border-white/15 text-[#9CA3AF] hover:text-white"
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="auth-password-input"
                className="block font-mono-tech text-[10px] tracking-[0.16em] uppercase text-[#9CA3AF]"
              >
                Password
              </label>
              {mode === "register" && (
                <span className="font-mono-tech text-[9px] text-[#636878]">
                  Min 6 characters
                </span>
              )}
            </div>
            <input
              id="auth-password-input"
              type="password"
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={
                fieldErrors.password ? "auth-password-error" : undefined
              }
              autoComplete={
                mode === "register" ? "new-password" : "current-password"
              }
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) {
                  setFieldErrors((prev) => ({ ...prev, password: undefined }));
                }
                if (error) setError(null);
              }}
              placeholder={
                mode === "register" ? "At least 6 characters" : "Enter password"
              }
              className={`mt-1 w-full border-b bg-transparent py-2 text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:outline-none sm:text-sm ${
                fieldErrors.password
                  ? "border-[#FF4D1C] focus:border-[#FF4D1C]"
                  : "border-white/20 focus:border-[#00E5FF]"
              }`}
            />
            {fieldErrors.password && (
              <p
                id="auth-password-error"
                role="alert"
                className="mt-1.5 text-[11px] text-[#FF4D1C]"
              >
                {fieldErrors.password}
              </p>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="border-l-2 border-[#FF4D1C] bg-[#FF4D1C]/12 px-3 py-2 text-xs text-[#FFB39E]"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy || demoBusy}
            className="liquid-cta flex w-full items-center justify-center gap-2 py-3 text-xs font-bold tracking-[0.2em] uppercase disabled:opacity-50 cursor-pointer"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : mode === "register" ? (
              <UserPlus className="h-4 w-4" />
            ) : (
              <LogIn className="h-4 w-4" />
            )}
            <span>
              {mode === "register" ? "Create Account" : "Sign In"}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
}
