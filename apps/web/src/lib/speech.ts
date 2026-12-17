import { useCallback, useEffect, useRef, useState } from 'react';

/** The subset of the Web Speech API recognition interface we use (prefixed in Chromium/Safari). */
export interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: ((ev: Event) => void) | null;
  onresult: ((ev: RecognitionResultEvent) => void) | null;
  onerror: ((ev: { error: string; message?: string }) => void) | null;
  onend: ((ev: Event) => void) | null;
}

export interface RecognitionResultEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string; confidence?: number }; length: number }>;
}

type RecognitionCtor = new () => RecognitionLike;

export function getRecognitionCtor(w: unknown = typeof window !== 'undefined' ? window : undefined): RecognitionCtor | undefined {
  const win = w as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor } | undefined;
  return win?.SpeechRecognition ?? win?.webkitSpeechRecognition;
}

export type MicPermission = 'granted' | 'denied' | 'prompt' | 'unknown';
export type SpeechErrorCode = 'not-allowed' | 'no-speech' | 'audio-capture' | 'network' | 'unsupported' | 'language' | 'other';

export const SPEECH_ERROR_MESSAGES: Record<SpeechErrorCode, string> = {
  'not-allowed': 'Microphone access is blocked. Allow it in your browser’s site settings, or type your question.',
  'no-speech': "I didn't hear anything. Tap the mic and try again.",
  'audio-capture': 'No microphone was found. Check your input device, or type your question.',
  network: 'Speech recognition needs a network connection in this browser. Type your question instead.',
  unsupported: "This browser doesn't support voice input. Type your question instead.",
  language: 'The selected language is not supported for voice input.',
  other: 'Voice input stopped unexpectedly. Try again or type your question.',
};

function mapError(code: string): SpeechErrorCode | null {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'not-allowed';
    case 'no-speech':
      return 'no-speech';
    case 'audio-capture':
      return 'audio-capture';
    case 'network':
      return 'network';
    case 'language-not-supported':
      return 'language';
    case 'aborted':
      return null; // we aborted on purpose
    default:
      return 'other';
  }
}

export interface SpeechRecognitionState {
  supported: boolean;
  listening: boolean;
  /** Words recognised so far that may still change. */
  interim: string;
  /** Words the recogniser has committed to. */
  transcript: string;
  error: SpeechErrorCode | null;
  permission: MicPermission;
  start: () => void;
  /** Stop listening and submit what was heard. */
  stop: () => void;
  /** Stop listening and discard what was heard. */
  cancel: () => void;
}

/**
 * Voice input with live interim results. Calls `onFinal` with the full transcript when the
 * recogniser ends with something heard. Falls back gracefully (supported = false) where the
 * Web Speech API is missing, and tracks microphone permission where the Permissions API exists.
 */
export function useSpeechRecognition(opts: { lang?: string; onFinal?: (text: string) => void; ctor?: RecognitionCtor } = {}): SpeechRecognitionState {
  const [Ctor] = useState<RecognitionCtor | undefined>(() => opts.ctor ?? getRecognitionCtor());
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [transcript, setTranscript] = useState('');
  const [error, setError] = useState<SpeechErrorCode | null>(null);
  const [permission, setPermission] = useState<MicPermission>('unknown');
  const recRef = useRef<RecognitionLike | null>(null);
  const finalRef = useRef('');
  const discardRef = useRef(false);
  const onFinalRef = useRef(opts.onFinal);
  useEffect(() => {
    onFinalRef.current = opts.onFinal;
  });

  // Microphone permission (not available in every browser; Firefox/Safari may reject the query).
  useEffect(() => {
    let status: PermissionStatus | undefined;
    let active = true;
    const update = () => {
      if (active && status) setPermission(status.state as MicPermission);
    };
    navigator.permissions
      ?.query({ name: 'microphone' as PermissionName })
      .then((s) => {
        status = s;
        update();
        s.addEventListener('change', update);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      status?.removeEventListener('change', update);
    };
  }, []);

  useEffect(() => () => recRef.current?.abort(), []);

  const start = useCallback(() => {
    if (!Ctor) {
      setError('unsupported');
      return;
    }
    recRef.current?.abort();
    const rec = new Ctor();
    // The semantic parser understands English, so recognise English unless told otherwise.
    rec.lang = opts.lang ?? 'en-US';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    finalRef.current = '';
    discardRef.current = false;
    setTranscript('');
    setInterim('');
    setError(null);

    rec.onstart = () => {
      setListening(true);
      setPermission((p) => (p === 'denied' ? p : 'granted'));
    };
    rec.onresult = (ev) => {
      let fin = '';
      let tmp = '';
      for (let i = 0; i < ev.results.length; i++) {
        const r = ev.results[i]!;
        if (r.isFinal) fin += r[0].transcript;
        else if (i >= ev.resultIndex) tmp += r[0].transcript;
      }
      finalRef.current = fin.trim();
      setTranscript(fin.trim());
      setInterim(tmp.trim());
    };
    rec.onerror = (ev) => {
      const code = mapError(ev.error);
      if (code === 'not-allowed') setPermission('denied');
      if (code) {
        setError(code);
        discardRef.current = true;
      }
    };
    rec.onend = () => {
      setListening(false);
      setInterim('');
      recRef.current = null;
      const text = finalRef.current;
      if (!discardRef.current && text) onFinalRef.current?.(text);
    };
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setError('other');
      setListening(false);
    }
  }, [Ctor, opts.lang]);

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  const cancel = useCallback(() => {
    discardRef.current = true;
    recRef.current?.abort();
    setListening(false);
    setInterim('');
  }, []);

  return { supported: !!Ctor, listening, interim, transcript, error, permission, start, stop, cancel };
}

export interface SpeechSynthesisState {
  supported: boolean;
  speaking: boolean;
  speak: (text: string) => void;
  cancel: () => void;
}

/** Spoken answers via SpeechSynthesis, preferring a natural local voice in the page language. */
export function useSpeechSynthesis(opts: { lang?: string; synth?: SpeechSynthesis } = {}): SpeechSynthesisState {
  const [synth] = useState<SpeechSynthesis | undefined>(() => opts.synth ?? (typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : undefined));
  const [speaking, setSpeaking] = useState(false);

  useEffect(() => () => synth?.cancel(), [synth]);

  const speak = useCallback(
    (text: string) => {
      if (!synth || typeof SpeechSynthesisUtterance === 'undefined' || !text.trim()) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const lang = opts.lang ?? 'en-US';
      u.lang = lang;
      u.rate = 1.03;
      const voices = synth.getVoices?.() ?? [];
      const prefix = lang.split('-')[0]!;
      u.voice = voices.find((v) => v.lang === lang && v.localService) ?? voices.find((v) => v.lang.startsWith(prefix)) ?? null;
      u.onstart = () => setSpeaking(true);
      u.onend = () => setSpeaking(false);
      u.onerror = () => setSpeaking(false);
      setSpeaking(true);
      synth.speak(u);
    },
    [synth, opts.lang],
  );

  const cancel = useCallback(() => {
    synth?.cancel();
    setSpeaking(false);
  }, [synth]);

  return { supported: !!synth, speaking, speak, cancel };
}
