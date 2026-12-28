// 関連線の線ごとの名前（label）と、六角カードの重なりドロップによる関連線作成の試験
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const io = vi.hoisted(() => ({ ledger: 'ok' as 'ok' | 'failed', writes: [] as string[] }));

vi.mock('../src/bridge', () => ({ surface: 'left', send: () => {}, onMessage: () => {}, request: async () => null }));
vi.mock('../src/data', () => ({
  readData: async () => null,
  readDataChecked: async (name: string) => {
    if (name !== 'memocells.json') return { status: 'missing' };
    return io.ledger === 'ok' ? { status: 'ok', value: { version: 1, memos: [] } } : { status: 'failed' };
  },
  writeData: async (name: string) => {
    io.writes.push(name);
    return true;
  },
  deleteData: () => {},
  listData: async () => [],
}));

import { boardLinks } from '../src/memo-card-board-view';
import { changeLinkList, cleanLinkLabel, LINK_LABEL_MAX, parseLink, parseLinks, setLinkLabel, visibleLinks } from '../src/memo-card-links';
import { MemoStore } from '../src/memocells';
import { regraft, type Reply } from '../src/threads';

afterEach(() => {
  io.ledger = 'ok';
  io.writes = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const card = (id: string, text: string, createdAt: number, extra: Partial<Reply> = {}): Reply => ({
  id,
  parent: null,
  text,
  createdAt,
  ...extra,
});

async function store() {
  vi.stubGlobal('window', { setTimeout: (fn: () => void) => fn(), clearTimeout });
  const memos = new MemoStore();
  await memos.load();
  return memos;
}

describe('cleanLinkLabel・parseLink・parseLinks', () => {
  it('空白の圧縮・トリム・上限切り・空や非文字列の除外', () => {
    expect(cleanLinkLabel('  原因\n\t  と  結果  ')).toBe('原因 と 結果');
    expect(cleanLinkLabel('あ'.repeat(LINK_LABEL_MAX + 5))).toBe('あ'.repeat(LINK_LABEL_MAX));
    expect(cleanLinkLabel('   \n\t  ')).toBeUndefined();
    expect(cleanLinkLabel('')).toBeUndefined();
    expect(cleanLinkLabel(123)).toBeUndefined();
    expect(cleanLinkLabel(null)).toBeUndefined();
  });

  it('parseLink と parseLinks は有効な label を残し、空や不正は省く', () => {
    expect(parseLink({ to: 'b', kind: 'ground', label: '  原因  ' })).toEqual({ to: 'b', kind: 'ground', label: '原因' });
    expect(parseLink({ to: 'b', kind: 'ground', label: '   ' })).toEqual({ to: 'b', kind: 'ground' });
    expect(parseLink({ to: 'b', kind: 'ground', name: '無視' })).toEqual({ to: 'b', kind: 'ground' });
    expect(
      parseLinks(
        [
          { to: 'b', kind: 'ground', label: '原因' },
          { to: 'c', kind: 'next' },
        ],
        'a',
      ),
    ).toEqual([
      { to: 'b', kind: 'ground', label: '原因' },
      { to: 'c', kind: 'next' },
    ]);
  });
});

describe('changeLinkList・setLinkLabel', () => {
  it('種類の変更や同じ相手の remove+add で名前を保ち、同じ label の変化も検知する', () => {
    const start = [{ to: 'b', kind: 'ground' as const, label: '原因' }];
    const replaced = changeLinkList(start, [{ to: 'b', kind: 'counter' }], [], () => true);
    expect(replaced.links).toEqual([{ to: 'b', kind: 'counter', label: '原因' }]);

    const undoRedo = changeLinkList(start, [{ to: 'b', kind: 'next' }], [{ to: 'b', kind: 'ground' }], () => true);
    expect(undoRedo.links).toEqual([{ to: 'b', kind: 'next', label: '原因' }]);

    const sameKind = changeLinkList(start, [{ to: 'b', kind: 'ground' }], [], () => true);
    expect(sameKind.links).toBeNull();
  });

  it('setLinkLabel：付ける・変える・同じ値・外す・見つからない', () => {
    const base = [{ to: 'b', kind: 'ground' as const }];
    const added = setLinkLabel(base, 'b', '  原因\n詳細  ');
    expect(added).toEqual({ found: true, links: [{ to: 'b', kind: 'ground', label: '原因 詳細' }] });

    const unchanged = setLinkLabel(added.links!, 'b', '原因 詳細');
    expect(unchanged).toEqual({ found: true, links: null });

    const cleared = setLinkLabel(added.links!, 'b', '   ');
    expect(cleared).toEqual({ found: true, links: [{ to: 'b', kind: 'ground' }] });

    const missing = setLinkLabel(base, 'z', '原因');
    expect(missing).toEqual({ found: false, links: null });
  });
});

describe('boardLinks・visibleLinks・regraft', () => {
  it('label を描画用の線とスレッド複製へ引き継ぐ', () => {
    const replies = [
      card('a', 'A', 1, { links: [{ to: 'b', kind: 'ground', label: '原因' }] }),
      card('b', 'B', 2),
    ];
    const shown = new Set(['a', 'b']);
    expect(boardLinks(replies, shown)).toEqual([{ from: 'a', to: 'b', kind: 'ground', label: '原因' }]);
    expect(visibleLinks(replies, shown)).toEqual([{ from: 'a', to: 'b', kind: 'ground', label: '原因' }]);

    const copied = regraft(replies, null);
    const link = copied[0].links?.[0];
    expect(link).toBeDefined();
    expect(link?.to).toBe(copied[1].id);
    expect(link?.kind).toBe('ground');
    expect(link?.label).toBe('原因');
  });
});

describe('MemoStore.setReplyLinkLabel', () => {
  it('changed・same・refused を返し、初回変更で既存の関連バックアップを取る', async () => {
    const memos = await store();
    const added = memos.add({
      pos: { q: 10, r: 0 },
      text: 'メモ',
      replies: [
        card('a', 'A', 1, { links: [{ to: 'b', kind: 'ground' }] }),
        card('b', 'B', 2),
      ],
    });
    if (!added) throw new Error('add');
    io.writes = [];

    expect(memos.setReplyLinkLabel(added.id, 'a', 'b', '原因')).toEqual({ result: 'changed' });
    expect(memos.get(added.id)?.replies?.[0].links).toEqual([{ to: 'b', kind: 'ground', label: '原因' }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(io.writes).toContain('memocells-before-card-links.json');

    expect(memos.setReplyLinkLabel(added.id, 'a', 'b', '原因')).toEqual({ result: 'same' });
    expect(memos.setReplyLinkLabel(added.id, 'a', 'b', '')).toEqual({ result: 'changed' });
    expect(memos.get(added.id)?.replies?.[0].links).toEqual([{ to: 'b', kind: 'ground' }]);

    expect(memos.setReplyLinkLabel(added.id, 'a', 'missing', '原因')).toEqual({ result: 'refused' });
    expect(memos.setReplyLinkLabel('no-memo', 'a', 'b', '原因')).toEqual({ result: 'refused' });

    io.ledger = 'failed';
    const unreadable = await store();
    expect(unreadable.setReplyLinkLabel(added.id, 'a', 'b', '原因')).toEqual({ result: 'refused' });
  });
});

describe('配線（ソース読み込み）', () => {
  const primary = readFileSync(new URL('../src/app/primary.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const tab = readFileSync(new URL('../src/app/memo-board-tab.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

  it('primary.ts が setReplyLinkLabel 命令を MemoStore へ渡す', () => {
    expect(primary).toContain('memos.setReplyLinkLabel(action.id, action.replyId, action.to, action.label)');
  });

  it('memo-board-tab.ts の dropDrag が endDrag より前に dropLinkTarget を判定し、重なり時はそのまま保存してから openKindMenu を呼ぶ（線を付けたら returnAfterLink）', () => {
    const start = tab.indexOf('private dropDrag(e: PointerEvent) {');
    const end = tab.indexOf('// やめる（Esc・pointercancel', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const drop = tab.slice(start, end);
    expect(drop.indexOf('this.dropLinkTarget(d)')).toBeGreaterThan(-1);
    expect(drop.indexOf('this.dropLinkTarget(d)')).toBeLessThan(drop.indexOf('this.endDrag();'));
    expect(drop).not.toContain('this.cancelDrag()');
    expect(drop).toContain('this.openKindMenu(from, target, x, y, () => this.returnAfterLink(back, dropped))');
  });
});
