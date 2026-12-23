'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { formatAppDateTime } from '@/lib/format-datetime';
import { OpenUploadPhoto } from '@/components/UploadPhotoViewer';
import { photoRejectReasonForDisplay } from '@/lib/photo-reject-reason';

type MineItem = {
  id: string;
  status: string;
  submittedAt: string;
  qcReviewedAt: string | null;
  qcNote?: string | null;
  uploadPaths: string[];
  type: { titleEn: string; titleAr: string } | null;
  task: { slotKey: string; periodKey: string } | null;
};

export function PhotoMySubmissionsPanel() {
  const { t, locale } = useLanguage();
  const [items, setItems] = useState<MineItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadPage = useCallback(async (cursor?: string | null) => {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res = await fetch(`/api/photo-checks/mine${qs}`, { credentials: 'include', cache: 'no-store' });
    const json = (await res.json()) as { items?: MineItem[]; nextCursor?: string | null; error?: string };
    if (!res.ok) throw new Error(json.error || t.photoMine.loadFailed);
    return {
      items: Array.isArray(json.items) ? json.items : [],
      nextCursor: json.nextCursor ?? null,
    };
  }, [t.photoMine.loadFailed]);

  useEffect(() => {
    let cancelled = false;
    loadPage()
      .then((page) => {
        if (cancelled) return;
        setItems(page.items);
        setNextCursor(page.nextCursor);
      })
      .catch(() => {
        if (!cancelled) setError(t.photoMine.loadFailed);
      });
    return () => {
      cancelled = true;
    };
  }, [loadPage, t.photoMine.loadFailed]);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await loadPage(nextCursor);
      setItems((prev) => [...(prev ?? []), ...page.items]);
      setNextCursor(page.nextCursor);
    } catch {
      setError(t.photoMine.loadFailed);
    } finally {
      setLoadingMore(false);
    }
  }

  function statusLabel(status: string): string {
    if (status === 'approved') return t.photoCheck.approved;
    if (status === 'rejected' || status === 'ai_rejected') return t.photoCheck.rejected;
    return t.photoCheck.sentToQc;
  }

  function statusClass(status: string): string {
    if (status === 'approved') return 'text-emerald-700 dark:text-emerald-300';
    if (status === 'rejected' || status === 'ai_rejected') return 'text-red-700 dark:text-red-300';
    return 'text-amber-700 dark:text-amber-300';
  }

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-bold tracking-tight text-app-primary">{t.photoMine.title}</h1>
        <p className="mt-1 text-sm text-app-muted">{t.photoMine.hint}</p>
      </header>
      {error ? (
        <p className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 dark:border-red-500/40 dark:bg-red-950/50 dark:text-red-200">
          {error}
        </p>
      ) : null}
      {items == null && !error ? <p className="text-sm text-app-muted">{t.photoMine.loading}</p> : null}
      {items && items.length === 0 ? (
        <p className="rounded-3xl border border-dashed border-gray-300 px-4 py-8 text-center text-sm text-app-muted dark:border-ios-dark-separator">
          {t.photoMine.empty}
        </p>
      ) : null}
      <ul className="space-y-3">
        {(items ?? []).map((item) => {
          const title = locale === 'ar' ? item.type?.titleAr || item.type?.titleEn : item.type?.titleEn;
          const rejectReason = photoRejectReasonForDisplay(item.status, item.qcNote, t.photoReview.rejectNoReason);
          return (
            <li
              key={item.id}
              className="rounded-3xl border border-gray-200 bg-white p-4 dark:border-ios-dark-separator dark:bg-ios-dark-elevated"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-app-primary">{title || t.photoMine.title}</p>
                  <p className="text-xs text-app-muted">
                    {formatAppDateTime(item.submittedAt, locale)}
                    {item.task?.periodKey ? ` · ${item.task.periodKey}` : ''}
                  </p>
                </div>
                <p className={`text-xs font-semibold ${statusClass(item.status)}`}>{statusLabel(item.status)}</p>
              </div>
              {rejectReason ? (
                <p className="mt-2 rounded-2xl bg-red-50 px-3 py-2 text-sm leading-snug text-red-800 dark:bg-red-950/40 dark:text-red-200">
                  <span className="font-semibold">{t.photoMine.reasonLabel}: </span>
                  {rejectReason}
                </p>
              ) : null}
              {item.uploadPaths.length ? (
                <ul className="mt-3 grid grid-cols-3 gap-2">
                  {item.uploadPaths.map((src) => (
                    <li key={src}>
                      <OpenUploadPhoto src={src} gallery={item.uploadPaths} thumb className="h-28 w-full rounded-xl object-cover" />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-xs text-app-muted">{t.photoMine.photosGone}</p>
              )}
            </li>
          );
        })}
      </ul>
      {nextCursor ? (
        <button
          type="button"
          className="min-h-11 w-full rounded-2xl border border-gray-200 bg-white text-sm font-semibold text-app-primary dark:border-ios-dark-separator dark:bg-ios-dark-elevated"
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? t.photoMine.loading : t.photoMine.loadMore}
        </button>
      ) : null}
    </div>
  );
}
