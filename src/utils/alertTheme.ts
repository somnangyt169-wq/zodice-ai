import type { AlertRecord, AlertType } from '../../shared/types';

export interface AlertTheme {
  badgeClass: string;
  titleClass: string;
  cardUnreadClass: string;
  cardReadClass: string;
  toastClass: string;
  toastTitleClass: string;
  presetClass: string;
}

const BUY_THEME: AlertTheme = {
  badgeClass: 'border border-emerald-400/50 bg-emerald-500/15 text-emerald-300',
  titleClass: 'text-emerald-300',
  cardUnreadClass: 'border-emerald-400/50 bg-emerald-500/[0.08] text-slate-200',
  cardReadClass: 'border-emerald-400/25 bg-[rgba(13,19,38,0.58)] text-slate-300',
  toastClass: 'border-emerald-400/60 bg-emerald-950/90',
  toastTitleClass: 'text-emerald-200',
  presetClass: 'border-emerald-400/45 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25',
};

const SELL_THEME: AlertTheme = {
  badgeClass: 'border border-rose-400/50 bg-rose-500/15 text-rose-300',
  titleClass: 'text-rose-300',
  cardUnreadClass: 'border-rose-400/50 bg-rose-500/[0.08] text-slate-200',
  cardReadClass: 'border-rose-400/25 bg-[rgba(13,19,38,0.58)] text-slate-300',
  toastClass: 'border-rose-400/60 bg-rose-950/90',
  toastTitleClass: 'text-rose-200',
  presetClass: 'border-rose-400/45 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25',
};

const TP_THEME: AlertTheme = {
  badgeClass: 'border border-cyan-400/50 bg-cyan-500/15 text-cyan-200',
  titleClass: 'text-cyan-200',
  cardUnreadClass: 'border-cyan-400/50 bg-cyan-500/[0.08] text-slate-200',
  cardReadClass: 'border-cyan-400/25 bg-[rgba(13,19,38,0.58)] text-slate-300',
  toastClass: 'border-cyan-400/60 bg-cyan-950/90',
  toastTitleClass: 'text-cyan-200',
  presetClass: 'border-cyan-400/45 bg-cyan-500/15 text-cyan-200 hover:bg-cyan-500/25',
};

const SL_THEME: AlertTheme = {
  badgeClass: 'border border-orange-400/50 bg-orange-500/15 text-orange-200',
  titleClass: 'text-orange-200',
  cardUnreadClass: 'border-orange-400/50 bg-orange-500/[0.08] text-slate-200',
  cardReadClass: 'border-orange-400/25 bg-[rgba(13,19,38,0.58)] text-slate-300',
  toastClass: 'border-orange-400/60 bg-orange-950/90',
  toastTitleClass: 'text-orange-200',
  presetClass: 'border-orange-400/45 bg-orange-500/15 text-orange-200 hover:bg-orange-500/25',
};

const FEED_WARNING_THEME: AlertTheme = {
  badgeClass: 'border border-yellow-400/50 bg-yellow-500/15 text-yellow-200',
  titleClass: 'text-yellow-200',
  cardUnreadClass: 'border-yellow-400/50 bg-yellow-500/[0.08] text-slate-200',
  cardReadClass: 'border-yellow-400/25 bg-[rgba(13,19,38,0.58)] text-slate-300',
  toastClass: 'border-yellow-400/60 bg-yellow-950/90',
  toastTitleClass: 'text-yellow-200',
  presetClass: 'border-yellow-400/45 bg-yellow-500/15 text-yellow-200 hover:bg-yellow-500/25',
};

const NEUTRAL_THEME: AlertTheme = {
  badgeClass: 'border border-slate-500/40 bg-slate-500/15 text-slate-300',
  titleClass: 'text-white',
  cardUnreadClass: 'border-gold/40 bg-[rgba(13,19,38,0.7)] text-slate-200',
  cardReadClass: 'border-white/[0.08] bg-[rgba(13,19,38,0.55)] text-slate-400',
  toastClass: 'border-cyan-400/45 bg-[rgba(13,19,38,0.92)]',
  toastTitleClass: 'text-cyan-300',
  presetClass: 'border-slate-500/40 bg-slate-500/15 text-slate-300 hover:bg-slate-500/25',
};

export const ALERT_THEME_BY_CATEGORY = {
  NEW_BUY: BUY_THEME,
  NEW_SELL: SELL_THEME,
  TP: TP_THEME,
  SL: SL_THEME,
  FEED_WARNING: FEED_WARNING_THEME,
  NEUTRAL: NEUTRAL_THEME,
} as const;

export function getAlertTheme(
  type: AlertType | string,
  severity?: AlertRecord['severity']
): AlertTheme {
  switch (type) {
    case 'NEW_BUY':
    case 'BUY_SIGNAL':
      return BUY_THEME;
    case 'NEW_SELL':
    case 'SELL_SIGNAL':
      return SELL_THEME;
    case 'TP1':
    case 'TP2':
    case 'TP3':
    case 'TP_HIT':
    case 'ENTRY_TRIGGERED':
      return TP_THEME;
    case 'STOP_LOSS':
    case 'SL':
    case 'SL_HIT':
      return SL_THEME;
    case 'FEED_WARNING':
    case 'SPREAD_WARNING':
    case 'TV_DISCONNECTED':
    case 'STALE_DATA':
    case 'HIGH_IMPACT_NEWS':
      return FEED_WARNING_THEME;
    case 'SIGNAL_INVALIDATED':
      return NEUTRAL_THEME;
    default:
      if (severity === 'CRITICAL') return SELL_THEME;
      if (severity === 'WARNING') return FEED_WARNING_THEME;
      if (severity === 'SUCCESS') return BUY_THEME;
      return NEUTRAL_THEME;
  }
}
