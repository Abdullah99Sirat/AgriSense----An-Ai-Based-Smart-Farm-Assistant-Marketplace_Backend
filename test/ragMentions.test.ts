import { describe, expect, it } from 'vitest';
import {
  findCropMentionedIn,
  findDiseaseMentionedIn,
  normalizeBangla,
} from '../src/services/rag/corpus';

/**
 * Naming a disease in a question.
 *
 * The corpus is 48 chunks built from one template, so within a crop every
 * embedding sits in a 0.05 band: "ধানের ব্লাস্ট রোগে কী ওষুধ দেব" scored the
 * blast protocol 0.7966 while a neighbour scored 0.8077. A threshold cannot
 * separate a gap of 0.011, but the farmer already did — by naming the disease.
 *
 * These tests pin the reader that turns that name back into an id.
 */

describe('normalizeBangla', () => {
  it('treats the spellings farmers actually type as equal', () => {
    // Both are in the corpus / in common use, and they differ by one matra.
    expect(normalizeBangla('বাদামী দাগ')).toBe(normalizeBangla('বাদামি দাগ'));
    expect(normalizeBangla('পাতা কুঁকড়ানো')).toBe(normalizeBangla('পাতা কোঁকড়ানো'));
  });

  it('keeps the hasanta, because it changes which consonants are joined', () => {
    expect(normalizeBangla('কাণ্ড')).not.toBe(normalizeBangla('কান্ড').replace('্', ''));
  });

  it('leaves an empty string empty rather than inventing a match', () => {
    expect(normalizeBangla('   ')).toBe('');
  });
});

describe('findCropMentionedIn', () => {
  it('reads the crop out of an inflected Bangla noun', () => {
    // "আলুতে" and "ধানের" attach the case ending directly to the noun, which is
    // why a word-boundary rule cannot be used here.
    expect(findCropMentionedIn('আলুতে নাবি ধসা ধরলে কী করব')).toBe('Potato');
    expect(findCropMentionedIn('ধানের ব্লাস্ট রোগে কী ওষুধ দেব')).toBe('Rice');
  });

  it('prefers the longer name when one contains another', () => {
    expect(findCropMentionedIn('মিষ্টি কুমড়ার বীজ')).toBe('Cucurbits');
  });

  it('says nothing when no crop is named', () => {
    expect(findCropMentionedIn('জমিতে পোকা লেগেছে')).toBeNull();
  });

  it('can be wrong on a short alias, which is why it is only a hint', () => {
    // "আমার" contains "আম". There is no cheap way to tell them apart without a
    // morphology, so the answer is documented as a hint and every caller falls
    // back to the whole corpus when the narrowed pool is empty.
    expect(findCropMentionedIn('আমার জমিতে পোকা লেগেছে')).toBe('Mango');
  });
});

describe('findDiseaseMentionedIn', () => {
  const idOf = (text: string, crop?: string | null) =>
    findDiseaseMentionedIn(text, crop)?.diseaseId ?? null;

  it('resolves a named disease to its id', () => {
    expect(idOf('ধানের ব্লাস্ট রোগে কী ওষুধ দেব', 'Rice')).toBe('RICE_BLAST');
    expect(idOf('ধানের পাতায় বাদামি দাগ', 'Rice')).toBe('RICE_BS');
    expect(idOf('আলুতে নাবি ধসা ধরলে কী করব', 'Potato')).toBe('POT_LB');
  });

  it('lands on the right spelling variant', () => {
    // The corpus stores "পাতা কুঁকড়ানো"; the question uses "কোঁকড়ানো".
    expect(idOf('টমেটোর পাতা কোঁকড়ানো ভাইরাসের প্রতিকার', 'Tomato')).toBe('TOM_LCV');
  });

  it('uses the crop to tell two diseases of the same name apart', () => {
    // "নাবি ধসা" exists for both potato and tomato.
    expect(idOf('নাবি ধসা', 'Potato')).toBe('POT_LB');
    expect(idOf('নাবি ধসা', 'Tomato')).toBe('TOM_LB');
  });

  it('refuses a name that two crops share when no crop is named', () => {
    // "বাদামী দাগ" is rice brown spot *and* wheat brown spot. Picking whichever
    // the corpus lists first would ground the answer on corpus order, so the
    // caller falls back to vector search instead.
    expect(findDiseaseMentionedIn('পাতায় বাদামি দাগ')).toBeNull();
    // With the crop named it is no longer ambiguous.
    expect(idOf('ধানের পাতায় বাদামি দাগ', 'Rice')).toBe('RICE_BS');
  });

  it('matches a name that carries a parenthetical annotation', () => {
    // The tomato entry is labelled "Early Blight (Alternaria leaf blight)", so
    // the bare words have to match — otherwise the lookup fell through to
    // potato's "Early Blight" and then excluded it on the crop.
    expect(idOf('Tomato early blight', 'Tomato')).toBe('TOM_EB');
    expect(idOf('টমেটোতে আগাম ধসা', 'Tomato')).toBe('TOM_EB');
  });

  it('reports the crop that owns the disease, not the hint', () => {
    // "আমার" contains "আম" (mango). The widened lookup finds rice blast, and
    // the mention must carry Rice — a caller that re-applied the mango hint
    // would filter the protocol it had just found back out.
    const mention = findDiseaseMentionedIn('আমার জমিতে ব্লাস্ট রোগ', 'Mango');
    expect(mention).toEqual({ diseaseId: 'RICE_BLAST', crop: 'Rice' });
  });

  it('says nothing for a symptom with no disease name in it', () => {
    expect(idOf('পাতা হলদে হয়ে যাচ্ছে', 'Rice')).toBeNull();
  });

  it('prefers the longer of two overlapping names', () => {
    // "আগাম ধসা" and "নাবি ধসা" both end in "ধসা"; the full name must win.
    expect(idOf('আলুতে আগাম ধসা', 'Potato')).toBe('POT_EB');
  });
});
