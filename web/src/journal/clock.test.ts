// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/// <reference lib="deno.ns" />
/// <reference lib="dom" />
import { assertEquals } from 'jsr:@std/assert';
import { instant, wall } from './clock.ts';
import { formatDateTime, LOCAL_ZONE } from '../lib/timezone.ts';

const ZONES = ['UTC', 'Asia/Jakarta', 'Asia/Kolkata', 'Asia/Kathmandu', 'America/New_York', 'Europe/London', 'Australia/Lord_Howe', 'America/Santiago', 'Africa/Cairo', 'Pacific/Kiritimati', LOCAL_ZONE];
const at = (iso: string) => Date.parse(`${iso}Z`);

Deno.test('a moment reads as the zone’s own clock has it, its half hours and its summer time too', () => {
  for (const zone of ZONES) {
    for (let ms = at('2024-01-01T00:00'); ms < at('2027-01-01T00:00'); ms += 17 * 3_600_000 + 60_000) {
      const [said, own] = [wall(ms, zone).toISOString().slice(0, 16), formatDateTime(ms, zone).slice(0, 16).replace(' ', 'T')];
      if (said !== own) throw new Error(`${zone} ${new Date(ms).toISOString()}: ${said}, its clock ${own}`);
    }
  }
});

Deno.test('every day begins where the one before it ends, on days the clock changes too', () => {
  for (const zone of ZONES) {
    for (let day = at('2025-01-01T00:00'); day < at('2027-01-01T00:00'); day += 86_400_000) {
      const from = instant(day, zone);
      const said = [wall(from, zone), wall(from - 1, zone)].map((d) => d.toISOString().slice(0, 10));
      const days = [new Date(day), new Date(day - 86_400_000)].map((d) => d.toISOString().slice(0, 10));
      if (said.join() !== days.join()) throw new Error(`${zone} ${days[0]}: ${said}`);
    }
  }
});

Deno.test('a time typed is the moment that clock says it', () => {
  assertEquals(new Date(instant(at('2026-12-30T08:00'), 'Asia/Jakarta')).toISOString(), '2026-12-30T01:00:00.000Z');
  assertEquals(new Date(instant(at('2026-07-15T09:30'), 'America/New_York')).toISOString(), '2026-07-15T13:30:00.000Z');
  // 8 March 2026: 02:00 to 03:00 is skipped there. 1 November: 01:30 comes twice.
  assertEquals(new Date(instant(at('2026-03-08T02:30'), 'America/New_York')).toISOString(), '2026-03-08T07:30:00.000Z');
  assertEquals(new Date(instant(at('2026-11-01T01:30'), 'America/New_York')).toISOString(), '2026-11-01T05:30:00.000Z');
  assertEquals(instant(at('2026-03-08T12:00'), 'No/Such'), instant(at('2026-03-08T12:00'), LOCAL_ZONE), 'a zone no browser knows is the device’s own');
});
