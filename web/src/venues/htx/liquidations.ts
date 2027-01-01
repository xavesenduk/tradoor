// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * HTX: spot and USDT perpetuals. Every socket frame is gzipped and every ping
 * must be answered; its days start at 16:00 UTC, so a chart's day is folded
 * from hours.
 *
 * Here: every liquidation as it happens (`LIQUIDATIONS`).
 */
import { num, type Protocol, type LiquidationEmit } from '../kit';
import { list } from '../kit-frames';

type Hit = Parameters<LiquidationEmit>[1];

/** The two of one liquidation are stamped ten milliseconds apart at most, as recorded; one alone counts after a second. */
const PAIR_MS = 100;
const PAIR_WAIT_MS = 1_000;

/**
 * Makes one of the two messages HTX sends of every liquidation, as the server
 * does (crates/venues/src/feed.rs, `Pairs`): the position closed out, and
 * whoever took it over on the other side, the same size at the same price. The
 * one stamped later is the liquidation; either may arrive first.
 */
export function pairs(emit: LiquidationEmit): LiquidationEmit {
  const held = new Set<{ topic: string; hit: Hit; timer: ReturnType<typeof setTimeout> }>();
  return (topic, hit) => {
    for (const o of held) {
      if (o.topic !== topic || o.hit.long === hit.long || o.hit.qty !== hit.qty || o.hit.price !== hit.price || Math.abs(o.hit.time - hit.time) > PAIR_MS) continue;
      clearTimeout(o.timer);
      held.delete(o);
      return emit(topic, o.hit.time > hit.time ? o.hit : hit);
    }
    const alone = { topic, hit, timer: setTimeout(() => {
      held.delete(alone);
      emit(topic, hit);
    }, PAIR_WAIT_MS) };
    held.add(alone);
  };
}

/** Liquidations, every one as it happens, by socket name (lib/liquidation-direct): sizes as the exchange sends them, made coins there. */
export const LIQUIDATIONS: Record<string, () => Protocol> = {
  // Topic: `SOL-USDT`. Gzipped; `amount` is coins. It pings with `{"op":"ping"}`.
  'htx-perp': () => {
    // The first message brings where to: the connection hands over the same way with every one.
    let one: LiquidationEmit | undefined;
    return {
      urls: ['wss://api.hbdm.com/linear-swap-notification'],
      quiet: true,
      topic: (spec) => spec.symbol,
      frames: (op, topics) => topics.map((t) => ({ op: op === 'subscribe' ? 'sub' : 'unsub', topic: `public.${t}.liquidation_orders` })),
      reply: (m) => (m.op === 'ping' ? { op: 'pong', ts: m.ts } : undefined),
      inflate: async (data) => {
        try {
          return await new Response(data.stream().pipeThrough(new DecompressionStream('gzip'))).text();
        } catch {
          return '';
        }
      },
      read(m, emit: LiquidationEmit) {
        const topic = typeof m.topic === 'string' ? /^public\.(.+)\.liquidation_orders$/.exec(m.topic)?.[1] : undefined;
        if (!topic) return;
        for (const d of list(m.data)) (one ??= pairs(emit))(topic, { kind: 'liquidation', time: num(d.created_at), price: num(d.price), qty: num(d.amount), long: d.direction === 'sell' });
      },
    };
  },
};
