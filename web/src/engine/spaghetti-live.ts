// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * Prices now, for the Spaghetti Chart: every Binance perpetual's in one stream,
 * a message a second whatever the number of lines. On a network that blocks
 * Binance they are read from the tradoor server, which has them already, every
 * fifteen seconds. Markets elsewhere are asked for one by one, slowly.
 */
import { block, isBlocked, reached } from './reach';
import { rowsIn } from './exchange-rest';
import { parseMarket } from '../lib/markets';
import { marketInterval } from './intervals';

const STREAMS = ['wss://fstream.binance.com/market/ws/!miniTicker@arr', 'wss://fstream.binance.com/ws/!miniTicker@arr'];
/** A stream that says nothing for this long is dead: it speaks every second. */
const SILENT_MS = 12_000;
const POLL_MS = 15_000;

export type Tell = (prices: [market: string, price: number][]) => void;

export class Live {
  private ws: WebSocket | null = null;
  private gone = () => {};
  private on = false;
  private heard = 0;
  /** When a price last came by the stream. */
  private spoke = 0;
  private tries = 0;
  private timer = 0;
  private polled = 0;
  /** Markets of other exchanges than the stream's. */
  others: readonly string[] = [];

  constructor(private readonly tell: Tell) {}

  /** On while any chart shows lines, off when none does: nothing is read for no one. */
  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    clearInterval(this.timer);
    if (!on) return this.shut();
    this.tries = 0;
    this.open();
    this.timer = setInterval(() => this.look(), 3_000) as unknown as number;
    this.look();
  }

  /** The page came back into view: a socket from before it slept may be open and dead. */
  wake(): void {
    if (!this.on) return;
    this.shut();
    this.open();
    this.polled = 0;
  }

  private shut(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
    }
  }

  private open(): void {
    const url = STREAMS.find((u) => !isBlocked(u));
    if (!url) return;
    this.heard = Date.now();
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onmessage = (e: MessageEvent<string>) => {
      this.heard = this.spoke = Date.now();
      this.tries = 0;
      reached(url);
      let list: unknown;
      try {
        list = JSON.parse(e.data);
      } catch {
        return;
      }
      if (Array.isArray(list)) this.tell((list as { s?: unknown; c?: unknown }[]).flatMap((t) => (typeof t.s === 'string' ? [[`binance-perp:${t.s}`, Number(t.c)] as [string, number]] : [])));
    };
    const opened = this.heard;
    this.gone = () => {
      if (this.ws !== ws) return;
      this.shut();
      // Never a word from it: this address is passed over for a while, by every part of the page.
      if (this.spoke < opened) block(url);
      else this.tries = Math.min(5, this.tries + 1);
      setTimeout(() => this.on && !this.ws && this.open(), 1_000 * 2 ** this.tries);
    };
    ws.onclose = ws.onerror = this.gone;
  }

  /** Every three seconds: a silent stream is opened again, and what has none is asked for when its time comes. */
  private look(): void {
    const now = Date.now();
    if (this.ws && now - this.heard > SILENT_MS) this.gone();
    else if (!this.ws && this.tries === 0) this.open();
    if (now - this.polled < POLL_MS) return;
    this.polled = now;
    // Not a price yet, or none any more: a network that blocks Binance keeps a socket waiting before it says no.
    if (now - this.spoke > 5_000) void this.fromServer();
    void this.fromOthers();
  }

  private async fromServer(): Promise<void> {
    const body = (await fetch('/api/closes/now').then((r) => (r.ok ? r.json() : null), () => null)) as { prices?: Record<string, number> } | null;
    if (this.on && body?.prices) this.tell(Object.entries(body.prices).map(([s, p]) => [`binance-perp:${s}`, p]));
  }

  /** One after another, so no exchange is asked for several at once. */
  private async fromOthers(): Promise<void> {
    for (const market of this.others) {
      const ref = parseMarket(market);
      if (!this.on || !ref) return;
      const rows = await rowsIn(ref, marketInterval(market, ref.venue, '1m'), {}, 2).catch(() => []);
      const close = rows.at(-1)?.[4];
      if (close) this.tell([[market, close]]);
    }
  }
}
