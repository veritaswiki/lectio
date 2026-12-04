import { useCallback, useEffect, useRef, useState } from 'react';
import { plainText } from '../../../shared/parser.ts';
import type { TtsRateOption } from '../../app/useReadingPrefs.ts';
import { isSpeechSupported, speakText, stopSpeech } from '../../lib/speech.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export const TTS_RATES: readonly TtsRateOption[] = [1, 1.25, 1.5] as const;

export interface UseReadingAudioOptions {
  topicId: string | null;
  blocks: readonly string[];
  defaultRate: TtsRateOption;
  onUpdateDefaultRate: (rate: TtsRateOption) => void;
  onJumpToBlock: (blockIndex: number) => void;
  toast: ToastFn;
}

export interface ReadingAudioController {
  isSpeaking: boolean;
  speakingBlock: number | null;
  ttsRate: TtsRateOption;
  stopTts: () => void;
  speakFrom: (blockIndex: number, rateOverride?: number) => void;
  toggleSpeak: (fallbackBlockIndex: number) => void;
  changeRate: (rate: TtsRateOption) => void;
}

export function useReadingAudio({
  topicId,
  blocks,
  defaultRate,
  onUpdateDefaultRate,
  onJumpToBlock,
  toast,
}: UseReadingAudioOptions): ReadingAudioController {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingBlock, setSpeakingBlock] = useState<number | null>(null);
  const [ttsRate, setTtsRate] = useState<TtsRateOption>(defaultRate);

  const ttsRateRef = useRef<TtsRateOption>(defaultRate);
  const ttsSessionRef = useRef(0);
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;

  useEffect(() => {
    setTtsRate(defaultRate);
  }, [defaultRate]);

  useEffect(() => {
    ttsRateRef.current = ttsRate;
  }, [ttsRate]);

  const stopTts = useCallback(() => {
    ttsSessionRef.current += 1;
    stopSpeech();
    setIsSpeaking(false);
    setSpeakingBlock(null);
  }, []);

  // Stop & reset when switching documents
  useEffect(() => {
    ttsSessionRef.current += 1;
    stopSpeech();
    setIsSpeaking(false);
    setSpeakingBlock(null);
  }, [topicId]);

  // Cleanup active speech on unmount
  useEffect(() => {
    return () => {
      ttsSessionRef.current += 1;
      stopSpeech();
    };
  }, []);

  const speakFrom = useCallback(
    (idx: number, rateOverride?: number) => {
      if (!isSpeechSupported()) {
        toast('当前环境不支持语音合成', true);
        return;
      }
      const currentBlocks = blocksRef.current;
      let cur = Math.max(0, idx);
      let clean = '';
      while (cur < currentBlocks.length) {
        clean = plainText(currentBlocks[cur] ?? '').trim();
        if (clean) break;
        cur += 1;
      }
      if (cur >= currentBlocks.length || !clean) {
        stopTts();
        return;
      }
      const session = ++ttsSessionRef.current;
      setIsSpeaking(true);
      setSpeakingBlock(cur);
      onJumpToBlock(cur);

      const activeRate = rateOverride ?? ttsRateRef.current;
      const started = speakText(clean, {
        rate: activeRate,
        onEnd: () => {
          if (ttsSessionRef.current === session) speakFrom(cur + 1);
        },
        onCancel: () => {
          if (ttsSessionRef.current === session) stopTts();
        },
        onError: (_msg, errorCode) => {
          if (ttsSessionRef.current !== session) return;
          stopTts();
          toast(`朗读中断（${errorCode || '当前环境无可用语音包'}）`, true);
        },
      });
      if (!started && ttsSessionRef.current === session) {
        stopTts();
      }
    },
    [onJumpToBlock, stopTts, toast],
  );

  const toggleSpeak = useCallback(
    (fallbackBlockIndex: number) => {
      if (isSpeaking) {
        stopTts();
      } else {
        speakFrom(speakingBlock ?? fallbackBlockIndex);
      }
    },
    [isSpeaking, speakFrom, speakingBlock, stopTts],
  );

  const changeRate = useCallback(
    (rate: TtsRateOption) => {
      ttsRateRef.current = rate;
      setTtsRate(rate);
      onUpdateDefaultRate(rate);
      if (isSpeaking && speakingBlock !== null) {
        speakFrom(speakingBlock, rate);
      }
    },
    [isSpeaking, onUpdateDefaultRate, speakFrom, speakingBlock],
  );

  return {
    isSpeaking,
    speakingBlock,
    ttsRate,
    stopTts,
    speakFrom,
    toggleSpeak,
    changeRate,
  };
}
