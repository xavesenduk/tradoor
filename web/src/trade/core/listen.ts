// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The key an account's streams open with, on an exchange that gives one out
 * for that, a listen key, and logs nobody in. The account's own key asks for
 * it, so all of it is here and none in the core. The account's lines share the
 * one; its first line looks after it: keeps it good while it is wanted, and
 * asks for another where it no longer is.
 */
import { Line } from '../venues/reach';

export interface Keys {
  ask(): Promise<string>;
  /** Good for as long again: false where the exchange says that it no longer is one. */
  keep(key: string): Promise<boolean>;
  /** How often it is kept, in ms. */
  every: number;
}

/** Lines that open together open with one key. */
const TOGETHER_MS = 5_000;

export class Listen {
  private given: { at: number; key: Promise<string> } | null = null;

  /** `together`: how long one key does for whichever line opens; 0, an account with one such line asks each time. */
  constructor(
    private keys: Keys,
    private together = TOGETHER_MS,
  ) {}

  key(): Promise<string> {
    if (!this.given || Date.now() - this.given.at >= this.together) {
      const given = { at: Date.now(), key: this.keys.ask() };
      this.given = given;
      given.key.catch(() => this.given === given && this.drop());
    }
    return this.given.key;
  }

  /** The next line to open asks for another. */
  drop(): void {
    this.given = null;
  }

  /** Whether the one there is good still. */
  async good(): Promise<boolean> {
    return !this.given || this.keys.keep(await this.given.key);
  }

  get every(): number {
    return this.keys.every;
  }
}

/** The first of an account's lines: opened again, it is with another key, and `gone` opens them all. */
export class FirstLine extends Line {
  private keeper = 0;

  constructor(
    o: ConstructorParameters<typeof Line>[0],
    private listen: Listen,
    private gone: () => void,
  ) {
    super(o);
  }

  override start(): void {
    super.start();
    clearInterval(this.keeper);
    this.keeper = setInterval(() => void this.keep().catch(() => {}), this.listen.every) as unknown as number;
  }

  override stop(): void {
    clearInterval(this.keeper);
    super.stop();
  }

  override reopen(): void {
    this.listen.drop();
    super.reopen();
  }

  private async keep(): Promise<void> {
    if (this.live && !(await this.listen.good()) && this.live) this.gone();
  }
}
