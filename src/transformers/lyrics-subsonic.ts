/**
 * Navidrome MCP Server - Enhanced Subsonic lyrics parser
 * Copyright (C) 2025
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

// Navidrome 0.63+ serves word/syllable cues through the OpenSubsonic
// `getLyricsBySongId?enhanced=true` response. The native song row only carries line timing, so the
// web player reads this response to light words as they are sung.

import type { LyricsLine, LyricsWord } from '../types/index.js';
import { LAST_LINE_FALLBACK_MS } from './lyrics-tag.js';

interface RawCue {
  readonly start?: unknown;
  readonly end?: unknown;
  readonly byteStart?: unknown;
  readonly byteEnd?: unknown;
  readonly value?: unknown;
}

interface RawCueLine {
  readonly index?: unknown;
  readonly start?: unknown;
  readonly end?: unknown;
  readonly cue?: unknown;
  readonly agentId?: unknown;
}

interface RawLine {
  readonly start?: unknown;
  readonly value?: unknown;
}

interface RawEntry {
  readonly kind?: unknown;
  readonly synced?: unknown;
  readonly line?: unknown;
  readonly cueLine?: unknown;
  readonly agents?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function toCueLines(raw: unknown): RawCueLine[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord) as RawCueLine[];
}

function toCues(raw: unknown): RawCue[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord) as RawCue[];
}

function cueLinesByIndex(entry: RawEntry): Map<number, RawCueLine> {
  const map = new Map<number, RawCueLine>();
  for (const cueLine of toCueLines(entry.cueLine)) {
    const index = finiteNumber(cueLine.index);
    if (index === undefined) continue;
    const existing = map.get(index);
    // A duet/background layer can share an index. Keep the richer line; the main vocal is the one
    // with the most cues, and ties keep the first entry.
    const nextCount = toCues(cueLine.cue).length;
    const existingCount = existing === undefined ? -1 : toCues(existing.cue).length;
    if (nextCount > existingCount) map.set(index, cueLine);
  }
  return map;
}

function wordTextFromBytes(buffer: Buffer, start: number, end: number): string | null {
  if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
  if (start < 0 || end <= start || end > buffer.length) return null;
  // Byte offsets may only split UTF-8 on character boundaries; a broken split is rejected rather
  // than silently corrupting a glyph.
  const text = buffer.subarray(start, end).toString('utf8');
  if (text.includes('\uFFFD')) return null;
  return text;
}

function buildWords(text: string, cueLine: RawCueLine | undefined): LyricsWord[] | undefined {
  if (cueLine === undefined) return undefined;
  const cues = toCues(cueLine.cue)
    .map((cue) => ({ cue, startMs: finiteNumber(cue.start), endMs: finiteNumber(cue.end) }))
    .filter((item): item is { cue: RawCue; startMs: number; endMs: number | undefined } => item.startMs !== undefined)
    .sort((a, b) => a.startMs - b.startMs);
  if (cues.length === 0) return undefined;

  const buffer = Buffer.from(text, 'utf8');
  const words: LyricsWord[] = [];
  let byteCursor = 0;
  let charCursor = 0;

  for (const { cue, startMs, endMs } of cues) {
    const cueValue = typeof cue.value === 'string' ? cue.value : '';
    const byteStart = finiteNumber(cue.byteStart);
    const byteEnd = finiteNumber(cue.byteEnd);

    if (byteStart !== undefined && byteEnd !== undefined) {
      // OpenSubsonic's cue byteEnd is inclusive: the last UTF-8 byte of the token. Buffer.slice
      // needs an exclusive end.
      const byteEndExclusive = byteEnd + 1;
      const piece = wordTextFromBytes(buffer, byteStart, byteEndExclusive);
      if (piece !== null) {
        if (byteStart > byteCursor) {
          words.push({
            text: buffer.subarray(byteCursor, byteStart).toString('utf8'),
            startMs: null,
            endMs: null,
          });
        }
        words.push({ text: piece, startMs, endMs: endMs ?? null });
        byteCursor = byteEndExclusive;
        continue;
      }
    }

    // Older/partial servers may omit byte offsets. Find the cue value in the remaining text so
    // spaces and punctuation still line up with the original line.
    if (cueValue !== '') {
      const found = text.indexOf(cueValue, charCursor);
      if (found >= 0) {
        if (found > charCursor) {
          words.push({ text: text.slice(charCursor, found), startMs: null, endMs: null });
        }
        words.push({ text: cueValue, startMs, endMs: endMs ?? null });
        charCursor = found + cueValue.length;
        byteCursor = Buffer.byteLength(text.slice(0, charCursor), 'utf8');
        continue;
      }
    }
  }

  if (byteCursor < buffer.length) {
    words.push({ text: buffer.subarray(byteCursor).toString('utf8'), startMs: null, endMs: null });
  }
  return words.length > 0 ? words : undefined;
}

function selectEntry(body: unknown): RawEntry | null {
  if (!isRecord(body)) return null;
  const lyricsList = body['lyricsList'];
  if (!isRecord(lyricsList)) return null;
  const rawEntries = lyricsList['structuredLyrics'];
  if (!Array.isArray(rawEntries)) return null;

  const entries = rawEntries.filter(isRecord) as RawEntry[];
  const synced = entries.filter((entry) => entry.synced === true && Array.isArray(entry.line));
  if (synced.length === 0) return null;

  const withCues = synced.filter((entry) => toCueLines(entry.cueLine).length > 0);
  return (
    withCues.find((entry) => entry.kind === 'main') ??
    withCues[0] ??
    synced.find((entry) => entry.kind === 'main') ??
    synced[0] ??
    null
  );
}

/** Returns timed lines with per-word slices when the server has enhanced cues, otherwise null. */
export function parseSubsonicEnhancedLyrics(body: unknown, durationMs?: number): LyricsLine[] | null {
  const entry = selectEntry(body);
  if (entry === null || !Array.isArray(entry.line)) return null;
  const rawLines = (entry.line as readonly unknown[]).filter(isRecord) as RawLine[];
  const cues = cueLinesByIndex(entry);

  const lines: LyricsLine[] = [];
  const indexed = rawLines
    .map((raw, index) => ({ raw, index, timeMs: finiteNumber(raw.start) }))
    .filter((item): item is { raw: RawLine; index: number; timeMs: number } => item.timeMs !== undefined)
    .sort((a, b) => a.timeMs - b.timeMs);

  for (let position = 0; position < indexed.length; position += 1) {
    const item = indexed[position];
    if (item === undefined) continue;
    const text = typeof item.raw.value === 'string' ? item.raw.value : '';
    const next = indexed[position + 1];
    const cueLineEnd = finiteNumber(cues.get(item.index)?.end);
    let endMs: number;
    if (next !== undefined && next.timeMs > item.timeMs) endMs = next.timeMs;
    else if (cueLineEnd !== undefined && cueLineEnd > item.timeMs) endMs = cueLineEnd;
    else if (durationMs !== undefined && durationMs > item.timeMs) endMs = durationMs;
    else endMs = item.timeMs + LAST_LINE_FALLBACK_MS;

    const words = buildWords(text, cues.get(item.index));
    lines.push({ timeMs: item.timeMs, endMs, text, ...(words !== undefined ? { words } : {}) });
  }

  return lines.length > 0 ? lines : null;
}
