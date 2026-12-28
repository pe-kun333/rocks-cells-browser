// 六角カードを重ねて線を付けなかったときの重なり表示（文の帯を三角より上に）と、線を付けたときの復帰の配線試験
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCss } from './theme-css';

const tab = readFileSync(new URL('../src/app/memo-board-tab.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = readFileSync(new URL('../src/grok-cards.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const rules = parseCss(css);
const sel = (r: { selector: string }) => r.selector.split(',').map((s) => s.trim());
const decls = (selector: string, media = '') => {
  const matched = rules.filter((r) => (media ? r.at.includes(media) : r.at.length === 0) && sel(r).includes(selector));
  if (matched.length === 0) throw new Error(`見つかりません：${selector}`);
  return Object.assign({}, ...matched.map((r) => Object.fromEntries(r.decls.map((d) => [d.prop, d.value])))) as Record<string, string>;
};

const body = (from: string, to: string) => {
  const a = tab.indexOf(from);
  if (a < 0) throw new Error(`見つかりません：${from}`);
  const b = tab.indexOf(to, a + from.length);
  if (b < 0) throw new Error(`見つかりません：${to}`);
  return tab.slice(a, b);
};

describe('六角カードの重なり順（grok-cards.css）', () => {
  it('カード本体は重ね合わせの文脈を作らず、顔の層・三角の層・文の帯の層・ドラッグの層で z-index を分ける', () => {
    expect(decls('.memo-board-stage .memo-board-card.is-hex').isolation).toBeUndefined();
    expect(decls('.memo-board-stage .memo-board-card.is-hex.is-selected')['z-index']).toBe('auto');
    expect(decls('.memo-board-stage .memo-board-card.is-hex.is-dragging')['z-index']).toBe('auto');

    expect(decls('.memo-board-hex-svg')['z-index']).toBe('0');
    expect(decls('.memo-board-stage .memo-board-card.is-hex.is-selected .memo-board-hex-svg')['z-index']).toBe('1');

    for (const s of ['.memo-board-hex-top', '.memo-board-hex-bottom', '.memo-board-hex-note']) {
      expect(decls(`.memo-board-stage .memo-board-card.is-hex ${s}`)['z-index'], s).toBe('2');
    }
    for (const s of ['.memo-board-hex-mid', '.memo-board-card-thumb']) {
      expect(decls(`.memo-board-stage .memo-board-card.is-hex ${s}`)['z-index'], s).toBe('3');
    }

    expect(decls('.memo-board-stage .memo-board-card.is-hex.is-dragging .memo-board-hex-svg')['z-index']).toBe('4');
    for (const s of ['.memo-board-hex-top', '.memo-board-hex-bottom', '.memo-board-hex-note', '.memo-board-hex-mid', '.memo-board-card-thumb']) {
      expect(decls(`.memo-board-stage .memo-board-card.is-hex.is-dragging ${s}`)['z-index'], s).toBe('5');
    }
  });

  it('重なっているカードの文の帯は不透明な地を持ち、強制色では Canvas になる', () => {
    expect(decls('.memo-board-stage .memo-board-card.is-hex.is-overlapped .memo-board-hex-mid')).toEqual({
      background: 'var(--card-mark-fill, var(--surface))',
    });
    expect(decls('.memo-board-stage .memo-board-card.is-hex.is-overlapped .memo-board-hex-mid', '@media (forced-colors: active)')).toEqual({
      background: 'Canvas',
    });
  });
});

describe('重なり印と線を付けたあとの復帰（memo-board-tab.ts）', () => {
  it('paintOverlaps を build と placeCards の両方から呼ぶ', () => {
    expect(body('private build(', 'private lineGeometry(')).toContain('this.paintOverlaps();');
    expect(body('private placeCards(', 'private endDrag(')).toContain('this.paintOverlaps();');
  });

  it('returnAfterLink が commitMove と recordMove(moves, dropped) を使って元の位置へ戻して保存する', () => {
    const ret = body('private returnAfterLink(', 'private openKindMenu(');
    expect(ret).toContain('this.commitMove(');
    expect(ret).toContain('this.recordMove(moves, dropped)');
  });
});
