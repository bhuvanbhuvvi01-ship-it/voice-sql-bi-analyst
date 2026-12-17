import clsx from 'clsx';
import { ArrowUp, History as HistoryIcon, Keyboard, Sparkles, Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { AnswerCard } from '../components/answer';
import { ListeningBars, MicButton } from '../components/mic-button';
import { Button, Card, Select, Skeleton } from '../components/ui';
import { api, ApiError, type Answer, type HistoryEntry, type SavedQuestion, type Suggestions } from '../lib/api';
import { relativeTime } from '../lib/format';
import { useApi } from '../lib/hooks';
import { SPEECH_ERROR_MESSAGES, useSpeechRecognition, useSpeechSynthesis } from '../lib/speech';

const SPEAK_KEY = 'vox-speak-answers';

function readSpeakPref(): boolean {
  try {
    return localStorage.getItem(SPEAK_KEY) !== 'false';
  } catch {
    return true;
  }
}

interface Failure {
  message: string;
  code: string;
  suggestions?: string[];
  sql?: string;
}

export function AskPage() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState('');
  const [answer, setAnswer] = useState<Answer>();
  const [answerKey, setAnswerKey] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [speakAnswers, setSpeakAnswers] = useState(readSpeakPref);
  const [provider, setProvider] = useState<string>();
  const meta = useApi<Suggestions>('/query/suggestions');
  const recent = useApi<{ data: HistoryEntry[] }>('/history?pageSize=6');
  const synth = useSpeechSynthesis();
  const inputRef = useRef<HTMLInputElement>(null);

  const show = useCallback(
    (a: Answer, speak: boolean) => {
      setAnswer(a);
      setAnswerKey((k) => k + 1);
      setFailure(undefined);
      if (speak && speakAnswers) synth.speak(a.summary);
      void recent.reload();
    },
    [speakAnswers, synth, recent],
  );

  const ask = useCallback(
    async (question: string, fromVoice = false) => {
      const q = question.trim();
      if (q.length < 2) return;
      setText(q);
      setLoading(true);
      setFailure(undefined);
      synth.cancel();
      try {
        const a = await api<Answer>('/query/ask', { method: 'POST', json: { question: q, ...(provider ? { provider } : {}) } });
        show(a, fromVoice || speakAnswers);
      } catch (err) {
        const e = err instanceof ApiError ? err : new ApiError(0, 'NETWORK', 'Network error');
        const details = e.details as { suggestions?: string[]; sql?: string } | undefined;
        setFailure({ message: e.message, code: e.code, suggestions: details?.suggestions, sql: details?.sql });
        if (e.code === 'RATE_LIMITED') toast.error(e.message);
        if (fromVoice && speakAnswers) synth.speak(e.code === 'NOT_UNDERSTOOD' ? "Sorry, I couldn't map that question to the data." : 'Sorry, that question failed.');
        void recent.reload();
      } finally {
        setLoading(false);
      }
    },
    [provider, show, speakAnswers, synth, recent],
  );

  const currentQuestion = answer?.question;
  const runSql = useCallback(
    async (sql: string) => {
      const a = await api<Answer>('/query/run', { method: 'POST', json: { sql, ...(currentQuestion ? { question: currentQuestion } : {}) } });
      show(a, false);
      toast.success('Query ran read-only');
    },
    [currentQuestion, show],
  );

  const speech = useSpeechRecognition({ onFinal: (t) => void ask(t, true) });
  const denied = speech.permission === 'denied' || speech.error === 'not-allowed';

  // Deep links: /?q=question (from history) and /?saved=id (from saved questions).
  const q = params.get('q');
  const savedId = params.get('saved');
  useEffect(() => {
    if (!q && !savedId) return;
    const timer = setTimeout(() => {
      setParams({}, { replace: true });
      if (q) void ask(q);
      else if (savedId) {
        setLoading(true);
        api<{ saved: Pick<SavedQuestion, 'id' | 'title'>; answer: Answer }>(`/saved/${savedId}/run`, { method: 'POST' })
          .then((r) => show({ ...r.answer, question: r.answer.question ?? r.saved.title }, false))
          .catch((err: unknown) => setFailure({ message: err instanceof ApiError ? err.message : 'Could not run the saved question', code: 'ERROR' }))
          .finally(() => setLoading(false));
      }
    }, 0);
    return () => clearTimeout(timer);
    // Run once per deep link.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, savedId]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(text);
  };

  const toggleSpeak = () => {
    const next = !speakAnswers;
    setSpeakAnswers(next);
    if (!next) synth.cancel();
    try {
      localStorage.setItem(SPEAK_KEY, String(next));
    } catch {
      /* ignore */
    }
  };

  const liveText = speech.listening ? `${speech.transcript} ${speech.interim}`.trim() : '';

  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_280px]">
      <div className="min-w-0 space-y-6">
        <section className="rounded-2xl border border-border bg-surface px-5 py-8 sm:px-8" aria-label="Ask a question">
          <div className="flex flex-col items-center text-center">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Ask your data</h1>
            <p className="mt-1.5 max-w-md text-sm text-muted">Speak or type a question about the retail dataset. Vox writes read-only SQL, checks it, runs it and charts the answer.</p>

            <div className="mt-6">
              <MicButton listening={speech.listening} supported={speech.supported} denied={denied} disabled={loading} onStart={speech.start} onStop={speech.stop} />
            </div>

            <div className="mt-4 flex min-h-12 max-w-xl flex-col items-center justify-center gap-1" aria-live="polite">
              {speech.listening ? (
                <>
                  <span className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-accent">
                    <ListeningBars /> Listening…
                  </span>
                  <p className="text-lg" data-testid="live-transcript">
                    {speech.transcript && <span>{speech.transcript} </span>}
                    <span className="text-muted italic">{speech.interim || (!speech.transcript && 'Say something like “revenue by month this year”')}</span>
                  </p>
                  <button onClick={speech.cancel} className="text-xs text-muted underline-offset-2 hover:underline">
                    Cancel
                  </button>
                </>
              ) : speech.error ? (
                <p role="alert" className="rounded-lg bg-warn/10 px-3 py-2 text-sm text-warn">
                  {SPEECH_ERROR_MESSAGES[speech.error]}
                </p>
              ) : !speech.supported ? (
                <p className="flex items-center gap-1.5 text-sm text-muted">
                  <Keyboard className="size-4" /> Voice input isn’t available in this browser; type your question below.
                </p>
              ) : denied ? (
                <p className="text-sm text-warn">{SPEECH_ERROR_MESSAGES['not-allowed']}</p>
              ) : (
                <p className="text-sm text-muted">Tap the mic and speak, or type below.</p>
              )}
            </div>
          </div>

          <form onSubmit={onSubmit} className="mx-auto mt-4 flex max-w-2xl items-center gap-2">
            <div className="relative flex-1">
              <input
                ref={inputRef}
                value={liveText || text}
                onChange={(e) => setText(e.target.value)}
                placeholder="e.g. Top 5 products by revenue this year"
                aria-label="Question"
                maxLength={500}
                readOnly={speech.listening}
                className="h-12 w-full rounded-xl border border-border bg-surface-2/60 pl-4 pr-12 text-[15px] placeholder:text-muted/70 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20"
              />
              <button
                type="submit"
                disabled={loading || text.trim().length < 2 || speech.listening}
                aria-label="Ask"
                className="absolute right-2 top-2 flex size-8 items-center justify-center rounded-lg bg-accent text-accent-fg transition-opacity disabled:opacity-40"
              >
                <ArrowUp className="size-4" />
              </button>
            </div>
          </form>

          <div className="mx-auto mt-3 flex max-w-2xl flex-wrap items-center justify-between gap-2 text-xs">
            <button onClick={toggleSpeak} aria-pressed={speakAnswers} className={clsx('flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors', speakAnswers ? 'text-accent' : 'text-muted hover:text-fg')}>
              {speakAnswers ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
              Speak answers {speakAnswers ? 'on' : 'off'}
            </button>
            {meta.data && meta.data.providers.length > 1 && (
              <label className="flex items-center gap-1.5 text-muted">
                Engine
                <Select value={provider ?? meta.data.defaultProvider} onChange={(e) => setProvider(e.target.value)} className="h-7 text-xs">
                  {meta.data.providers.map((p) => (
                    <option key={p} value={p}>
                      {p === 'semantic' ? 'Offline semantic parser' : 'LLM (OpenAI-compatible)'}
                    </option>
                  ))}
                </Select>
              </label>
            )}
          </div>

          <div className="mx-auto mt-5 flex max-w-3xl flex-wrap justify-center gap-2">
            {(meta.data?.suggestions ?? []).slice(0, 8).map((s) => (
              <button
                key={s}
                onClick={() => void ask(s)}
                disabled={loading}
                className="rounded-full border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:border-accent/50 hover:text-fg disabled:opacity-50"
              >
                {s}
              </button>
            ))}
            {meta.loading && Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-7 w-36 rounded-full" />)}
          </div>
        </section>

        {loading && (
          <Card className="space-y-4 p-5" aria-busy="true" aria-label="Thinking">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-6 w-3/4" />
            <div className="flex gap-2">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="h-5 w-32" />
              <Skeleton className="h-5 w-20" />
            </div>
            <Skeleton className="h-64 w-full" />
          </Card>
        )}

        {!loading && failure && (
          <Card className="space-y-3 p-5" role="alert">
            <p className="text-sm font-medium text-err">{failure.code === 'SQL_REJECTED' ? 'The SQL guard blocked this query' : failure.code === 'NOT_UNDERSTOOD' ? 'I couldn’t map that to the data' : 'Something went wrong'}</p>
            <p className="text-sm text-muted">{failure.message}</p>
            {failure.sql && <pre className="overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs">{failure.sql}</pre>}
            {failure.suggestions && (
              <div className="flex flex-wrap gap-2">
                {failure.suggestions.map((s) => (
                  <Button key={s} size="sm" onClick={() => void ask(s)}>
                    {s}
                  </Button>
                ))}
              </div>
            )}
          </Card>
        )}

        {!loading && answer && <AnswerCard key={answerKey} answer={answer} speech={synth} onRun={runSql} />}

        {!loading && !answer && !failure && (
          <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-border px-6 py-14 text-center">
            <Sparkles className="size-5 text-accent" />
            <p className="text-sm font-medium">Your answer will appear here</p>
            <p className="max-w-sm text-sm text-muted">Every answer comes with the SQL that produced it, a plain-English explanation and a chart you can customize and save.</p>
          </div>
        )}
      </div>

      <aside className="space-y-3" aria-label="Recent questions">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">Recent</h2>
          <Link to="/history" className="text-xs text-muted hover:text-fg">
            View all
          </Link>
        </div>
        {recent.loading ? (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)
        ) : recent.data?.data.length ? (
          <ul className="space-y-1.5">
            {recent.data.data.map((h) => (
              <li key={h.id}>
                <button
                  onClick={() => h.question && void ask(h.question)}
                  disabled={!h.question || loading}
                  className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-left transition-colors hover:border-accent/40 disabled:cursor-default"
                >
                  <p className="line-clamp-2 text-sm">{h.question ?? h.sql}</p>
                  <p className="mt-0.5 text-xs text-muted">
                    {relativeTime(h.createdAt)} · {h.status === 'ok' ? `${h.rowCount} ${h.rowCount === 1 ? 'row' : 'rows'}` : h.status}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-4 text-xs text-muted">
            <HistoryIcon className="size-4" /> Questions you ask show up here.
          </p>
        )}
      </aside>
    </div>
  );
}
