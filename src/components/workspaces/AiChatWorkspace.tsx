import React, { useState } from 'react';
import { Bot, Send } from 'lucide-react';
import { api } from '../../services/api';
import { useTranslation } from '../../i18n/LanguageContext';

const QUICK_PROMPTS = [
  'Analyze Gold now.',
  'Why is Gold bearish or bullish?',
  'What is the next liquidity level?',
  'Is there a valid M5 entry?',
  'What news is coming?',
  'Explain the current trade plan.',
  'Compare H1 and M15.',
  'What is the current macro bias?',
];

export const AiChatWorkspace: React.FC = () => {
  const { dict } = useTranslation();
  const [messages, setMessages] = useState<
    { role: 'user' | 'assistant'; text: string; engine?: string }[]
  >([
    {
      role: 'assistant',
      text: 'AI_SMART_XAUUSD Local Trading Assistant ready (Zero API keys required). Ask about live XAUUSD structure, H1/M15/M5 alignment, liquidity levels, Forex Factory news, or the current trade plan.',
      engine: 'LOCAL_DETERMINISTIC',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);

  const sendQuestion = async (q: string) => {
    if (!q.trim() || loading) return;
    setMessages((prev) => [...prev, { role: 'user', text: q }]);
    setInput('');
    setLoading(true);
    try {
      const res = await api.chat(q);
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: res.answer, engine: res.engine },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: `Error: ${err instanceof Error ? err.message : 'Failed to query local AI'}`,
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="zodice-card flex h-[calc(100vh-12rem)] flex-col overflow-hidden">
      <div className="flex items-center justify-between border-b border-borderSubtle p-4">
        <div className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-gold" />
          <div>
            <h2 className="text-sm font-bold text-white">{dict.nav['ai-chat']} — ZODICE AI</h2>
            <p className="text-xs text-slate-400">
              {dict.common.sourceTradingViewOnly}
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 border-b border-borderSubtle p-3">
        {QUICK_PROMPTS.map((q) => (
          <button
            key={q}
            onClick={() => sendQuestion(q)}
            className="rounded-full border border-borderSubtle bg-terminal px-3 py-1 text-[11px] text-slate-300 hover:border-gold hover:text-gold"
          >
            {q}
          </button>
        ))}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {messages.map((m, i) => (
          <div
            key={i}
            className={`max-w-3xl rounded-xl p-3 text-xs whitespace-pre-wrap leading-relaxed ${
              m.role === 'user'
                ? 'ml-auto bg-gold/15 text-gold-bright border border-gold/30'
                : 'bg-terminal text-slate-200 border border-borderSubtle'
            }`}
          >
            {m.engine && (
              <div className="mb-1 text-[10px] font-mono text-slate-500">
                ENGINE: {m.engine}
              </div>
            )}
            {m.text}
          </div>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendQuestion(input);
        }}
        className="flex gap-2 border-t border-borderSubtle p-3"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about XAUUSD structure, liquidity, news, or trade plan..."
          className="zodice-input flex-1"
        />
        <button
          type="submit"
          disabled={loading}
          className="zodice-btn-gold px-4 py-2 text-xs"
        >
          <Send className="h-3.5 w-3.5" />
          Send
        </button>
      </form>
    </div>
  );
};
