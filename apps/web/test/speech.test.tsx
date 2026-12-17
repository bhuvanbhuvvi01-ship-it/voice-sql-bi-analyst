import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRecognitionCtor, useSpeechRecognition, useSpeechSynthesis, type RecognitionLike, type RecognitionResultEvent } from '../src/lib/speech';

/** Scriptable fake of the Web Speech API recogniser. */
class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  lang = '';
  continuous = true;
  interimResults = false;
  maxAlternatives = 5;
  started = false;
  onstart: RecognitionLike['onstart'] = null;
  onresult: RecognitionLike['onresult'] = null;
  onerror: RecognitionLike['onerror'] = null;
  onend: RecognitionLike['onend'] = null;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started = true;
    this.onstart?.(new Event('start'));
  }
  stop() {
    this.onend?.(new Event('end'));
  }
  abort() {
    this.onerror?.({ error: 'aborted' });
    this.onend?.(new Event('end'));
  }
  /** Emits a result list; `final` marks which entries are final. */
  emit(parts: [string, boolean][], resultIndex = 0) {
    const results = parts.map(([t, isFinal]) => Object.assign({ 0: { transcript: t }, length: 1 }, { isFinal }));
    this.onresult?.({ resultIndex, results } as unknown as RecognitionResultEvent);
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.(new Event('end'));
  }
}

const last = () => FakeRecognition.instances[FakeRecognition.instances.length - 1]!;

beforeEach(() => {
  FakeRecognition.instances = [];
});

describe('getRecognitionCtor', () => {
  it('finds the standard or webkit-prefixed constructor, or nothing', () => {
    expect(getRecognitionCtor({ SpeechRecognition: FakeRecognition })).toBe(FakeRecognition);
    expect(getRecognitionCtor({ webkitSpeechRecognition: FakeRecognition })).toBe(FakeRecognition);
    expect(getRecognitionCtor({})).toBeUndefined();
  });
});

describe('useSpeechRecognition', () => {
  it('configures the recogniser for interim English results', () => {
    const { result } = renderHook(() => useSpeechRecognition({ ctor: FakeRecognition }));
    expect(result.current.supported).toBe(true);
    act(() => result.current.start());
    expect(last()).toMatchObject({ lang: 'en-US', interimResults: true, continuous: false, maxAlternatives: 1, started: true });
    expect(result.current.listening).toBe(true);
  });

  it('streams interim text, then submits the final transcript once when recognition ends', () => {
    const onFinal = vi.fn();
    const { result } = renderHook(() => useSpeechRecognition({ ctor: FakeRecognition, onFinal }));
    act(() => result.current.start());
    act(() => last().emit([['revenue by', false]]));
    expect(result.current.interim).toBe('revenue by');
    expect(result.current.transcript).toBe('');
    act(() => last().emit([['revenue by month', true], [' in 20', false]], 1));
    expect(result.current.transcript).toBe('revenue by month');
    expect(result.current.interim).toBe('in 20');
    act(() => last().emit([['revenue by month', true], [' in 2025', true]], 1));
    expect(onFinal).not.toHaveBeenCalled();
    act(() => last().stop());
    expect(onFinal).toHaveBeenCalledTimes(1);
    expect(onFinal).toHaveBeenCalledWith('revenue by month in 2025');
    expect(result.current.listening).toBe(false);
    expect(result.current.interim).toBe('');
  });

  it('does not submit when nothing was heard or when cancelled', () => {
    const onFinal = vi.fn();
    const { result } = renderHook(() => useSpeechRecognition({ ctor: FakeRecognition, onFinal }));
    act(() => result.current.start());
    act(() => last().stop());
    act(() => result.current.start());
    act(() => last().emit([['drop the table', true]]));
    act(() => result.current.cancel());
    expect(onFinal).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });

  it('handles a denied microphone permission', () => {
    const onFinal = vi.fn();
    const { result } = renderHook(() => useSpeechRecognition({ ctor: FakeRecognition, onFinal }));
    act(() => result.current.start());
    act(() => last().fail('not-allowed'));
    expect(result.current.error).toBe('not-allowed');
    expect(result.current.permission).toBe('denied');
    expect(result.current.listening).toBe(false);
    expect(onFinal).not.toHaveBeenCalled();
  });

  it('maps no-speech and other errors', () => {
    const { result } = renderHook(() => useSpeechRecognition({ ctor: FakeRecognition }));
    act(() => result.current.start());
    act(() => last().fail('no-speech'));
    expect(result.current.error).toBe('no-speech');
    act(() => result.current.start());
    expect(result.current.error).toBeNull();
    act(() => last().fail('audio-capture'));
    expect(result.current.error).toBe('audio-capture');
  });

  it('falls back gracefully where the Web Speech API is missing', () => {
    const { result } = renderHook(() => useSpeechRecognition());
    expect(result.current.supported).toBe(false);
    act(() => result.current.start());
    expect(result.current.error).toBe('unsupported');
    expect(result.current.listening).toBe(false);
  });

  it('aborts an active recogniser on unmount', () => {
    const { result, unmount } = renderHook(() => useSpeechRecognition({ ctor: FakeRecognition }));
    act(() => result.current.start());
    const spy = vi.spyOn(last(), 'abort');
    unmount();
    expect(spy).toHaveBeenCalled();
  });
});

describe('useSpeechSynthesis', () => {
  it('speaks text with an English voice and cancels previous speech', () => {
    const spoken: { text: string; lang: string; onend: (() => void) | null }[] = [];
    class Utterance {
      lang = '';
      rate = 1;
      voice: unknown = null;
      onstart: (() => void) | null = null;
      onend: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor(public text: string) {}
    }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance);
    const synth = {
      speak: vi.fn((u: Utterance) => spoken.push(u)),
      cancel: vi.fn(),
      getVoices: () => [{ lang: 'en-US', localService: true, name: 'Local' }],
    } as unknown as SpeechSynthesis;
    const { result } = renderHook(() => useSpeechSynthesis({ synth }));
    expect(result.current.supported).toBe(true);
    act(() => result.current.speak('Revenue is $1.5 million.'));
    expect(synth.cancel).toHaveBeenCalled();
    expect(spoken[0]).toMatchObject({ text: 'Revenue is $1.5 million.', lang: 'en-US', voice: { name: 'Local' } });
    expect(result.current.speaking).toBe(true);
    act(() => spoken[0]!.onend?.());
    expect(result.current.speaking).toBe(false);
    act(() => result.current.speak('   '));
    expect(spoken).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});
