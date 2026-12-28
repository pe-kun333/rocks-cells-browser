// カードの長文メモのデータ・保存の試験（DOM を使わない）
import { describe, expect, it } from 'vitest';

import type { CheckedRead } from '../src/data';
import {
  CARD_NOTE_LIMITS,
  CARD_NOTES_FORMAT,
  CARD_NOTES_VERSION,
  cardNotesFileName,
  type CardNotesIo,
  emptyCardNotes,
  loadCardNotes,
  parseCardNotes,
  saveCardNotes,
  serializeCardNotes,
  setCardNote,
  toCardNotesFile,
} from '../src/card-notes';

const ID = 'm1abc2defg';
const FILE = cardNotesFileName(ID) as string;

function fakeIo(files: Record<string, unknown> = {}, opts: { failWrite?: string } = {}) {
  const store = new Map<string, unknown>(Object.entries(files));
  const writes: { name: string; value: unknown }[] = [];
  const reads: string[] = [];
  const io: CardNotesIo = {
    async read(name): Promise<CheckedRead<unknown>> {
      reads.push(name);
      if (!store.has(name)) return { status: 'missing' };
      const value = store.get(name);
      return value === 'FAIL' ? { status: 'failed' } : { status: 'ok', value };
    },
    async write(name, value) {
      if (opts.failWrite === name) return false;
      writes.push({ name, value: structuredClone(value) });
      store.set(name, structuredClone(value));
      return true;
    },
  };
  return { io, store, writes, reads };
}

const fileOf = (notes: Record<string, unknown> = { r1: { text: '長文のメモ', updatedAt: 100 } }, over: Record<string, unknown> = {}) => ({
  format: CARD_NOTES_FORMAT,
  version: CARD_NOTES_VERSION,
  memoId: ID,
  updatedAt: 200,
  notes,
  ...over,
});

describe('ファイル名の検査', () => {
  it('安全なメモ id は card-notes/<id>.json を返す', () => {
    expect(cardNotesFileName('m1_abc-9')).toBe('card-notes/m1_abc-9.json');
    expect(cardNotesFileName('a'.repeat(64))).toBe(`card-notes/${'a'.repeat(64)}.json`);
  });
  it('空・スラッシュ・ドット・長すぎる id は null', () => {
    for (const bad of ['', 'a/b', '../x', 'a.json', '日本語', 'a'.repeat(65)]) {
      expect(cardNotesFileName(bad), bad).toBeNull();
    }
  });
});

describe('parseCardNotes と往復', () => {
  it('正しいファイルを読み、toCardNotesFile と往復できる', () => {
    const raw = fileOf({
      r1: { text: '一行目\n二行目', updatedAt: 10 },
      r2: { text: '別のメモ', updatedAt: 20 },
    });
    const parsed = parseCardNotes(raw, ID);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.dropped).toBe(0);
    expect(parsed.notes.memoId).toBe(ID);
    expect(parsed.notes.updatedAt).toBe(200);
    expect(parsed.notes.notes.get('r1')).toEqual({ text: '一行目\n二行目', updatedAt: 10 });
    expect(toCardNotesFile(parsed.notes)).toEqual(raw);
  });

  it('format・version・memoId・notes の形が違うと断る', () => {
    expect(parseCardNotes('文字列', ID)).toEqual({ ok: false, why: 'format' });
    expect(parseCardNotes(fileOf({}, { format: 'other' }), ID)).toEqual({ ok: false, why: 'format' });
    expect(parseCardNotes(fileOf({}, { version: 2 }), ID)).toEqual({ ok: false, why: 'version' });
    expect(parseCardNotes(fileOf({}, { version: 0 }), ID)).toEqual({ ok: false, why: 'version' });
    expect(parseCardNotes(fileOf({}, { version: 1.5 }), ID)).toEqual({ ok: false, why: 'version' });
    expect(parseCardNotes(fileOf({}, { memoId: 'other' }), ID)).toEqual({ ok: false, why: 'memo' });
    expect(parseCardNotes(fileOf({}, { notes: [] }), ID)).toEqual({ ok: false, why: 'shape' });
    expect(parseCardNotes(fileOf({}, { notes: null }), ID)).toEqual({ ok: false, why: 'shape' });
  });

  it('壊れた項・長すぎるキーは捨てて dropped に数え、長い本文は上限で切る', () => {
    const longKey = 'k'.repeat(129);
    const overText = 'あ'.repeat(CARD_NOTE_LIMITS.text + 50);
    const raw = fileOf({
      ok1: { text: overText, updatedAt: 50 },
      '': { text: '空キー', updatedAt: 1 },
      [longKey]: { text: '長いキー', updatedAt: 1 },
      badVal: 'string',
      badText: { text: 123, updatedAt: 1 },
      badAt: { text: 'x', updatedAt: Number.NaN },
    });
    const parsed = parseCardNotes(raw, ID);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.dropped).toBe(5);
    expect(parsed.notes.notes.size).toBe(1);
    expect(parsed.notes.notes.get('ok1')?.text.length).toBe(CARD_NOTE_LIMITS.text);
  });
});

describe('setCardNote と serializeCardNotes', () => {
  it('追加・上書き・空白で削除・文字数の上限切りが動き、元の値は変えない', () => {
    const base = emptyCardNotes(ID, 1);
    const a = setCardNote(base, 'r1', 'はじめの文', 10);
    expect(base.notes.size).toBe(0);
    expect(a.updatedAt).toBe(10);
    expect(a.notes.get('r1')).toEqual({ text: 'はじめの文', updatedAt: 10 });

    const b = setCardNote(a, 'r1', 'あ'.repeat(CARD_NOTE_LIMITS.text + 10), 20);
    expect(b.notes.get('r1')?.text.length).toBe(CARD_NOTE_LIMITS.text);
    expect(b.notes.get('r1')?.updatedAt).toBe(20);

    const c = setCardNote(b, 'r1', '  \n\t  ', 30);
    expect(c.notes.has('r1')).toBe(false);
    expect(c.updatedAt).toBe(30);
  });

  it('件数やバイト数の上限を超えると serializeCardNotes は null を返す', () => {
    let many = emptyCardNotes(ID, 1);
    for (let i = 0; i <= CARD_NOTE_LIMITS.notes; i++) {
      many = setCardNote(many, `r${i}`, 'a', 1);
    }
    expect(serializeCardNotes(many)).toBeNull();

    let big = emptyCardNotes(ID, 1);
    const chunk = 'あ'.repeat(CARD_NOTE_LIMITS.text); // UTF-8 で 60,000 バイト
    for (let i = 0; i < 20; i++) {
      big = setCardNote(big, `b${i}`, chunk, 1);
    }
    expect(serializeCardNotes(big)).toBeNull();
  });
});

describe('loadCardNotes と saveCardNotes', () => {
  it('無いファイルは missing で空のメモ、壊れた／返事なしは unreadable', async () => {
    const f1 = fakeIo();
    const m = await loadCardNotes(f1.io, ID, 5);
    expect(m).toEqual({ state: 'missing', memoId: ID, notes: emptyCardNotes(ID, 5) });
    expect(f1.reads).toEqual([FILE]);

    const f2 = fakeIo({ [FILE]: 'FAIL' });
    expect(await loadCardNotes(f2.io, ID, 5)).toEqual({ state: 'unreadable', memoId: ID, why: 'failed' });

    const f3 = fakeIo({ [FILE]: fileOf({}, { version: 99 }) });
    expect(await loadCardNotes(f3.io, ID, 5)).toEqual({ state: 'unreadable', memoId: ID, why: 'version' });

    const f4 = fakeIo();
    expect(await loadCardNotes(f4.io, 'bad/id', 5)).toEqual({ state: 'unreadable', memoId: 'bad/id', why: 'name' });
    expect(f4.reads).toEqual([]);
  });

  it('読めたファイルは ok', async () => {
    const f = fakeIo({ [FILE]: fileOf({ r1: { text: '本文', updatedAt: 42 } }) });
    const res = await loadCardNotes(f.io, ID, 1);
    expect(res.state).toBe('ok');
    if (res.state !== 'ok') return;
    expect(res.notes.notes.get('r1')).toEqual({ text: '本文', updatedAt: 42 });
  });

  it('firstWrite が true のとき、ファイルが既に出来ていれば changed で書かない', async () => {
    const f = fakeIo();
    await loadCardNotes(f.io, ID, 1);
    f.store.set(FILE, fileOf({ other: { text: '別の書き込み', updatedAt: 2 } }));
    const next = setCardNote(emptyCardNotes(ID, 1), 'r1', '新しい文', 10);
    expect(await saveCardNotes(f.io, ID, next, true)).toBe('changed');
    expect(f.writes).toEqual([]);
  });

  it('firstWrite でファイルが無ければ期待通りの JSON を書き、2 回目はそのまま上書きする', async () => {
    const f = fakeIo();
    const first = setCardNote(emptyCardNotes(ID, 1), 'r1', '一回目', 10);
    expect(await saveCardNotes(f.io, ID, first, true)).toBe('ok');
    expect(f.writes).toEqual([
      {
        name: FILE,
        value: {
          format: CARD_NOTES_FORMAT,
          version: CARD_NOTES_VERSION,
          memoId: ID,
          updatedAt: 10,
          notes: { r1: { text: '一回目', updatedAt: 10 } },
        },
      },
    ]);

    const second = setCardNote(first, 'r1', '二回目', 20);
    expect(await saveCardNotes(f.io, ID, second, false)).toBe('ok');
    expect(f.writes.length).toBe(2);
    expect(f.writes[1].value).toEqual(toCardNotesFile(second));
  });

  it('書き込み失敗・サイズ超過・不正なメモ id をそれぞれの結果で返す', async () => {
    const fFail = fakeIo({}, { failWrite: FILE });
    const n = setCardNote(emptyCardNotes(ID, 1), 'r1', '本文', 10);
    expect(await saveCardNotes(fFail.io, ID, n, false)).toBe('failed');
    expect(await saveCardNotes(fFail.io, 'a/b', emptyCardNotes('a/b', 1), false)).toBe('name');

    let big = emptyCardNotes(ID, 1);
    const chunk = 'あ'.repeat(CARD_NOTE_LIMITS.text);
    for (let i = 0; i < 20; i++) big = setCardNote(big, `b${i}`, chunk, 1);
    expect(await saveCardNotes(fFail.io, ID, big, false)).toBe('size');
  });
});
