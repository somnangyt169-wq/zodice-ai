import type { AppLanguage, SignalRecord, TradeDecision } from '../../shared/types.js';
import { normalizeLanguage } from '../../shared/i18n/index.js';

export function localizeDecisionLabel(decision: TradeDecision | string, lang: AppLanguage): string {
  if (normalizeLanguage(lang) === 'en') return decision;
  switch (decision) {
    case 'PREMIUM BUY':
      return 'ទិញកម្រិតខ្ពស់ (PREMIUM BUY)';
    case 'STRONG BUY':
      return 'ទិញខ្លាំង (STRONG BUY)';
    case 'BUY':
      return 'ទិញ (BUY)';
    case 'PREMIUM SELL':
      return 'លក់កម្រិតខ្ពស់ (PREMIUM SELL)';
    case 'STRONG SELL':
      return 'លក់ខ្លាំង (STRONG SELL)';
    case 'SELL':
      return 'លក់ (SELL)';
    case 'NO TRADE':
      return 'មិនជួញដូរ (NO TRADE)';
    default:
      return 'រង់ចាំ (WAIT)';
  }
}

/**
 * Generates an accurate Khmer explanation for any SignalRecord without altering any numbers,
 * prices, entry/SL/TP values, R:R figures, or market symbols (XAUUSD / BTCUSDT).
 */
export function buildKhmerSignalExplanation(signal: SignalRecord): string {
  const dirLabel = localizeDecisionLabel(signal.tradeDecision ?? signal.decision, 'km');
  if (signal.decision === 'WAIT') {
    const reasons =
      signal.rejectionReasons && signal.rejectionReasons.length > 0
        ? signal.rejectionReasons.join(' · ')
        : signal.missingConfirmations.join(' · ') || 'កំពុងរង់ចាំការបញ្ជាក់រចនាសម្ព័ន្ធទីផ្សារច្បាស់លាស់';
    return `${dirLabel} — ${signal.symbol}: មិនទាន់មានលក្ខខណ្ឌចូលទីផ្សារគ្រប់គ្រាន់។ មូលហេតុ៖ ${reasons}។ (រក្សាទុកដើមទុនជាអាទិភាព)`;
  }

  const netLabel = signal.netRr1 !== undefined ? ` / Net ${signal.netRr1}R` : '';
  const tp3Str = signal.tp3 > 0 ? ` | TP3 $${signal.tp3} (${signal.rr3}R)` : '';
  return `${dirLabel} (${signal.entryType}) ${signal.symbol} @ $${signal.entryPrice} | SL $${signal.stopLoss} | TP1 $${signal.tp1} (${signal.rr1}R${netLabel}) | TP2 $${signal.tp2} (${signal.rr2}R)${tp3Str} · ពិន្ទុភស្តុតាង ${signal.evidenceScore}/100 (${signal.alignmentStatus ?? '6-TF Sync'})។`;
}

export function attachLocalizedExplanation(signal: SignalRecord, lang?: AppLanguage): SignalRecord {
  const explanationKm = signal.explanationKm || buildKhmerSignalExplanation(signal);
  if (normalizeLanguage(lang) === 'km') {
    return {
      ...signal,
      explanationKm,
    };
  }
  return {
    ...signal,
    explanationKm,
  };
}
