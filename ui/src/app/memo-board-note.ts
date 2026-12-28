// ボードの六角カードの長文メモ小窓（下の三角の 📝 を押すと開く。ふだんは閉じている。同時に開くのは 1 枚）
//   保存先は ui-data/card-notes/<メモ id>.json（card-notes.ts）。文字は textContent・textarea.value だけ。頭をつまんで動かせる
import {
  type CardNotes,
  type CardNotesIo,
  emptyCardNotes,
  type LoadCardNotesResult,
  loadCardNotes,
  saveCardNotes,
  setCardNote,
} from '../card-notes';
import { t as tr } from '../i18n';
import { grabPointer } from '../pointer-grab';
import { el } from '../util';
import { pinPosition, type PinRect } from './memo-board-pins';

export interface BoardNoteDeps {
  layer: HTMLElement; // 層（この中に入れる。📌 と同じ層）
  io: CardNotesIo;
  title(memoId: string, id: string): string | null; // カードの名前。カードが無ければ null（閉じる）
  anchor(id: string): { x: number; y: number } | null; // カードの出し口（層の左上からの画素）。無ければ今の場所のまま
  area(): PinRect; // 収める四角（層の左上からの画素）
  onNotesChange(memoId: string): void; // 書いてあるカードの組が替わった・読み終えた（📝 を塗り直す）
}

interface FileEntry {
  result: LoadCardNotesResult;
  notes: CardNotes;
  firstWrite: boolean;
}

interface NoteRec {
  memoId: string;
  id: string;
  node: HTMLElement;
  text: HTMLTextAreaElement;
  name: HTMLElement;
  status: HTMLElement;
  off: { x: number; y: number };
  timer: number;
  dirty: boolean;
}

const SAVE_DELAY_MS = 800;

export class BoardNote {
  private readonly files = new Map<string, FileEntry>();
  private readonly loading = new Map<string, Promise<void>>();
  private chain: Promise<unknown> = Promise.resolve();
  private rec: NoteRec | null = null;

  constructor(private readonly deps: BoardNoteDeps) {}

  // そのメモの長文メモファイルを 1 回だけ読み込む（読み込み中ならその約束を返す）
  ensure(memoId: string): Promise<void> {
    if (this.files.has(memoId)) return Promise.resolve();
    const pending = this.loading.get(memoId);
    if (pending) return pending;
    const job = loadCardNotes(this.deps.io, memoId, Date.now())
      .then((result) => {
        const notes = result.state === 'unreadable' ? emptyCardNotes(memoId, Date.now()) : result.notes;
        this.files.set(memoId, { result, notes, firstWrite: result.state === 'missing' });
        this.deps.onNotesChange(memoId);
      })
      .catch(() => {
        this.files.set(memoId, {
          result: { state: 'unreadable', memoId, why: 'failed' },
          notes: emptyCardNotes(memoId, Date.now()),
          firstWrite: false,
        });
        this.deps.onNotesChange(memoId);
      })
      .finally(() => {
        this.loading.delete(memoId);
      });
    this.loading.set(memoId, job);
    return job;
  }

  has(memoId: string, id: string): boolean {
    return this.files.get(memoId)?.notes.notes.has(id) === true;
  }

  isOpen(): boolean {
    return this.rec !== null;
  }

  // 長文のメモの小窓を開く。同じカードが開いていれば入力欄に焦点を当てるだけ
  async open(memoId: string, id: string): Promise<void> {
    if (this.rec && this.rec.memoId === memoId && this.rec.id === id) {
      if (!this.rec.text.disabled) this.rec.text.focus();
      return;
    }
    const title = this.deps.title(memoId, id);
    if (title === null) return;
    this.close();

    const node = el('section', 'memo-board-pin memo-board-long-note');
    node.setAttribute('role', 'dialog');
    node.setAttribute('aria-label', tr('長文のメモ：{0}', { 0: title }));

    const head = el('div', 'memo-board-pin-head');
    const nameEl = el('span', 'memo-board-pin-name', title);
    const closeBtn = el('button', 'memo-board-pin-close', '✕');
    closeBtn.type = 'button';
    closeBtn.title = tr('閉じる（メモは保存されます）');
    closeBtn.setAttribute('aria-label', tr('閉じる'));
    head.append(el('span', '', '📝'), nameEl, closeBtn);

    const text = el('textarea', 'memo-board-long-note-text');
    text.placeholder = tr('長文のメモ（自動で保存します）');
    text.spellcheck = false;
    text.disabled = true;

    const status = el('div', 'memo-board-long-note-status', tr('読み込み中…'));
    node.append(head, text, status);

    const rec: NoteRec = {
      memoId,
      id,
      node,
      text,
      name: nameEl,
      status,
      off: { x: 8, y: 0 },
      timer: 0,
      dirty: false,
    };
    this.rec = rec;

    closeBtn.addEventListener('click', () => this.close());
    // 右クリックは面の受け口へ渡さない（標準のコピー・貼り付けメニューを残す）
    node.addEventListener('contextmenu', (e) => e.stopPropagation());
    // Esc は小窓だけを閉じる（下のメモ区画・ボードの Esc へ渡さない）
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });
    text.addEventListener('input', () => {
      if (this.rec !== rec || text.readOnly) return;
      rec.dirty = true;
      this.setStatus(rec, '…', false);
      window.clearTimeout(rec.timer);
      rec.timer = window.setTimeout(() => {
        rec.timer = 0;
        this.save(rec);
      }, SAVE_DELAY_MS);
    });
    text.addEventListener('blur', () => {
      if (this.rec === rec && rec.dirty) this.save(rec);
    });

    // つまんで動かす（頭から。ボタンの上からは始めない）
    let start: { x: number; y: number; off: { x: number; y: number } } | null = null;
    grabPointer(head, {
      onPress: (e) => {
        if ((e.target as Element).closest('button')) return false;
        start = { x: e.clientX, y: e.clientY, off: { ...rec.off } };
      },
      onMove: (e) => {
        if (!start) return;
        rec.off = { x: start.off.x + e.clientX - start.x, y: start.off.y + e.clientY - start.y };
        this.place();
      },
      onEnd: () => (start = null),
      onCancel: () => (start = null),
    });

    this.deps.layer.append(node);
    this.place();

    await this.ensure(memoId);
    if (this.rec !== rec) return;

    const entry = this.files.get(memoId);
    if (!entry || entry.result.state === 'unreadable') {
      text.readOnly = true;
      text.disabled = false;
      this.setStatus(rec, tr('メモのファイルを読めませんでした（上書きしないため書けません）'), true);
      return;
    }

    const existing = entry.notes.notes.get(id)?.text ?? '';
    text.value = existing;
    text.disabled = false;
    text.focus();
    text.setSelectionRange(existing.length, existing.length);
    this.setStatus(rec, existing ? tr('保存済み') : '', false);
  }

  // 小窓を閉じる（書きかけがあれば先に保存する）
  close(): void {
    const rec = this.rec;
    if (!rec) return;
    window.clearTimeout(rec.timer);
    rec.timer = 0;
    if (rec.dirty) this.save(rec);
    this.rec = null;
    rec.node.remove();
  }

  // メモや写しが替わった：別のメモ・消えたカードなら閉じる。そうでなければ名前を直して置き直す
  refresh(memoId: string | null): void {
    const rec = this.rec;
    if (!rec) return;
    if (rec.memoId !== memoId) {
      this.close();
      return;
    }
    const title = this.deps.title(rec.memoId, rec.id);
    if (title === null) {
      this.close();
      return;
    }
    rec.name.textContent = title;
    rec.node.setAttribute('aria-label', tr('長文のメモ：{0}', { 0: title }));
    this.place();
  }

  // 置き場所を決める（anchor が無いときは今の場所のまま）
  place(): void {
    const rec = this.rec;
    if (!rec) return;
    const anchor = this.deps.anchor(rec.id);
    if (!anchor) return;
    const p = pinPosition(anchor, rec.off, { w: rec.node.offsetWidth, h: rec.node.offsetHeight }, this.deps.area());
    rec.node.style.left = `${p.left}px`;
    rec.node.style.top = `${p.top}px`;
  }

  private save(rec: NoteRec): void {
    if (!rec.dirty) return;
    const entry = this.files.get(rec.memoId);
    if (!entry || entry.result.state === 'unreadable') return;
    rec.dirty = false;
    window.clearTimeout(rec.timer);
    rec.timer = 0;

    const memoId = rec.memoId;
    const id = rec.id;
    entry.notes = setCardNote(entry.notes, id, rec.text.value, Date.now());
    this.deps.onNotesChange(memoId);

    this.chain = this.chain.then(async () => {
      const f = this.files.get(memoId);
      if (!f || f.result.state === 'unreadable') return;
      let res: Awaited<ReturnType<typeof saveCardNotes>> = 'failed';
      try {
        res = await saveCardNotes(this.deps.io, memoId, f.notes, f.firstWrite);
      } catch {
        res = 'failed';
      }
      if (res === 'ok') f.firstWrite = false;
      if (this.rec !== rec || rec.dirty) return;
      if (res === 'ok') this.setStatus(rec, tr('保存しました'), false);
      else if (res === 'size') this.setStatus(rec, tr('大きすぎて保存できません（文は窓に残っています）'), true);
      else if (res === 'changed') this.setStatus(rec, tr('ほかでファイルができたため保存しませんでした'), true);
      else this.setStatus(rec, tr('保存できませんでした（文は窓に残っています）'), true);
    });
  }

  private setStatus(rec: NoteRec, text: string, warn: boolean): void {
    rec.status.textContent = text;
    rec.status.classList.toggle('is-warn', warn);
  }
}
