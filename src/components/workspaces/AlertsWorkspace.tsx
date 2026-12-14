import React from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import type { AlertRecord } from '../../../shared/types';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

interface Props {
  alerts: AlertRecord[];
  onReload: () => void;
}

export const AlertsWorkspace: React.FC<Props> = ({ alerts, onReload }) => {
  const { dict } = useTranslation();
  const handleMarkAll = async () => {
    await api.markAlertsRead();
    onReload();
  };

  return (
    <div className="space-y-4">
      <div className="zodice-card flex items-center justify-between p-4">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.nav.alerts}</h2>
            <p className="text-xs text-slate-400">
              {dict.common.sourceTradingViewOnly}
            </p>
          </div>
        </div>
        <button
          onClick={handleMarkAll}
          className="zodice-btn-ghost px-3 py-1.5 text-xs"
        >
          <CheckCheck className="h-3.5 w-3.5" /> Mark All Read
        </button>
      </div>

      <div className="space-y-2">
        {alerts.length === 0 ? (
          <div className="rounded-xl border border-borderSubtle bg-panel p-6 text-center text-xs text-slate-500">
            {dict.common.noData}
          </div>
        ) : (
          alerts.map((a) => (
            <div
              key={a.id}
              className={`rounded-xl border p-3 text-xs ${
                a.read
                  ? 'border-borderSubtle bg-panel text-slate-400'
                  : 'border-gold/40 bg-panelHover text-slate-200'
              }`}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      a.severity === 'CRITICAL'
                        ? 'bg-bear/20 text-bear-bright'
                        : a.severity === 'WARNING'
                          ? 'bg-yellow-500/20 text-yellow-300'
                          : a.severity === 'SUCCESS'
                            ? 'bg-bull/20 text-bull-bright'
                            : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {a.type}
                  </span>
                  <span className="font-bold text-white">{a.title}</span>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  {new Date(a.timestamp).toLocaleString()}
                </span>
              </div>
              <p className="mt-1 text-slate-300">{a.message}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
