import { ArrowUpRight, BookOpen, Loader2, Volume2 } from 'lucide-react';
import { ALL_POS_STYLE_GROUPS, normalizePosShort, POS_STYLE_META } from '../../../shared/posTagger.ts';
import type { VocabDictHint, VocabDictSense, VocabLevel, VocabStatus, VocabWord } from '../../../shared/types.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import { speakText } from '../../lib/speech.ts';

export interface LexiconDictHintsBlockProps {
  lookupLoading: boolean;
  offlineHint: VocabDictHint | null;
  dictSenses: VocabDictSense[];
  draftPos: string;
  draftMeaning: string;
  onSelectPos: (pos: string) => void;
  onApplyGloss: (gloss: string, sensePos?: string, append?: boolean) => void;
}

export function LexiconDictHintsBlock({
  lookupLoading,
  offlineHint,
  dictSenses,
  draftPos,
  draftMeaning,
  onSelectPos,
  onApplyGloss,
}: LexiconDictHintsBlockProps) {
  if (!lookupLoading && !offlineHint) return null;

  return (
    <div className="lex-dict-box">
      <div className="lex-dict-meta">
        <h3 className="lex-section-heading">词典释义</h3>
        {lookupLoading && (
          <span className="vocab-dict-loading">
            <Loader2 size={12} className="spin" /> 查询在线词典…
          </span>
        )}
        {offlineHint?.phoneticUs && (
          <span className="mono lex-phonetic">
            US /{offlineHint.phoneticUs.replace(/^\/|\/$/g, '')}/
          </span>
        )}
        {offlineHint?.phoneticUk && offlineHint.phoneticUk !== offlineHint.phoneticUs && (
          <span className="mono lex-phonetic">
            UK /{offlineHint.phoneticUk.replace(/^\/|\/$/g, '')}/
          </span>
        )}
        {!offlineHint?.phoneticUs && !offlineHint?.phoneticUk && offlineHint?.phonetic && (
          <span className="mono lex-phonetic">{offlineHint.phonetic}</span>
        )}
        {offlineHint?.sources && offlineHint.sources.length > 0 && (
          <span className="lex-dict-sources mono">{offlineHint.sources.join(' · ')}</span>
        )}
        {offlineHint?.morphNote && (
          <span className="vocab-morph">{offlineHint.morphNote}</span>
        )}
      </div>
      {dictSenses.length > 0 && (
        <div className="lex-senses">
          {dictSenses.map((sense, idx) => {
            const items =
              sense.items && sense.items.length > 0
                ? sense.items
                : sense.glosses.map((text) => ({ text, source: undefined }));
            return (
              <div key={`${sense.pos || 'sense'}-${idx}`} className="lex-sense-row">
                <button
                  type="button"
                  className={`lex-pos-tag mono${Boolean(sense.pos) && draftPos === sense.pos ? ' is-on' : ''}`}
                  disabled={!sense.pos}
                  title={sense.pos ? `选定词性 ${sense.pos}` : '通用释义'}
                  onClick={() => {
                    if (sense.pos) onSelectPos(normalizePosShort(sense.pos));
                  }}
                >
                  {sense.pos || '义'}
                </button>
                <div className="lex-sense-glosses">
                  {items.map((item) => (
                    <button
                      key={`${sense.pos}-${item.text}`}
                      type="button"
                      className={`lex-gloss-item${draftMeaning.includes(item.text) ? ' is-on' : ''}`}
                      title={`${item.source ? `来源：${item.source} · ` : ''}单击填入释义 · Shift+单击追加`}
                      onClick={(ev) => onApplyGloss(item.text, sense.pos, ev.shiftKey)}
                    >
                      {item.text}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface LexiconSourceOccurrence {
  topicId: string;
  title: string;
  sentence: string | null;
}

export interface LexiconOccurrencesBlockProps {
  selectedWord: VocabWord;
  sourceOccurrences: LexiconSourceOccurrence[];
  onOpenTopic: (topicId: string) => void;
}

export function LexiconOccurrencesBlock({
  selectedWord,
  sourceOccurrences,
  onOpenTopic,
}: LexiconOccurrencesBlockProps) {
  return (
    <>
      {selectedWord.last_sentence && (
        <div className="lex-block">
          <h3 className="lex-section-heading">最近记录语境例句</h3>
          <blockquote className="lex-sentence-quote">
            <p>{selectedWord.last_sentence}</p>
            <button
              type="button"
              className="btn-link"
              onClick={() =>
                speakText(selectedWord.last_sentence!, selectedWord.lang, 0.96)
              }
            >
              <Volume2 size={13} strokeWidth={1.75} /> 朗读例句
            </button>
          </blockquote>
        </div>
      )}

      <div className="lex-block">
        <div className="lex-occ-head">
          <h3 className="lex-section-heading">
            <BookOpen size={13} strokeWidth={1.75} /> 原文出处 ({sourceOccurrences.length})
          </h3>
        </div>
        {sourceOccurrences.length === 0 ? (
          <div className="lex-occ-empty">
            暂无已加载正文匹配的文档（全库累计出现 {selectedWord.occurrence_count} 次）。
          </div>
        ) : (
          <div className="lex-occ-list">
            {sourceOccurrences.map((occ) => (
              <div key={occ.topicId} className="lex-occ-card">
                <div className="lex-occ-card-head">
                  <strong>{occ.title}</strong>
                  <button
                    type="button"
                    className="btn-link lex-open-topic"
                    onClick={() => onOpenTopic(occ.topicId)}
                  >
                    原文 <ArrowUpRight size={13} strokeWidth={1.75} />
                  </button>
                </div>
                {occ.sentence && <p className="lex-occ-sentence">{occ.sentence}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

export type LexiconMasteryValue = '1' | '2' | '3' | '4' | 'known' | 'ignored';

const MASTERY_OPTIONS: ReadonlyArray<{ value: LexiconMasteryValue; label: string; title: string }> = [
  { value: '1', label: '1', title: '1 级：新识' },
  { value: '2', label: '2', title: '2 级：有印象' },
  { value: '3', label: '3', title: '3 级：熟悉' },
  { value: '4', label: '4', title: '4 级：快掌握' },
  { value: 'known', label: '熟词', title: '已掌握（K）' },
  { value: 'ignored', label: '忽略', title: '忽略此词（X）' },
];

export interface LexiconPosAndMasteryProps {
  draftPos: string;
  currentMastery: LexiconMasteryValue;
  saving: boolean;
  onSelectPos: (next: string) => void;
  onSelectStatusLevel: (status: VocabStatus, level?: VocabLevel) => void;
}

export function LexiconPosAndMastery({
  draftPos,
  currentMastery,
  saving,
  onSelectPos,
  onSelectStatusLevel,
}: LexiconPosAndMasteryProps) {
  return (
    <>
      <div className="lex-block">
        <h3 className="lex-section-heading">词性</h3>
        <div className="lex-pos-selector" role="group" aria-label="选择词性">
          {ALL_POS_STYLE_GROUPS.map((group) => {
            const meta = POS_STYLE_META[group];
            const active = draftPos === meta.short;
            return (
              <button
                key={group}
                type="button"
                className={`lex-pos-opt mono${active ? ' is-on' : ''}`}
                aria-pressed={active}
                title={`${meta.short} ${meta.zh}`}
                onClick={() => onSelectPos(active ? '' : meta.short)}
              >
                {meta.short}
              </button>
            );
          })}
        </div>
      </div>

      <div className="lex-block">
        <h3 className="lex-section-heading">熟悉度</h3>
        <UiSegmentedControl<LexiconMasteryValue>
          value={currentMastery}
          onValueChange={(next) => {
            if (next === 'ignored') {
              onSelectStatusLevel('ignored');
            } else if (next === 'known') {
              onSelectStatusLevel('known', 5);
            } else {
              onSelectStatusLevel('learning', Number(next) as VocabLevel);
            }
          }}
          aria-label="设置熟悉度"
          size="sm"
          className="lex-mastery-seg"
          options={MASTERY_OPTIONS.map((opt) => ({
            ...opt,
            disabled: saving,
          }))}
        />
      </div>
    </>
  );
}
