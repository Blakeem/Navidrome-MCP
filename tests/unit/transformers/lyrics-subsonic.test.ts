/**
 * Navidrome MCP Server - Enhanced Subsonic lyrics parser tests
 * Copyright (C) 2025
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import { parseSubsonicEnhancedLyrics } from '../../../src/transformers/lyrics-subsonic.js';
import { LAST_LINE_FALLBACK_MS } from '../../../src/transformers/lyrics-tag.js';

function cue(line: string, value: string, start: number, end: number) {
  const byteStart = Buffer.byteLength(line.slice(0, line.indexOf(value)), 'utf8');
  const byteEnd = byteStart + Buffer.byteLength(value, 'utf8') - 1;
  return { value, start, end, byteStart, byteEnd };
}

function response(entry: Record<string, unknown>) {
  return { lyricsList: { structuredLyrics: [entry] } };
}

describe('parseSubsonicEnhancedLyrics', () => {
  it('slices words from inclusive OpenSubsonic byte offsets and keeps gap text', () => {
    const text = "Tout d'abord les valentins célébrèrent";
    const body = response({
      kind: 'main',
      synced: true,
      line: [{ start: 16_120, value: text }],
      cueLine: [
        {
          index: 0,
          start: 16_120,
          end: 19_921,
          value: text,
          cue: [
            cue(text, 'Tout', 16_120, 16_600),
            cue(text, "d'abord", 16_640, 17_560),
            cue(text, 'les', 17_580, 17_840),
            cue(text, 'valentins', 17_860, 18_800),
            cue(text, 'célébrèrent', 18_820, 19_921),
          ],
        },
      ],
    });

    const lines = parseSubsonicEnhancedLyrics(body);

    expect(lines).toHaveLength(1);
    expect(lines?.[0]?.text).toBe(text);
    expect(lines?.[0]?.timeMs).toBe(16_120);
    expect(lines?.[0]?.endMs).toBe(19_921);
    expect(lines?.[0]?.words?.map((word) => word.text).join('')).toBe(text);
    expect(lines?.[0]?.words?.filter((word) => word.startMs !== null)).toEqual([
      { text: 'Tout', startMs: 16_120, endMs: 16_600 },
      { text: "d'abord", startMs: 16_640, endMs: 17_560 },
      { text: 'les', startMs: 17_580, endMs: 17_840 },
      { text: 'valentins', startMs: 17_860, endMs: 18_800 },
      { text: 'célébrèrent', startMs: 18_820, endMs: 19_921 },
    ]);
  });

  it('falls back to cue values when byte offsets are absent', () => {
    const text = 'One two three';
    const body = response({
      synced: true,
      line: [{ start: 1000, value: text }],
      cueLine: [
        {
          index: 0,
          cue: [
            { value: 'One', start: 1000, end: 1300 },
            { value: 'two', start: 1400, end: 1700 },
          ],
        },
      ],
    });

    const lines = parseSubsonicEnhancedLyrics(body, 10_000);

    expect(lines?.[0]?.words?.map((word) => word.text).join('')).toBe(text);
    expect(lines?.[0]?.words?.filter((word) => word.startMs !== null)).toEqual([
      { text: 'One', startMs: 1000, endMs: 1300 },
      { text: 'two', startMs: 1400, endMs: 1700 },
    ]);
  });

  it('rejects a byte range that splits a UTF-8 character instead of corrupting it', () => {
    const text = 'déjà vu';
    const body = response({
      synced: true,
      line: [{ start: 0, value: text }],
      cueLine: [
        {
          index: 0,
          cue: [
            // Byte end lands inside the two-byte `é`.
            { value: 'de', start: 0, end: 100, byteStart: 0, byteEnd: 1 },
            { value: 'vu', start: 200, end: 300, byteStart: 7, byteEnd: 8 },
          ],
        },
      ],
    });

    const lines = parseSubsonicEnhancedLyrics(body);

    expect(lines?.[0]?.words?.map((word) => word.text).join('')).toBe(text);
    expect(lines?.[0]?.words?.some((word) => word.text.includes('\uFFFD'))).toBe(false);
    expect(lines?.[0]?.words?.find((word) => word.text === 'vu')?.startMs).toBe(200);
  });

  it('prefers a main entry with cues over background and line-only entries', () => {
    const text = 'Main line';
    const body = {
      lyricsList: {
        structuredLyrics: [
          { kind: 'main', synced: true, line: [{ start: 0, value: 'line only' }] },
          { kind: 'background', synced: true, line: [{ start: 0, value: 'bg' }], cueLine: [{ index: 0, cue: [] }] },
          {
            kind: 'main',
            synced: true,
            line: [{ start: 1000, value: text }],
            cueLine: [{ index: 0, cue: [cue(text, 'Main', 1000, 1200), cue(text, 'line', 1300, 1500)] }],
          },
        ],
      },
    };

    const lines = parseSubsonicEnhancedLyrics(body);

    expect(lines?.[0]?.text).toBe(text);
    expect(lines?.[0]?.words?.filter((word) => word.startMs !== null)).toHaveLength(2);
  });

  it('keeps line timing without words when a synced entry has no cues', () => {
    const body = response({
      synced: true,
      line: [
        { start: 1000, value: 'First line' },
        { start: 3000, value: 'Second line' },
      ],
    });

    const lines = parseSubsonicEnhancedLyrics(body, 9000);

    expect(lines).toEqual([
      { timeMs: 1000, endMs: 3000, text: 'First line' },
      { timeMs: 3000, endMs: 9000, text: 'Second line' },
    ]);
  });

  it('falls back to the line fallback span when no duration bounds the final line', () => {
    const body = response({
      synced: true,
      line: [{ start: 1000, value: 'Only line' }],
    });

    const lines = parseSubsonicEnhancedLyrics(body);

    expect(lines?.[0]?.endMs).toBe(1000 + LAST_LINE_FALLBACK_MS);
  });

  it('returns null when the body has no synced structured lyrics', () => {
    expect(parseSubsonicEnhancedLyrics(null)).toBeNull();
    expect(parseSubsonicEnhancedLyrics({ lyricsList: {} })).toBeNull();
    expect(parseSubsonicEnhancedLyrics(response({ synced: false, line: [{ value: 'plain' }] }))).toBeNull();
    expect(parseSubsonicEnhancedLyrics(response({ synced: true }))).toBeNull();
  });
});
