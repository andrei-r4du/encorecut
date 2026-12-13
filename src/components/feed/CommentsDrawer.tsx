"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CornerDownRight,
  Loader2,
  MessageCircle,
  Send,
  Trash2,
  X,
} from "lucide-react";
import type { PublicSocialComment, PublicSocialUser } from "@/lib/social/schema";
import { sanitizeHexColor } from "@/components/security/sanitize";

interface ReplyTarget {
  commentId: string;
  handle: string;
}

interface CommentsDrawerProps {
  postId: string | null;
  postTitle?: string;
  currentUser: PublicSocialUser | null;
  onClose: () => void;
  onRequireAuth: (reason: string) => void;
  onCommentCountChange: (postId: string, nextCount: number) => void;
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function CommentsDrawer({
  postId,
  postTitle,
  currentUser,
  onClose,
  onRequireAuth,
  onCommentCountChange,
}: CommentsDrawerProps) {
  const [comments, setComments] = useState<PublicSocialComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState("");
  const [replyingTo, setReplyingTo] = useState<ReplyTarget | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setText("");
    setReplyingTo(null);
    setError(null);
    setDeletingId(null);

    if (!postId) {
      setComments([]);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);

    fetch(`/api/social/posts/${encodeURIComponent(postId)}/comments`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => res.json())
      .then((data: { comments?: PublicSocialComment[]; error?: string }) => {
        if (cancelled) return;
        setComments(data.comments ?? []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setError("Could not load comments right now.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [postId, currentUser?.id]);

  // Organize comments into clean 2-level threads (top-level comments + indented child replies)
  const threadedGroups = useMemo(() => {
    const sorted = [...comments].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
    );
    const idSet = new Set(sorted.map((c) => c.id));
    const topLevel: PublicSocialComment[] = [];
    const repliesByParent = new Map<string, PublicSocialComment[]>();

    for (const c of sorted) {
      const parentId = c.parentCommentId;
      if (parentId && idSet.has(parentId)) {
        const list = repliesByParent.get(parentId) ?? [];
        list.push(c);
        repliesByParent.set(parentId, list);
      } else {
        topLevel.push(c);
      }
    }

    return topLevel.map((parent) => ({
      parent,
      replies: repliesByParent.get(parent.id) ?? [],
    }));
  }, [comments]);

  if (!postId) return null;

  const handleStartReply = (comment: PublicSocialComment) => {
    if (!currentUser) {
      onRequireAuth(`Sign in to reply to @${comment.authorHandle}.`);
      return;
    }
    setReplyingTo({
      commentId: comment.id,
      handle: comment.authorHandle,
    });
    setError(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) {
      setError(
        replyingTo
          ? `Write a reply to @${replyingTo.handle} before sending.`
          : "Write a comment before sending."
      );
      inputRef.current?.focus();
      return;
    }

    if (!currentUser) {
      onRequireAuth("Sign in to post a comment.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const payload: { text: string; parentCommentId?: string } = {
        text: trimmed,
      };
      if (replyingTo) {
        payload.parentCommentId = replyingTo.commentId;
      }

      const res = await fetch(
        `/api/social/posts/${encodeURIComponent(postId)}/comments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }
      );
      const data = (await res.json()) as {
        comment?: PublicSocialComment;
        commentCount?: number;
        error?: string;
      };
      if (res.status === 401) {
        onRequireAuth("Sign in to post a comment.");
        return;
      }
      if (!res.ok || !data.comment) {
        throw new Error(data.error || "Could not post comment.");
      }
      setComments((prev) => [...prev, data.comment!]);
      setText("");
      setReplyingTo(null);
      if (typeof data.commentCount === "number") {
        onCommentCountChange(postId, data.commentCount);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post comment.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (commentId: string) => {
    setDeletingId(commentId);
    setError(null);
    try {
      const res = await fetch(
        `/api/social/posts/${encodeURIComponent(postId)}/comments/${encodeURIComponent(commentId)}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as {
        deletedId?: string;
        deletedIds?: string[];
        commentCount?: number;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Could not delete comment.");
      }
      const removedIds = new Set<string>(
        Array.isArray(data.deletedIds) && data.deletedIds.length > 0
          ? data.deletedIds
          : [commentId]
      );
      setComments((prev) =>
        prev.filter(
          (c) =>
            !removedIds.has(c.id) &&
            !(c.parentCommentId && removedIds.has(c.parentCommentId))
        )
      );
      setReplyingTo((cur) =>
        cur && removedIds.has(cur.commentId) ? null : cur
      );
      if (typeof data.commentCount === "number") {
        onCommentCountChange(postId, data.commentCount);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not delete comment."
      );
    } finally {
      setDeletingId(null);
    }
  };

  const renderCommentItem = (
    c: PublicSocialComment,
    isReply: boolean
  ) => (
    <div key={c.id} className="flex items-start gap-2.5">
      <div
        className={`flex shrink-0 items-center justify-center rounded-full font-mono-tech font-bold text-[#07070A] ${
          isReply ? "h-6 w-6 text-[9px]" : "h-8 w-8 text-[11px]"
        }`}
        style={{ backgroundColor: sanitizeHexColor(c.authorAvatarColor, "#00E5FF") }}
      >
        {c.authorAvatarInitials}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono-tech text-xs font-bold text-[#F7F7F2]">
              @{c.authorHandle}
            </span>
            {c.authorBadge !== "fan" && (
              <span className="shrink-0 rounded-full border border-[#00E5FF]/40 bg-[#00E5FF]/12 px-1.5 py-0.5 font-mono-tech text-[8px] font-bold tracking-[0.12em] uppercase text-[#00E5FF]">
                {c.authorBadge}
              </span>
            )}
            <span className="shrink-0 font-mono-tech text-[10px] text-[#636878]">
              {formatRelativeTime(c.createdAt)}
            </span>
          </div>
          {c.canDelete && (
            <button
              type="button"
              disabled={deletingId === c.id}
              onClick={() => void handleDelete(c.id)}
              aria-label="Delete your comment"
              className="shrink-0 p-1 text-[#636878] transition-colors hover:text-[#FF4D1C] disabled:opacity-45 cursor-pointer"
            >
              {deletingId === c.id ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#FF4D1C]" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
        <p className="mt-1 break-words text-xs leading-relaxed text-[#E5E7EB]">
          {isReply && c.replyToHandle && (
            <span className="mr-1.5 font-mono-tech text-[11px] font-semibold text-[#00E5FF]">
              @{c.replyToHandle}
            </span>
          )}
          {c.text}
        </p>
        <div className="mt-1.5 flex items-center gap-3">
          <button
            type="button"
            onClick={() => handleStartReply(c)}
            aria-label={`Reply to @${c.authorHandle}`}
            className={`inline-flex items-center gap-1 font-mono-tech text-[10px] font-bold tracking-[0.12em] uppercase transition-colors cursor-pointer ${
              replyingTo?.commentId === c.id
                ? "text-[#D9FF00]"
                : "text-[#9CA3AF] hover:text-[#00E5FF]"
            }`}
          >
            <CornerDownRight className="h-3 w-3" />
            <span>Reply</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-end bg-black/60 backdrop-blur-sm sm:items-stretch"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Post Comments"
    >
      <div
        className="flex h-[74dvh] w-full flex-col border-t border-white/15 bg-[#07070A]/96 text-[#F7F7F2] sm:h-full sm:w-[410px] sm:border-t-0 sm:border-l sm:border-white/15"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-mono-tech text-[10px] font-bold tracking-[0.2em] uppercase text-[#00E5FF]">
              <MessageCircle className="h-3.5 w-3.5 shrink-0" />
              <span>Comments ({comments.length})</span>
            </div>
            {postTitle && (
              <div className="mt-0.5 truncate text-xs text-[#9CA3AF]">
                {postTitle}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comments drawer"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/12 text-[#9CA3AF] hover:border-white/30 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 font-mono-tech text-xs text-[#9CA3AF]">
              <Loader2 className="h-4 w-4 animate-spin text-[#00E5FF]" />
              <span>Loading comments...</span>
            </div>
          ) : threadedGroups.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#9CA3AF]">
              No comments yet. Drop the first reaction!
            </div>
          ) : (
            threadedGroups.map(({ parent, replies }) => (
              <div
                key={parent.id}
                className="border-b border-white/8 pb-3.5 last:border-b-0"
              >
                {renderCommentItem(parent, false)}
                {replies.length > 0 && (
                  <div className="mt-3 ml-6 space-y-3 border-l border-white/12 pl-3">
                    {replies.map((reply) => renderCommentItem(reply, true))}
                  </div>
                )}
              </div>
            ))
          )}
        </div>

        <div className="shrink-0 border-t border-white/10 px-5 py-3.5">
          {replyingTo && currentUser && (
            <div className="mb-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#00E5FF]/35 bg-[#00E5FF]/10 px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5 font-mono-tech text-[10px] font-bold tracking-[0.08em] text-[#00E5FF]">
                <CornerDownRight className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  Replying to @{replyingTo.handle}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                aria-label="Cancel reply"
                className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[#9CA3AF] transition-colors hover:bg-white/10 hover:text-white cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="mb-2 border-l-2 border-[#FF4D1C] bg-[#FF4D1C]/10 px-2.5 py-1.5 text-[11px] text-[#FFB39E]"
            >
              {error}
            </p>
          )}

          {currentUser ? (
            <form
              onSubmit={handlePostComment}
              noValidate
              className="flex items-center gap-2"
            >
              <input
                ref={inputRef}
                type="text"
                value={text}
                maxLength={280}
                onChange={(e) => {
                  setText(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={
                  replyingTo
                    ? `Reply to @${replyingTo.handle}...`
                    : `Comment as @${currentUser.handle}...`
                }
                aria-label={
                  replyingTo
                    ? `Write a reply to @${replyingTo.handle}`
                    : "Write a comment"
                }
                className="min-w-0 flex-1 rounded-full border border-white/15 bg-white/[0.04] px-4 py-2.5 text-[16px] text-[#F7F7F2] placeholder:text-[#636878] focus:border-[#00E5FF] focus:outline-none sm:text-xs"
              />
              <button
                type="submit"
                disabled={submitting}
                aria-label={replyingTo ? "Send reply" : "Send comment"}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#D9FF00] text-[#07070A] transition-transform hover:scale-105 disabled:opacity-45 cursor-pointer"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => onRequireAuth("Sign in to join the conversation.")}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-[#00E5FF]/45 bg-[#00E5FF]/10 py-2.5 font-mono-tech text-[11px] font-bold tracking-[0.14em] uppercase text-[#00E5FF] hover:bg-[#00E5FF]/20 cursor-pointer"
            >
              Sign In to Comment
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
