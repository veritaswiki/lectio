/**
 * Symbiote Single Source of Truth — Web Speech & Dictionary Audio Engine
 *
 * Centralizes browser speech synthesis (`window.speechSynthesis`) voice selection,
 * cancellation, and dictionary audio playback with Web Speech fallback.
 */
import { detectLanguage, speechLangTag } from '../../shared/vocab.ts';

export interface SpeakOptions {
  langHint?: string;
  rate?: number;
  onStart?: () => void;
  onEnd?: () => void;
  onCancel?: () => void;
  onError?: (msg: string, errorCode?: string) => void;
}

export function isSpeechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function stopSpeech(): void {
  if (!isSpeechSupported()) return;
  window.speechSynthesis.cancel();
}

function selectVoiceForTag(synth: SpeechSynthesis, tag: string): SpeechSynthesisVoice | undefined {
  const voices = synth.getVoices?.() ?? [];
  if (voices.length === 0) return undefined;
  const low = tag.toLowerCase();
  const prefix = low.split('-')[0] ?? low;
  return (
    voices.find((v) => v.lang.toLowerCase() === low) ??
    voices.find(
      (v) => v.lang.toLowerCase().startsWith(`${prefix}-`) || v.lang.toLowerCase() === prefix,
    )
  );
}

export function speakText(
  text: string,
  langHint?: string,
  rate?: number,
  onError?: (msg: string) => void,
): boolean;
export function speakText(text: string, options: SpeakOptions): boolean;
export function speakText(
  text: string,
  langHintOrOptions?: string | SpeakOptions,
  rateArg = 0.94,
  onErrorArg?: (msg: string) => void,
): boolean {
  const opts: SpeakOptions =
    typeof langHintOrOptions === 'object' && langHintOrOptions !== null
      ? langHintOrOptions
      : { langHint: langHintOrOptions, rate: rateArg, onError: onErrorArg };

  const clean = text.trim();
  if (!isSpeechSupported() || !clean) {
    if (!isSpeechSupported()) {
      opts.onError?.('当前浏览器环境不支持语音朗读');
    }
    return false;
  }

  const synth = window.speechSynthesis;
  synth.cancel();

  const utter = new SpeechSynthesisUtterance(clean);
  const tag = speechLangTag(opts.langHint || detectLanguage(clean));
  utter.lang = tag;
  utter.rate = opts.rate ?? 0.94;

  const matched = selectVoiceForTag(synth, tag);
  if (matched) utter.voice = matched;

  if (opts.onStart) utter.onstart = opts.onStart;
  if (opts.onEnd) utter.onend = opts.onEnd;
  utter.onerror = (ev) => {
    if (ev.error === 'interrupted' || ev.error === 'canceled') {
      opts.onCancel?.();
      return;
    }
    opts.onError?.(`语音朗读不可用（${ev.error || '无可用语音包'}）`, ev.error);
  };

  synth.speak(utter);
  return true;
}

export function playDictAudioOrSpeak(
  text: string,
  langHint?: string,
  audioUrl?: string,
  rate = 0.94,
  onError?: (msg: string) => void,
): void {
  const cleanAudio = audioUrl?.trim();
  if (cleanAudio && rate >= 0.9 && typeof Audio !== 'undefined') {
    try {
      const audio = new Audio(cleanAudio);
      const promise = audio.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch(() => {
          speakText(text, langHint, rate, onError);
        });
      }
      return;
    } catch {
      // fall back to Web Speech API
    }
  }
  speakText(text, langHint, rate, onError);
}
