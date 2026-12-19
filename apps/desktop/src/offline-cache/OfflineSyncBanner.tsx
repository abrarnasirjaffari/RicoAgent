import React, { useState } from 'react';
import { ConnectionState } from './types';
import { formatLastSynced } from './timeAgo';

export interface OfflineSyncBannerProps {
  connectionState: ConnectionState;
  lastSyncedAt?: number;
  onRetrySync?: () => Promise<unknown> | void;
  className?: string;
}

export const OfflineSyncBanner: React.FC<OfflineSyncBannerProps> = ({
  connectionState,
  lastSyncedAt = 0,
  onRetrySync,
  className = '',
}) => {
  const [retrying, setRetrying] = useState(false);

  const handleRetry = async () => {
    if (!onRetrySync || retrying) return;
    try {
      setRetrying(true);
      await onRetrySync();
    } finally {
      setRetrying(false);
    }
  };

  if (connectionState === 'live') {
    return (
      <div
        className={`flex items-center justify-between rounded-xl border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-1.5 text-xs text-[#15803D] ${className}`}
      >
        <div className="flex items-center gap-1.5 font-medium">
          <span className="h-2 w-2 rounded-full bg-[#16A34A]" />
          <span>Live</span>
        </div>
        <span className="font-mono text-[11px] tabular-nums text-[#15803D]/80">
          Synced {formatLastSynced(lastSyncedAt)}
        </span>
      </div>
    );
  }

  if (connectionState === 'reconnecting') {
    return (
      <div
        className={`flex items-center justify-between rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-1.5 text-xs text-[#1D4ED8] ${className}`}
      >
        <div className="flex items-center gap-1.5 font-medium">
          <span className="h-2 w-2 animate-ping rounded-full bg-[#2563EB]" />
          <span>Reconnecting…</span>
        </div>
        <span className="text-[11px] text-[#1D4ED8]/80">Syncing snapshot</span>
      </div>
    );
  }

  // Offline read-only snapshot state
  return (
    <div
      role="alert"
      className={`flex items-center justify-between gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 py-1.5 text-xs text-[#92400E] ${className}`}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="shrink-0" aria-hidden="true">
          ⚠️
        </span>
        <span className="truncate font-medium">
          Offline — last synced {formatLastSynced(lastSyncedAt)}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <span
          title="Write actions (Approve Once, Cancel Trial) are disabled while offline"
          className="rounded border border-[#FDE68A] bg-[#FEF3C7] px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#B45309]"
        >
          Read-Only
        </span>
        {onRetrySync && (
          <button
            type="button"
            onClick={() => void handleRetry()}
            disabled={retrying}
            className="rounded-lg border border-[#F59E0B]/40 bg-white px-2 py-0.5 text-[11px] font-medium text-[#92400E] transition hover:bg-[#FEF3C7] disabled:opacity-50"
          >
            {retrying ? 'Retrying…' : 'Retry'}
          </button>
        )}
      </div>
    </div>
  );
};
