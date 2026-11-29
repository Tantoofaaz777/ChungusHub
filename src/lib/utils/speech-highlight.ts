import { contrastRatio } from './contrast';

/** Opaque accent backing makes contrast independent of photos, glass and dialogue colors. */
export function speechHighlightInk(accent: string): '#000000' | '#ffffff' {
 return contrastRatio('#000000', accent) >= contrastRatio('#ffffff', accent) ? '#000000' : '#ffffff';
}

function normalize(text: string) {
 const offsets: number[] = [], chars: string[] = [];
 let space = false;
 for (let i = 0; i < text.length; i++) {
  if (/\s/u.test(text[i])) {
   if (chars.length && !space) { offsets.push(i); chars.push(' '); space = true; }
  } else { offsets.push(i); chars.push(text[i]); space = false; }
 }
 if (space) { offsets.pop(); chars.pop(); }
 return { text: chars.join(''), offsets };
}
type TextGroups = Map<string, { offsets: number[]; start: number }[]>;

function groupText(text: string, segmenter?: Intl.Segmenter): TextGroups {
 const groups: TextGroups = new Map();
 function add(text: string, start: number) {
  const normalized = normalize(text);
  if (!normalized.text) return;
  const group = groups.get(normalized.text) ?? [];
  group.push({ offsets: normalized.offsets, start });
  groups.set(normalized.text, group);
 }
 for (const match of text.matchAll(/[^\n]+/g)) {
  if (segmenter) {
   for (const sentence of segmenter.segment(match[0])) add(sentence.segment, match.index + sentence.index);
  } else add(match[0], match.index);
 }
 return groups;
}

/** Map original speech text to displayed text without guessing at altered/repeated passages.
 * Formatting and whitespace may differ. Added tracker widgets do not affect speech.
 * Match intact blocks first, then unique intact sentences within changed blocks. */
export function mapSpeechToDisplay(source: string, display: string): Int32Array {
 const result = new Int32Array(source.length).fill(-1);
 if (!source || source.length > 80000 || display.length > 250000) return result;
 const a = normalize(source), b = normalize(display);
 if (!a.text) return result;
 const full = b.text.indexOf(a.text);
 const word = /[\p{L}\p{N}_]/u;
 const boundary = full >= 0 && (!word.test(a.text[0]) || full === 0 || !word.test(b.text[full - 1])) &&
  (!word.test(a.text.at(-1)!) || full + a.text.length === b.text.length || !word.test(b.text[full + a.text.length]));
 if (boundary && b.text.indexOf(a.text, full + 1) < 0) {
  for (let i = 0; i < a.offsets.length; i++) result[a.offsets[i]] = b.offsets[full + i];
  return result;
 }
 const sourceBlocks = groupText(source), displayBlocks = groupText(display);
 let hasUnmatchedBlock = false;
 for (const [text, originals] of sourceBlocks) {
  const visible = displayBlocks.get(text);
  if (!visible || visible.length !== originals.length) { hasUnmatchedBlock = true; continue; }
  originals.forEach((original, occurrence) => {
   const target = visible[occurrence];
   for (let i = 0; i < original.offsets.length; i++) result[original.start + original.offsets[i]] = target.start + target.offsets[i];
  });
 }
 if (hasUnmatchedBlock && typeof Intl.Segmenter === 'function') {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const displayedSentences = groupText(display, segmenter);
  for (const [text, originals] of groupText(source, segmenter)) {
   const visible = displayedSentences.get(text);
   if (originals.length !== 1 || visible?.length !== 1) continue;
   const [original] = originals, [target] = visible;
   if (result[original.start + original.offsets[0]] >= 0) continue;
   for (let i = 0; i < original.offsets.length; i++) result[original.start + original.offsets[i]] = target.start + target.offsets[i];
  }
 }
 return result;
}
