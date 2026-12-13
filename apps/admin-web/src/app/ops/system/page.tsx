'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

interface Signal {
  key: string;
  label: string;
  value: number;
  unit: string;
  status: 'ok' | 'warn' | 'critical';
  hint: string;
}
interface Health {
  status: 'ok' | 'warn' | 'critical';
  checked_at: string;
  uptime_seconds: number;
  signals: Signal[];
}

/** Status is never colour alone: icon + word + colour. */
const STATUS = {
  ok: { icon: '✓', word: 'OK', cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  warn: { icon: '!', word: 'Check', cls: 'bg-amber-50 text-amber-900 border-amber-200' },
  critical: { icon: '✕', word: 'Act now', cls: 'bg-red-50 text-red-800 border-red-200' },
} as const;

function Badge({ status }: { status: Signal['status'] }) {
  const s = STATUS[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold ${s.cls}`}>
      <span aria-hidden>{s.icon}</span>
      {s.word}
    </span>
  );
}

export default function SystemPage() {
  const [h, setH] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setH((await api<{ data: Health }>('/ops/system/health')).data);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  if (!h) return error ? <Alert>{error}</Alert> : <Spinner />;
  const problems = h.signals.filter((s) => s.status !== 'ok');

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold">System health</h1>
        <Button variant="secondary" onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
      <Card className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge status={h.status} />
          <span className="text-sm">{problems.length === 0 ? 'All signals normal' : `${problems.length} signal(s) need attention`}</span>
        </div>
        <span className="text-xs text-muted">
          Checked {new Date(h.checked_at).toLocaleTimeString('en-IN')} · API up {Math.floor(h.uptime_seconds / 3600)} h {Math.floor((h.uptime_seconds % 3600) / 60)} m
        </span>
      </Card>
      <ul className="space-y-2">
        {[...problems, ...h.signals.filter((s) => s.status === 'ok')].map((s) => (
          <li key={s.key}>
            <Card className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{s.label}</p>
                {s.hint && <p className="text-xs text-muted">{s.hint}</p>}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-semibold tabular-nums">
                  {s.value.toLocaleString('en-IN')}
                  {s.unit ? ` ${s.unit}` : ''}
                </span>
                <Badge status={s.status} />
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">The same numbers are exported at /metrics for Prometheus/Grafana alerting (docs/runbook.md).</p>
    </div>
  );
}
