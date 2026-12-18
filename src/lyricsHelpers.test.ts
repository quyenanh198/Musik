import { describe, expect, it } from 'vitest';
import { activeLine, approachOf, formatStamp, lrcToPlain, parseLrc } from '../shared/lrc';
import { mainArtist, searchTitle, stripNoise, suggestFromTitle } from '../shared/titleParse';

describe('parseLrc', () => {
  it('reads stamps, repeated stamps, offsets, and skips headers', () => {
    const lines = parseLrc('[ar:Đen]\n[offset:500]\n[00:10.50][01:00.00]Điệp khúc\n[00:05.2]Mở đầu\n\n[00:20]Cuối');
    expect(lines).toEqual([
      { time: 4.7, text: 'Mở đầu' },
      { time: 10, text: 'Điệp khúc' },
      { time: 19.5, text: 'Cuối' },
      { time: 59.5, text: 'Điệp khúc' },
    ]);
  });
  it('treats text without stamps as plain', () => {
    expect(parseLrc('just\nwords')).toBeNull();
    expect(lrcToPlain('just\nwords')).toBe('just\nwords');
  });
  it('round-trips a stamp', () => {
    expect(formatStamp(83.456)).toBe('[01:23.46]');
    expect(parseLrc(`${formatStamp(1)}a\n${formatStamp(83.45)}b`)?.[1].time).toBeCloseTo(83.45);
  });
});

describe('activeLine', () => {
  const lines = [{ time: 1, text: 'a' }, { time: 3, text: 'b' }, { time: 5, text: 'c' }];
  it('is the last line that has started', () => {
    expect(activeLine(lines, 0.5)).toBe(-1);
    expect(activeLine(lines, 1)).toBe(0);
    expect(activeLine(lines, 4.9)).toBe(1);
    expect(activeLine(lines, 99)).toBe(2);
  });
});

describe('titles from YouTube', () => {
  it('drops packaging but keeps meaningful brackets', () => {
    expect(stripNoise('Da LAB - Thanh Xuân (Official Music Video)')).toBe('Da LAB - Thanh Xuân');
    expect(stripNoise('Ta và Nàng - Đen ft. JGKiD (Lyric Video) ｜ tas release')).toBe('Ta và Nàng - Đen ft. JGKiD');
    expect(stripNoise('Lộn Xộn I (Remix)')).toBe('Lộn Xộn I (Remix)');
    expect(stripNoise('SƠN TÙNG M-TP ｜ HÃY TRAO CHO ANH ft. Snoop Dogg ｜ OFFICIAL MUSIC VIDEO')).toBe('SƠN TÙNG M-TP - HÃY TRAO CHO ANH ft. Snoop Dogg');
    expect(stripNoise('Quang Hùng MasterD - ‘Thuỷ Triều’ - Official Visualizer')).toBe('Quang Hùng MasterD - Thuỷ Triều');
    expect(stripNoise('Một Thuở Yêu Người ｜｜ Nguyên Khang ｜｜ MMG')).toBe('Một Thuở Yêu Người - Nguyên Khang');
  });
  it('splits "Artist - Title ft. Guest"', () => {
    expect(suggestFromTitle('Đen - Mười Năm ft. Ngọc Linh (M/V) (Lộn Xộn 3)')).toEqual({ title: 'Mười Năm (Lộn Xộn 3)', artist: 'Đen ft. Ngọc Linh' });
    expect(suggestFromTitle('CHO HỌ GHÉT ĐI EM (OFFICIAL MV) - HUỲNH JAMES', 'Huỳnh James')).toEqual({ title: 'CHO HỌ GHÉT ĐI EM', artist: 'Huỳnh James' });
  });
  it('has nothing to suggest for a clean title', () => {
    expect(suggestFromTitle('Vì Mẹ Anh Bắt Chia Tay', 'Miu Lê')).toBeNull();
  });
  it('reduces to search words', () => {
    expect(searchTitle('Mười Năm ft. Ngọc Linh (Lộn Xộn 3)')).toBe('Mười Năm');
    expect(mainArtist('Đen x Chi Pu x Lynk Lee')).toBe('Đen');
    expect(mainArtist('Đen ft. Ngọc Linh')).toBe('Đen');
  });
});

describe('approachOf', () => {
  const lines = [
    { time: 10, text: 'a' },
    { time: 20, text: 'b' },
  ];
  it('stays dark early in a line, then ramps to the next line', () => {
    expect(approachOf(lines, 0, 12)).toBe(0);
    expect(approachOf(lines, 0, 17)).toBeCloseTo(0.5);
    expect(approachOf(lines, 0, 20)).toBe(1);
  });
  it('fades the first line in over the last seconds of the intro', () => {
    expect(approachOf(lines, -1, 0)).toBe(0);
    expect(approachOf(lines, -1, 10)).toBe(1);
  });
  it('has nothing to approach after the last line', () => {
    expect(approachOf(lines, 1, 30)).toBe(0);
  });
});
