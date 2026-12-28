// カードの長文メモ（六角のカードの下の三角の 📝 から開く）。DOM を使わない
//   ui-data/card-notes/<メモ id>.json = { format:'honeycomb-card-notes', version:1, memoId, updatedAt, notes: { <reply id>: { text, updatedAt } } }
import type { CheckedRead } from './data';

export const CARD_NOTES_FORMAT = 'honeycomb-card-notes' as const;
export const CARD_NOTES_VERSION = 1 as const;

export const CARD_NOTE_LIMITS = {
  text: 20000,
  notes: 1000,
  bytes: 1_000_000,
} as const;

const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/; // data.ts・C++（storage.cpp の UiDataFile）の名前の 1 段に使える文字

export interface CardNote {
  text: string;
  updatedAt: number;
}

export interface CardNotes {
  memoId: string;
  updatedAt: number;
  notes: ReadonlyMap<string, CardNote>;
}

export interface CardNotesFile {
  format: typeof CARD_NOTES_FORMAT;
  version: typeof CARD_NOTES_VERSION;
  memoId: string;
  updatedAt: number;
  notes: Record<string, CardNote>;
}

export interface CardNotesIo {
  read(name: string): Promise<CheckedRead<unknown>>;
  write(name: string, value: unknown): Promise<boolean>;
}

export type CardNotesRefusal = 'format' | 'version' | 'memo' | 'shape';

export type ParseCardNotesResult =
  | { ok: true; notes: CardNotes; dropped: number }
  | { ok: false; why: CardNotesRefusal };

export type LoadCardNotesResult =
  | { state: 'ok' | 'missing'; memoId: string; notes: CardNotes }
  | { state: 'unreadable'; memoId: string; why: 'name' | 'failed' | CardNotesRefusal };

export type SaveCardNotesResult = 'ok' | 'name' | 'size' | 'changed' | 'failed';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function cardNotesFileName(memoId: string): string | null {
  return NAME_RE.test(memoId) ? `card-notes/${memoId}.json` : null;
}

export function emptyCardNotes(memoId: string, now = 0): CardNotes {
  return {
    memoId,
    updatedAt: Math.max(0, Math.floor(now) || 0),
    notes: new Map(),
  };
}

// 読んだ JSON を検査する。読めない（形が違う・版が違う・メモが違う・notes が箱でない）ときは理由を返す。
//   個別の項だけ壊れていれば、その項だけ捨てて dropped に数える
export function parseCardNotes(raw: unknown, memoId: string): ParseCardNotesResult {
  if (!isRecord(raw) || raw.format !== CARD_NOTES_FORMAT) return { ok: false, why: 'format' };
  const version = raw.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > CARD_NOTES_VERSION) {
    return { ok: false, why: 'version' };
  }
  if (typeof raw.memoId !== 'string' || raw.memoId !== memoId || !NAME_RE.test(raw.memoId)) {
    return { ok: false, why: 'memo' };
  }
  if (!isRecord(raw.notes)) return { ok: false, why: 'shape' };
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0 ? Math.floor(raw.updatedAt) : 0;
  const map = new Map<string, CardNote>();
  let dropped = 0;
  for (const [key, value] of Object.entries(raw.notes)) {
    if (key.length === 0 || key.length > 128 || !isRecord(value)) {
      dropped += 1;
      continue;
    }
    const { text, updatedAt: noteAt } = value;
    if (typeof text !== 'string' || typeof noteAt !== 'number' || !Number.isFinite(noteAt)) {
      dropped += 1;
      continue;
    }
    map.set(key, {
      text: text.slice(0, CARD_NOTE_LIMITS.text),
      updatedAt: Math.max(0, Math.floor(noteAt)),
    });
  }
  return { ok: true, notes: { memoId: raw.memoId, updatedAt, notes: map }, dropped };
}

// 1 枚のカードのメモを更新する（空白だけ・空なら消す）。元の CardNotes は変えない
export function setCardNote(notes: CardNotes, id: string, text: string, now: number): CardNotes {
  const next = new Map(notes.notes);
  const at = Math.max(0, Math.floor(now) || 0);
  if (text.trim() === '') next.delete(id);
  else next.set(id, { text: text.slice(0, CARD_NOTE_LIMITS.text), updatedAt: at });
  return { memoId: notes.memoId, updatedAt: at, notes: next };
}

export function toCardNotesFile(notes: CardNotes): CardNotesFile {
  return {
    format: CARD_NOTES_FORMAT,
    version: CARD_NOTES_VERSION,
    memoId: notes.memoId,
    updatedAt: Math.max(0, Math.floor(notes.updatedAt) || 0),
    notes: Object.fromEntries(notes.notes),
  };
}

export function serializeCardNotes(notes: CardNotes): string | null {
  if (notes.notes.size > CARD_NOTE_LIMITS.notes) return null;
  const json = JSON.stringify(toCardNotesFile(notes));
  return byteLength(json) > CARD_NOTE_LIMITS.bytes ? null : json;
}

export async function loadCardNotes(io: CardNotesIo, memoId: string, now = Date.now()): Promise<LoadCardNotesResult> {
  const name = cardNotesFileName(memoId);
  if (!name) return { state: 'unreadable', memoId, why: 'name' };
  const read = await io.read(name);
  if (read.status === 'missing') return { state: 'missing', memoId, notes: emptyCardNotes(memoId, now) };
  if (read.status === 'failed') return { state: 'unreadable', memoId, why: 'failed' };
  const parsed = parseCardNotes(read.value, memoId);
  if (!parsed.ok) return { state: 'unreadable', memoId, why: parsed.why };
  return { state: 'ok', memoId, notes: parsed.notes };
}

export async function saveCardNotes(io: CardNotesIo, memoId: string, notes: CardNotes, firstWrite: boolean): Promise<SaveCardNotesResult> {
  const name = cardNotesFileName(memoId);
  if (!name) return 'name';
  if (notes.memoId !== memoId) return 'failed';
  if (serializeCardNotes(notes) === null) return 'size';
  if (firstWrite) {
    const check = await io.read(name);
    if (check.status !== 'missing') return 'changed';
  }
  return (await io.write(name, toCardNotesFile(notes))) ? 'ok' : 'failed';
}
