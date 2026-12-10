import { ArrowUpRight, BookOpen, Loader2, Volume2 } from 'lucide-react';
import { ALL_POS_STYLE_GROUPS, normalizePosShort, POS_STYLE_META } from '../../../shared/posTagger.ts';
import type { VocabDictHint, VocabDictSense, VocabLevel, VocabStatus, VocabWord } from '../../../shared/types.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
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
  const copy = useWorkspaceCopy().lexicon;
  if (!lookupLoading && !offlineHint) return null;

  return (
    <div className="lex-dict-box">
      <div className="lex-dict-meta">
        <h3 className="lex-section-heading">{copy.dictHeading}</h3>
        {lookupLoading && (
          <span className="vocab-dict-loading">
            <Loader2 size={12} className="spin" /> {copy.dictLoading}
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
  const copy = useWorkspaceCopy().lexicon;
  return (
    <>
      {selectedWord.last_sentence && (
        <div className="lex-block">
          <h3 className="lex-section-heading">{copy.recentSentence}</h3>
          <blockquote className="lex-sentence-quote">
            <p>{selectedWord.last_sentence}</p>
            <button
              type="button"
              className="btn-link"
              onClick={() =>
                speakText(selectedWord.last_sentence!, selectedWord.lang, 0.96)
              }
            >
              <Volume2 size={13} strokeWidth={1.75} /> {copy.speakSentence}
            </button>
          </blockquote>
        </div>
      )}

      <div className="lex-block">
        <div className="lex-occ-head">
          <h3 className="lex-section-heading">
            <BookOpen size={13} strokeWidth={1.75} /> {copy.occurrences(sourceOccurrences.length)}
          </h3>
        </div>
        {sourceOccurrences.length === 0 ? (
          <div className="lex-occ-empty">
            {copy.occurrencesEmpty(selectedWord.occurrence_count)}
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
                    {copy.openSource} <ArrowUpRight size={13} strokeWidth={1.75} />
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
  const copy = useWorkspaceCopy().lexicon;
  const masteryOptions: ReadonlyArray<{ value: LexiconMasteryValue; label: string; title: string }> = [
    { value: '1', label: '1', title: 'L1' },
    { value: '2', label: '2', title: 'L2' },
    { value: '3', label: '3', title: 'L3' },
    { value: '4', label: '4', title: 'L4' },
    { value: 'known', label: copy.masteryKnown, title: copy.masteryKnown },
    { value: 'ignored', label: copy.masteryIgnored, title: copy.masteryIgnored },
  ];
  return (
    <>
      <div className="lex-block">
        <h3 className="lex-section-heading">{copy.posHeading}</h3>
        <div className="lex-pos-selector" role="group" aria-label={copy.posHeading}>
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
        <h3 className="lex-section-heading">{copy.masteryHeading}</h3>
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
          aria-label={copy.masteryHeading}
          size="sm"
          className="lex-mastery-seg"
          options={masteryOptions.map((opt) => ({
            ...opt,
            disabled: saving,
          }))}
        />
      </div>
    </>
  );
}
