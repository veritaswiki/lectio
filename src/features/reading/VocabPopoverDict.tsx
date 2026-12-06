import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { escapeRegExp } from '../../../shared/constants.ts';
import { formatClozeToken } from '../../../shared/syntaxBuilders.ts';
import {
  ALL_POS_STYLE_GROUPS,
  POS_STYLE_META,
  posShortToStyleGroup,
} from '../../../shared/posTagger.ts';
import type {
  PosStyleGroup,
  VocabDictHint,
  VocabDictSense,
} from '../../../shared/types.ts';
import { playDictAudioOrSpeak } from '../../lib/speech.ts';

export function buildContextualClozeFront(
  sentence: string | null,
  displayWord: string,
  clickedWord: string,
  meaningCue: string,
): string {
  const cleanCue = meaningCue
    .trim()
    .replace(/::/g, '：')
    .replace(/\}\}/g, ')')
    .slice(0, 42);
  const wrapCloze = (matched: string) => formatClozeToken(matched, cleanCue || undefined);

  const cleanSent = sentence?.trim() ?? '';
  if (!cleanSent) return wrapCloze(displayWord || clickedWord);

  for (const candidate of [clickedWord.trim(), displayWord.trim()]) {
    if (!candidate) continue;
    const escaped = escapeRegExp(candidate).replace(/\s+/g, '\\s+');
    const isCjk = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(candidate);
    const re = new RegExp(
      isCjk ? escaped : `(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
      'iu',
    );
    if (re.test(cleanSent)) {
      return cleanSent.replace(re, (m) => wrapCloze(m));
    }
  }
  return `${wrapCloze(displayWord || clickedWord)} — ${cleanSent}`;
}

export function posBadgeClassName(group: PosStyleGroup | null, active = false): string {
  const base = group ? `vocab-pos-badge is-pos-${group}` : 'vocab-pos-badge is-pos-other';
  return active ? `${base} is-on` : base;
}

export function splitMeaningGlosses(raw: string): string[] {
  return raw
    .split(/[；;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function renderHighlightedSentence(sentence: string, target: string): ReactNode {
  const clean = target.trim();
  if (!clean) return sentence;
  const escaped = escapeRegExp(clean).replace(/\s+/g, '\\s+');
  const isCjk = /[\u3040-\u30ff\u31f0-\u31ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(clean);
  const re = new RegExp(
    isCjk ? `(${escaped})` : `(?<![\\p{L}\\p{N}])(${escaped})(?![\\p{L}\\p{N}])`,
    'giu',
  );
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;
  while ((match = re.exec(sentence)) !== null) {
    if (match.index > lastIndex) {
      parts.push(sentence.slice(lastIndex, match.index));
    }
    parts.push(
      <mark key={`hit-${keyIdx++}`} className="vocab-sent-hit">
        {match[0]}
      </mark>,
    );
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) break;
  }
  if (parts.length === 0) return sentence;
  if (lastIndex < sentence.length) parts.push(sentence.slice(lastIndex));
  return parts;
}

export function getDockedRightMarginLeft(vw: number): number {
  if (typeof document === 'undefined' || vw <= 1080) return vw;
  const rail = document.querySelector<HTMLElement>(
    '.margin-rail:not(.is-dock-left):not(.is-dock-bottom):not(.is-floating)',
  );
  if (!rail || rail.dataset.state === 'closing') return vw;
  const rect = rail.getBoundingClientRect();
  if (rect.width <= 0 || rect.left >= vw || rect.left < 200) return vw;
  return rect.left;
}

export interface VocabPosPickerProps {
  selectedPos: string;
  busy: boolean;
  onBindPos: (pos: string) => void;
  onClose: () => void;
}

export function VocabPosPicker({
  selectedPos,
  busy,
  onBindPos,
  onClose,
}: VocabPosPickerProps) {
  return (
    <div className="vocab-pos-picker" role="group" aria-label="手动指定词性短标">
      {ALL_POS_STYLE_GROUPS.map((group) => {
        const meta = POS_STYLE_META[group];
        return (
          <button
            key={group}
            type="button"
            className={posBadgeClassName(group, selectedPos === meta.short)}
            title={`${meta.short} ${meta.zh}（${meta.lineStyle === 'dashed' ? '虚线' : '实线'}）`}
            disabled={busy}
            onClick={() => {
              onBindPos(meta.short);
              onClose();
            }}
          >
            {meta.short}
          </button>
        );
      })}
      {selectedPos && (
        <button
          type="button"
          className="vocab-pos-clear"
          disabled={busy}
          onClick={() => {
            onBindPos('');
            onClose();
          }}
        >
          清除
        </button>
      )}
    </div>
  );
}

export interface VocabDictSectionProps {
  displayWord: string;
  hint: VocabDictHint | null;
  loadingDict: boolean;
  senses: VocabDictSense[];
  filteredSenses: VocabDictSense[];
  activePosFilter: string;
  selectedPos: string;
  selectedGlossSet: ReadonlySet<string>;
  busy: boolean;
  onSetActivePosFilter: (pos: string) => void;
  onBindPos: (pos: string) => void;
  onSelectGloss: (gloss: string, pos: string, shiftKey: boolean) => void;
  onSpeakError?: (msg: string) => void;
}

export function VocabDictSection({
  displayWord,
  hint,
  loadingDict,
  senses,
  filteredSenses,
  activePosFilter,
  selectedPos,
  selectedGlossSet,
  busy,
  onSetActivePosFilter,
  onBindPos,
  onSelectGloss,
  onSpeakError,
}: VocabDictSectionProps) {
  const shouldRender =
    loadingDict ||
    Boolean(
      hint &&
        (hint.phonetic ||
          hint.phoneticUk ||
          hint.phoneticUs ||
          hint.morphNote ||
          senses.length > 0 ||
          (hint.inflections && hint.inflections.length > 0)),
    );
  if (!shouldRender) return null;

  return (
    <div className="vocab-dict">
      <div className="vocab-dict-meta">
        <div className="vocab-phonetics mono">
          {hint?.phoneticUs && (
            <button
              type="button"
              className="vocab-phonetic-btn"
              title="美式发音"
              onClick={() =>
                playDictAudioOrSpeak(
                  displayWord,
                  'en-US',
                  hint.audioUsUrl || hint.audioUrl,
                  0.94,
                  onSpeakError,
                )
              }
            >
              US /{hint.phoneticUs.replace(/^\/|\/$/g, '')}/
            </button>
          )}
          {hint?.phoneticUk && hint.phoneticUk !== hint.phoneticUs && (
            <button
              type="button"
              className="vocab-phonetic-btn"
              title="英式发音"
              onClick={() =>
                playDictAudioOrSpeak(
                  displayWord,
                  'en-GB',
                  hint.audioUkUrl || hint.audioUrl,
                  0.94,
                  onSpeakError,
                )
              }
            >
              UK /{hint.phoneticUk.replace(/^\/|\/$/g, '')}/
            </button>
          )}
          {!hint?.phoneticUs && !hint?.phoneticUk && hint?.phonetic && (
            <span className="vocab-phonetic-plain">{hint.phonetic}</span>
          )}
        </div>
        <div className="vocab-dict-meta-right">
          {loadingDict && (
            <span className="vocab-dict-loading">
              <Loader2 size={11} className="spin" />
              <span>查询词典…</span>
            </span>
          )}
          {!loadingDict && hint?.sources && hint.sources.length > 0 && (
            <span className="vocab-dict-sources mono">{hint.sources.join(' · ')}</span>
          )}
        </div>
      </div>

      {senses.length > 1 && (
        <div className="vocab-pos-tabs" role="tablist" aria-label="按词性筛选释义">
          <button
            type="button"
            role="tab"
            aria-selected={activePosFilter === 'all'}
            className={`vocab-pos-tab${activePosFilter === 'all' ? ' is-on' : ''}`}
            onClick={() => onSetActivePosFilter('all')}
          >
            全部
          </button>
          {senses.map((sense, idx) => {
            const key = sense.pos || `other-${idx}`;
            const label = sense.pos || '释义';
            const group = sense.posGroup ?? posShortToStyleGroup(sense.pos);
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activePosFilter === (sense.pos || 'other')}
                className={`${posBadgeClassName(group, activePosFilter === (sense.pos || 'other'))} is-tab`}
                onClick={() => onSetActivePosFilter(sense.pos || 'other')}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      {filteredSenses.length > 0 && (
        <div className="vocab-senses" aria-label="多词性释义选择">
          {filteredSenses.map((sense, senseIdx) => {
            const group = sense.posGroup ?? posShortToStyleGroup(sense.pos);
            const posLabel = sense.pos || '义';
            const glossItems =
              sense.items && sense.items.length > 0
                ? sense.items
                : sense.glosses.map((text) => ({ text, source: undefined }));
            return (
              <div key={`${sense.pos || 'sense'}-${senseIdx}`} className="vocab-sense-row">
                <button
                  type="button"
                  className={posBadgeClassName(group, Boolean(sense.pos) && selectedPos === sense.pos)}
                  disabled={busy || !sense.pos}
                  title={sense.pos ? `点击将此词词性设为 ${sense.pos}` : '通用释义'}
                  onClick={() => {
                    if (sense.pos) onBindPos(sense.pos);
                  }}
                >
                  {posLabel}
                </button>
                <div className="vocab-sense-glosses">
                  {glossItems.map((item) => {
                    const active = selectedGlossSet.has(item.text);
                    return (
                      <button
                        key={`${sense.pos}-${item.text}`}
                        type="button"
                        className={`vocab-gloss-chip${active ? ' is-on' : ''}`}
                        disabled={busy}
                        title="单击选用并自动绑定词性 · Shift+单击追加/取消多义"
                        onClick={(ev) => onSelectGloss(item.text, sense.pos, ev.shiftKey)}
                      >
                        <span>{item.text}</span>
                        {item.source && <span className="vocab-gloss-src">{item.source}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {hint?.inflections && hint.inflections.length > 0 && (
        <div className="vocab-inflections mono">
          {hint.inflections.slice(0, 5).map((inf) => (
            <span key={`${inf.label}-${inf.value}`} className="vocab-inflection-item">
              {inf.label} <strong>{inf.value}</strong>
            </span>
          ))}
        </div>
      )}

      {hint?.morphNote && <span className="vocab-morph">{hint.morphNote}</span>}
    </div>
  );
}
