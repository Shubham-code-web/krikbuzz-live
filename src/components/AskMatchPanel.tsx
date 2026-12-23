import { useRef, useState } from 'react';
import { Mic, MicOff, Send } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';

interface AskMatchPanelProps {
  matchId: string;
}

interface QaItem {
  id: string;
  question: string;
  answer: string;
  asOfSeq?: number;
  error?: boolean;
}

const STARTER_QUESTIONS = [
  'Who is the top scorer?',
  'Who has taken the most wickets?',
  'What is the current run rate?',
  'Who will win tomorrow?',
];

interface SpeechRecognitionResultEvent {
  results: {
    [index: number]: {
      [index: number]: {
        transcript: string;
      };
    };
  };
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionResultEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function AskMatchPanel({ matchId }: AskMatchPanelProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<QaItem[]>([]);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);

  const ask = async (q: string) => {
    const clean = q.trim();
    if (clean.length < 2 || loading) return;
    setQuestion('');
    setLoading(true);
    setVoiceError(null);
    const id = `qa_${Date.now()}`;
    try {
      const res = await api.askMatch(matchId, clean);
      setHistory((prev) => [{ id, question: clean, answer: res.answer, asOfSeq: res.asOfSeq }, ...prev]);
    } catch (err) {
      setHistory((prev) => [
        {
          id,
          question: clean,
          answer: err instanceof ApiError ? err.message : 'Unable to answer right now.',
          error: true,
        },
        ...prev,
      ]);
    } finally {
      setLoading(false);
    }
  };

  const toggleVoice = () => {
    setVoiceError(null);
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: new () => BrowserSpeechRecognition;
      webkitSpeechRecognition?: new () => BrowserSpeechRecognition;
    };
    const SR = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SR) {
      setVoiceError('Voice input is not supported in this browser.');
      return;
    }

    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setQuestion(transcript);
        void ask(transcript);
      }
    };
    rec.onerror = () => {
      setVoiceError('Could not capture voice input. Please try again.');
      setListening(false);
    };
    rec.onend = () => {
      setListening(false);
    };
    recognitionRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
      setVoiceError('Microphone access was denied.');
    }
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
      <div className="border-b border-slate-100 px-5 py-3.5">
        <h3 className="font-display text-xl font-bold text-slate-900">Ask the Match</h3>
        <p className="text-xs text-slate-500">
          Answers strictly from stored match data — never guesses stats
        </p>
      </div>

      <div className="p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(question);
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={listening ? 'Listening...' : 'Ask about scores, batters, wickets...'}
            aria-label="Ask a question about this match"
            maxLength={300}
            className="min-h-[44px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-600 focus:bg-white focus:ring-2 focus:ring-blue-600/15"
          />
          <button
            type="button"
            onClick={toggleVoice}
            aria-label={
              listening
                ? 'Stop voice input for Ask the Match'
                : 'Start voice input to ask a question about the match'
            }
            aria-pressed={listening}
            className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl transition ${
              listening
                ? 'bg-rose-600 text-white'
                : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {listening ? (
              <MicOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="submit"
            disabled={loading || question.trim().length < 2}
            aria-label="Submit question to Ask the Match"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-slate-900 text-white transition hover:bg-slate-800 disabled:opacity-40"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>

        {voiceError && (
          <p role="alert" className="mt-2 text-xs text-rose-600">
            {voiceError}
          </p>
        )}

        <div
          role="group"
          aria-label="Quick match questions"
          className="no-scrollbar mt-3 flex items-center gap-1.5 overflow-x-auto pb-1"
        >
          {STARTER_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={loading}
              onClick={() => void ask(q)}
              className="whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:border-blue-500 hover:text-blue-700 disabled:opacity-50"
            >
              {q}
            </button>
          ))}
        </div>
      </div>

      <div className="max-h-[380px] space-y-3 overflow-y-auto border-t border-slate-100 p-4">
        {loading && (
          <div className="animate-pulse space-y-2 rounded-xl bg-slate-50 p-3.5">
            <div className="h-3 w-1/3 rounded bg-slate-200" />
            <div className="h-3 w-5/6 rounded bg-slate-200" />
          </div>
        )}
        {history.length === 0 && !loading ? (
          <p className="py-6 text-center text-xs text-slate-500">
            Try tapping a quick question above or use the mic to ask by voice.
          </p>
        ) : (
          history.map((item) => (
            <div key={item.id} className="space-y-1.5 rounded-xl bg-slate-50 p-3.5">
              <p className="text-xs font-semibold text-slate-900">{item.question}</p>
              <p className={`text-sm leading-relaxed ${item.error ? 'text-rose-700' : 'text-slate-700'}`}>
                {item.answer}
              </p>
              {item.asOfSeq !== undefined && (
                <p className="font-mono text-[10px] text-slate-400 tabular-nums">
                  Grounded through ball #{item.asOfSeq}
                </p>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
