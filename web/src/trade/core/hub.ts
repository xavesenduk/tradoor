// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * An exchange whose accounts the order core runs: the hub and the connection
 * the trade worker knows (`venues/common.ts`), each a thin shell. The core
 * decides; here is only what it cannot do itself — sockets, requests, the
 * clock, the keys — and here every request is signed.
 *
 * The core names what to ask, and that is all it can do: a path or an order
 * that is not on its exchange's list (`Exchange.may`) is not signed, whatever
 * asks for it. No list has a transfer or a withdrawal on it.
 */
import { timeText } from '../algos';
import type { BybitSite } from '../bybit-sites';
import { VENUE_INFO, type AccountRef, type AccountState, type AlgoSpec, type AlgoState, type Books, type FundingPay, type Guards, type KeptWith, type Link, type MarketInfo, type Network, type OpenOrder, type OrderRequest, type PastOrder, type ProtectAsk, type Venue } from '../protocol';
import { clientId, emptyState, type Conn, type Env, type Hub } from '../venues/common';
import { Reach, words, type Feed, type Signed, type Way } from '../venues/reach';
import { asItCame, carry, credsOf, withKey, type Creds } from '../venues/rest';
import { Core, FELL, type Act, type Method } from './module';

/** What of an exchange is not in the core: where it is, how a request is signed, and which ones may be. */
export interface Exchange {
  venue: Venue;
  /** Its REST address; that of a public `path`, where it has more than one. */
  host(network: Network, path?: string): string;
  /** The REST address of a country's site of its own, where an account may be on one. */
  siteHost?(site: BybitSite): string;
  /** Which of its REST goes through tradoor's server always, where the exchange answers a page some of it; false: none, it answers a page all of it. */
  relayed?: 'signed' | false;
  /** Its public reads go through tradoor's server with the signed ones where the network blocks it, and on its testnet always. */
  carried?: true;
  /** tradoor's partner codes, where they go before its own ids of orders: the perpetuals', and spot's. */
  codes?(): [string, string];
  /** An account's name on the exchange, where it is asked for by that. */
  user?(ref: AccountRef): string;
  /** All the core may have signed: by how it is asked, a `{}` for one id or name in a path; and what goes over a line. */
  may: Partial<Record<Method, readonly string[]>> & { ask: readonly string[] };
  clock(hub: CoreHub): Promise<void>;
  /** A public read that is asked in a body. */
  read?(hub: CoreHub, path: string, body: string): Promise<string>;
  /** Its public sockets, the perpetuals' first: that one's line is the hub's. */
  feeds(hub: CoreHub): Feed[];
  /** An account's own sockets, by the core's numbers for them, or its parts of one they share. */
  lines(conn: CoreConn): Way[];
  /** What signing a request puts on it, or in its body's place. */
  sign(conn: CoreConn, req: { method: Method; path: string; query: string; body: string; quiet: boolean }): Promise<Pick<Signed, 'headers' | 'partner' | 'query' | 'body'>>;
  /** The name a request goes under over a line, where tradoor's own is none there. */
  number?(): string;
  /** A request as it goes over a line, under the name its answer comes back with; signed with the key where each is. */
  frame(id: string, op: string, params: string, conn: CoreConn): string | Promise<string>;
  /** An account's key tried before it is kept: why it will not do, thrown, or what is kept with it. None where the worker tries it itself. */
  tries?(conn: CoreConn): Promise<KeptWith>;
}

/** Said of whatever was under way as the exchange was let go of. */
const LEFT = 'The account was disconnected: check the order before sending it again';

/** Whether a path is on a list. A `{}` there is one id or name and no more: no slash, no dot. */
export const listed = (list: readonly string[] = [], path: string): boolean => list.some((p) => p === path || (p.includes('{}') && new RegExp(`^${p.replaceAll('{}', '[A-Za-z0-9_-]{1,64}')}$`).test(path)));

type With<K extends Act['do']> = Extract<Act, { do: K }>;

export class CoreHub implements Hub {
  markets = new Map<string, MarketInfo>();
  link: Link = 'closed';
  readonly venue: Venue;
  readonly name: string;
  readonly host: string;
  readonly reach: Reach;
  core!: Core;
  private module!: WebAssembly.Module;
  readonly feeds: Feed[];
  protected conns = new Map<string, CoreConn>();
  /** Its algorithms as last told of; and those of a core that stopped on a fault. */
  private algos: AlgoState[] = [];
  private ended: AlgoState[] = [];
  /** How it protects its accounts from liquidation, with what it has kept of each: told again to a core that starts over. */
  private guard: ProtectAsk | null = null;
  private notes = new Map<number, ReturnType<Env['activity']>>();
  /** Accounts are numbered for the core: what their lines say comes under it. */
  private count = 0;
  private started = false;
  private closed = false;
  private falls = 0;
  private leave = () => {};
  /** What is followed, to follow again. */
  private follows: { do: string; [k: string]: unknown }[] = [];
  private wants = new Map<string, string[]>();
  /** The best prices as last looked at, and when that was. */
  private seen: { at: number; books: Books } = { at: -1, books: {} };

  constructor(
    readonly own: Exchange,
    readonly network: Network,
    readonly env: Env,
    private load?: () => Promise<WebAssembly.Module>,
  ) {
    this.venue = own.venue;
    this.name = VENUE_INFO[own.venue].name;
    this.host = own.host(network);
    this.reach = new Reach(this.name, own.venue, network === 'testnet', own.relayed ?? !VENUE_INFO[own.venue].direct);
    this.feeds = own.feeds(this);
  }

  /** The core opened: with nothing on it yet. */
  open(module: WebAssembly.Module): void {
    this.module = module;
    this.core = new Core(module, { exchange: this.venue, network: this.network, codes: this.own.codes?.() }, (a) => this.act(a), (why) => this.fell(why));
  }

  async start(): Promise<void> {
    const clock = this.setClock().catch(() => {});
    this.open(await this.load!());
    await Promise.all([this.begin(), clock]);
    this.started = true;
    // Only one that started is kept: another would ask after its exchange for nobody.
    this.leave = this.reach.route.start();
    this.feeds[0]!.start();
  }

  private async begin(): Promise<void> {
    const no = await this.core.ask({ do: 'start' });
    if (no) throw new Error(no.fell ?? no);
  }

  setClock(): Promise<void> {
    return this.own.clock(this);
  }

  /** The core stopped on a fault of its own. Whatever waited was told so; another is opened, and reads the accounts afresh. */
  private async fell(why: string): Promise<void> {
    console.error(`${this.name}: ${why}`);
    if (this.closed || !this.started) return;
    for (const c of this.conns.values()) c.close();
    this.env.say({ t: 'error', message: `${this.name}: tradoor's order core stopped on a fault of its own and is starting again. Check your orders` });
    this.notes.clear();
    // Its algorithms went with it: what each left on the exchange is there for the person to see to.
    const live = (a: AlgoState) => a.status === 'running' || a.status === 'paused';
    this.ended.push(...this.algos.map((a) => (live(a) ? { ...a, status: 'failed' as const, ended: Date.now(), detail: "tradoor's order core stopped on a fault of its own: check its orders" } : a)));
    this.sayAlgos([]);
    // Again at once, and ever later where it does not stay up.
    await new Promise((r) => setTimeout(r, Math.min(60_000, 1000 * 2 ** this.falls++)));
    if (this.closed) return;
    this.open(this.module);
    for (const f of this.follows) this.core.tell(f);
    for (const [owner, coins] of this.wants) this.core.tell({ do: 'want', owner, coins });
    if (this.guard) this.core.tell({ do: 'protect', ...this.guard });
    for (let n = 1; ; n++) {
      const no = await this.begin().then(() => null, words);
      if (no === null || this.closed) break;
      // Stopped once more: the next one is on its way already.
      if (no === FELL) return;
      await new Promise((r) => setTimeout(r, Math.min(60_000, 5_000 * n)));
    }
    if (!this.closed) for (const c of this.conns.values()) c.join();
  }

  add(conn: Conn): void {
    const c = conn as CoreConn;
    this.conns.set(c.ref.id, c);
    c.join();
  }

  remove(id: string): void {
    this.core.tell({ do: 'remove', account: id });
    this.conns.get(id)?.close();
    this.conns.delete(id);
  }

  close(): void {
    this.closed = true;
    this.leave();
    for (const f of this.feeds) f.stop();
    this.core?.tell({ do: 'close' });
    for (const c of this.conns.values()) c.close();
    this.core?.close(LEFT);
  }

  number = (): number => ++this.count;

  /** Why a login or a key was refused, by the exchange's number for it, in the core's words; `spot`, on what spot goes over. */
  words = (code: unknown, text: unknown = '', spot = false): string => this.core.look({ of: 'words', code: Number(code) || 0, text: String(text ?? ''), spot }) ?? `${this.name} refused it (${code})`;

  // ---- what the core wants done ----

  protected act(a: Exclude<Act, { do: 'done' }>): void {
    switch (a.do) {
      case 'say':
        return this.say(a.m);
      case 'read':
        return void this.answer(a.id, a.body ? this.own.read!(this, a.path, a.body) : this.read(`${this.own.host(this.network, a.path)}${a.path}`));
      case 'afresh':
        return void this.answer(a.id, this.setClock().then(() => ''));
      case 'follow':
        return this.feeds[a.feed]!.follow(new Set(a.topics));
      case 'note':
        return this.note(a);
      case 'expires':
        return this.env.expires?.(a.account, a.until);
    }
    const c = this.conns.get(a.account);
    if (c) c.act(a);
    else if ('id' in a) this.core.reply(a.id, false, 0, 'This account is not connected: nothing was sent');
  }

  /** Something the core waits for: its text, or in words why it did not come. */
  async answer(id: number, came: Promise<string>): Promise<void> {
    const said = await came.then((text) => [true, text] as const, (e) => [false, words(e)] as const);
    this.core.reply(id, said[0], 0, said[1]);
  }

  private say(m: any): void {
    if (m.t === 'algos') return this.sayAlgos(m.algos);
    if (m.t === 'guarded' && this.guard) this.guard.kept = [...(this.guard.kept ?? []).filter((s) => s.account !== m.account), ...m.sides];
    if (m.t === 'markets') this.markets = new Map((m.markets as MarketInfo[]).map((x) => [x.coin, x]));
    this.env.say(m);
  }

  /** Its algorithms: those a core before this one ran, and its own. */
  private sayAlgos(now: AlgoState[]): void {
    this.algos = now;
    this.env.algos?.(`${this.venue}:${this.network}`, [...this.ended, ...now]);
  }
  algoStop = (algo: string): Promise<void> => this.core.ask({ do: 'algoStop', algo });
  protect(ask: ProtectAsk): void {
    this.guard = { ...ask, kept: ask.kept ?? this.guard?.kept };
    this.core.tell({ do: 'protect', ...ask });
  }
  algosOff = (account: string | null): Promise<void> => this.core.ask({ do: 'algosOff', account });

  private note(a: With<'note'>): void {
    if (a.what !== null) this.notes.set(a.n, this.env.activity(a.account, a.what));
    const note = this.notes.get(a.n);
    if (a.state !== 'sent') this.notes.delete(a.n);
    if (a.late) note?.(a.state, a.detail, true);
    else note?.(a.state, a.detail);
  }

  /** Public REST; the exchange's refusal of this network thrown in words. */
  protected async read(url: string): Promise<string> {
    const round = () => this.own.carried && (this.network === 'testnet' || this.reach.blocked);
    if (round()) return this.carried(url);
    const res = await this.reach.get(url);
    if (!res.ok && round()) return this.carried(url);
    // By tradoor's server it is the server that was refused, not the user's connection.
    if (res.status === 451 || res.status === 403) throw new Error(this.reach.blocked || this.reach.shut ? `${this.name} refused tradoor's server (${res.status})` : `${this.name} does not serve this network (${res.status})`);
    const text = await res.text().catch(() => '');
    if (res.ok && text) return text;
    // A page in place of an answer, on the way round: the exchange's gateway's, or that of tradoor's server.
    if (res.status >= 500 && (this.reach.blocked || this.reach.shut) && !text.trimStart().startsWith('{')) throw new Error(`${this.name} could not be reached through tradoor's server (${res.status})`);
    throw this.refusal(text, res.status);
  }

  /** The same through tradoor's server, by the way the signed requests go: unsigned. */
  private async carried(url: string): Promise<string> {
    const { pathname: path, search } = new URL(url);
    const r = await carry(this.env, this.venue, this.network === 'testnet', { method: 'GET', path, query: search.slice(1) }, asItCame);
    if (r.refused || r.status >= 400) throw r.refused ? new Error(r.refused) : this.refusal(r.json, r.status);
    return r.json;
  }

  private refusal(text: string, status: number): Error {
    let said: any = null;
    try {
      said = JSON.parse(text);
    } catch {
      // By its status, then.
    }
    return new Error(said?.msg ?? said?.error ?? said?.message ?? `${this.name} answered ${status}`);
  }

  setLink = (link: Link): void => {
    if (this.link === link) return;
    this.link = link;
    this.env.say({ t: 'link', venue: this.venue, network: this.network, link });
  };
  sayRtt = (ms: number, relayed: boolean): void => this.env.say({ t: 'rtt', venue: this.venue, network: this.network, ms, relayed });

  // ---- what is followed, and prices ----

  follow(coins: string[], tickets: { account: string; coin: string }[], ladders: string[] = []): void {
    this.follows = [{ do: 'follow', coins: [...coins, ...tickets.map((t) => t.coin)], ladders, tickets }];
    this.core.tell(this.follows[0]!);
  }

  want(owner: string, coins: string[]): void {
    if (coins.length) this.wants.set(owner, coins);
    else this.wants.delete(owner);
    this.core.tell({ do: 'want', owner, coins });
  }

  /** The best prices as they are this moment. */
  get books(): Books {
    if (this.seen.at !== this.core.turns) this.seen = { at: this.core.turns, books: this.core.look({ of: 'books' }) ?? {} };
    return this.seen.books;
  }
}

/** An answer, or its fault thrown. */
export const thrown = (a: any): any => {
  const no = a?.error ?? a?.fell;
  if (no) throw new Error(no);
  return a;
};

export class CoreConn implements Conn {
  /** The account's sockets, by the core's numbers for them. */
  lines: Way[];
  private n = 0;
  private on = false;
  private at = -1;
  private last: AccountState = emptyState();
  private fillsAt = 0;

  constructor(
    private is: AccountRef,
    readonly hub: CoreHub,
  ) {
    this.lines = hub.own.lines(this);
  }

  /** Where what is asked for this account goes: its exchange's host, or its own site's, by name for tradoor's server as well. */
  private get home(): { host: string; site: { site?: string } } {
    const { own, network, host } = this.hub;
    const { site } = this.is;
    return site && own.siteHost && network === 'mainnet' ? { host: own.siteHost(site), site: { site } } : { host, site: {} };
  }

  get ref(): AccountRef {
    return this.is;
  }
  set ref(ref: AccountRef) {
    this.is = ref;
    this.core.tell({ do: 'is', ...this.known() });
  }
  private known = () => ({ account: this.is.id, user: this.hub.own.user?.(this.is), label: this.is.label, trades: this.is.mode === 'trade', until: this.is.validUntil });

  protected get core(): Core {
    return this.hub.core;
  }

  /** The account as the core has it this moment; its fills, up to two thousand, only where they changed. */
  get state(): AccountState {
    if (this.at === this.core.turns) return this.last;
    this.at = this.core.turns;
    const s = this.core.look({ of: 'state', account: this.is.id, seen: this.fillsAt });
    if (s) {
      const { fillsAt, ...state } = s;
      this.fillsAt = fillsAt;
      this.last = { ...state, fills: state.fills ?? this.last.fills };
    }
    return this.last;
  }

  /** The core takes the account, and asks for its lines. */
  join(): void {
    this.n = this.hub.number();
    this.fillsAt = 0;
    this.last = { ...this.last, fills: [] };
    this.core.tell({ do: 'add', n: this.n, ...this.known() });
  }

  subscribe(): void {}
  unsubscribe(): void {
    this.hub.remove(this.is.id);
  }

  close(): void {
    this.on = false;
    for (const l of this.lines) l.stop();
  }

  // ---- its lines ----

  /** What a line tells the core: that it is open, or closed; up and logged in; that it would not; and what it hears. */
  line = (line: number) => ({
    link: (l: Link) => this.on && this.core.tell({ do: 'line', account: this.is.id, line, open: l === 'open' }),
    up: () => this.core.tell({ do: 'up', account: this.is.id, line }),
    down: (why: string, first: boolean) => this.core.tell({ do: 'down', account: this.is.id, line, why, first }),
    hear: (text: string) => this.core.line(this.n, line, text),
  });

  creds = (quiet = false): Promise<Creds> => credsOf(this.hub.env, this.is.id, quiet);

  act(a: With<'fresh' | 'lines' | 'reopen' | 'unlock' | 'ready' | 'ask' | 'tell' | 'rest'>): void {
    switch (a.do) {
      case 'fresh':
        return this.hub.env.say({ t: 'state', account: this.is.id, state: this.state });
      case 'lines':
        this.on = a.on;
        for (const l of this.lines) a.on ? l.start() : l.stop();
        return;
      case 'reopen':
        // One that is not there is of a part the network has none of.
        return this.lines[a.line]?.reopen();
      case 'unlock':
        return void this.hub.answer(a.id, withKey(this.hub.env, this.is.id, false, () => ''));
      case 'ready':
        return void this.lines[a.line]!.soon().then((ok) => this.core.reply(a.id, ok, 0, ''));
      case 'tell':
        return this.lines[a.line]!.tell(a.text);
      case 'ask':
        return void this.asked(a);
      case 'rest':
        return void this.signed(a);
    }
  }

  /** Not on the list of what may be signed: a fault of tradoor's own, and nothing goes. */
  private refused(id: number, what: string): void {
    console.error(`${this.hub.name}: the core asked for ${what}, which it may not`);
    this.core.reply(id, false, 0, `tradoor does not send ${what}: nothing was sent`);
  }

  private async asked(a: With<'ask'>): Promise<void> {
    const { own } = this.hub;
    if (!own.may.ask.includes(a.op)) return this.refused(a.id, a.op);
    const [id, line] = [own.number?.() ?? clientId(), this.lines[a.line]!];
    let frame = own.frame(id, a.op, a.text, this);
    if (typeof frame !== 'string') {
      const signed = await frame.catch((e) => (this.core.reply(a.id, false, 0, words(e)), null));
      if (signed === null) return;
      // It may have closed while the request was signed.
      if (!line.live) return this.core.reply(a.id, false, 0, `The line to ${this.hub.name} closed: nothing was sent, try again`);
      frame = signed;
    }
    const m = await line.ask(id, frame);
    // Read by the line already, or as it came.
    if (typeof m === 'string') this.core.reply(a.id, true, 0, m);
    else this.core.reply(a.id, m.lost === undefined, 0, m.lost ?? JSON.stringify(m));
  }

  /** One request, signed here with the account's key, which goes no further than this. */
  private async signed(a: With<'rest'>): Promise<void> {
    const { own, reach, env } = this.hub;
    const { host, site } = this.home;
    if (!listed(own.may[a.method], a.path)) return this.refused(a.id, `${a.method} ${a.path}`);
    const req = { method: a.method, path: a.path, query: a.query, body: a.body };
    try {
      const r = await reach.signed(env, host, { ...req, ...site, ...(await own.sign(this, { ...req, quiet: a.quiet })) }, !!this.is.bound, asItCame);
      // Left as it came, for the core to read.
      const text = typeof r.json === 'string' ? r.json : JSON.stringify(r.json);
      this.core.reply(a.id, r.refused === null, r.status, r.refused ?? text);
    } catch (e) {
      this.core.reply(a.id, false, 0, words(e));
    }
  }

  /** A request of tradoor's own, for a key that is tried: the answer, with the refusal in words where it is one. All who are asked so say it by a number, that is 0 or none where it went well. */
  async once(method: Method, path: string, query = '', body = ''): Promise<{ no: string | null; got: any }> {
    const { own, reach, env } = this.hub;
    const { host, site } = this.home;
    const req = { method, path, query, body };
    const { refused, json } = await reach.signed(env, host, { ...req, ...site, ...(await own.sign(this, { ...req, quiet: false })) }, !!this.is.bound);
    if (refused) return { no: refused, got: null };
    const code = json.code ?? json.retCode ?? 0;
    return { no: Number(code) === 0 ? null : this.hub.words(code, json.msg ?? json.retMsg), got: json };
  }

  // ---- what is asked of it ----

  /** Its refusal in words, or null. */
  protected ask = (what: { do: string; [k: string]: unknown }): Promise<string | null> => this.core.ask({ ...what, account: this.is.id }).then((no) => no?.error ?? no?.fell ?? no);

  place = (req: OrderRequest) => this.ask({ do: 'place', req });
  cancel = (orders: { coin: string; oid: number }[]) => this.ask({ do: 'cancel', orders });
  move = ({ coin, oid, buy }: OpenOrder, price: number) => this.ask({ do: 'move', order: { coin, oid, buy }, price });
  leverage = (coin: string, leverage: number, cross: boolean) => this.ask({ do: 'leverage', coin, leverage, cross });
  margin = (coin: string, usd: number) => this.ask({ do: 'margin', coin, usd });
  exits = (coin: string, tp: number | null, sl: number | null, share = 1) => this.ask({ do: 'exits', coin, tp, sl, share });
  flatten = (coin: string | null, guards: Guards, long?: boolean) => this.ask({ do: 'flatten', coin, guards, long });
  /** Run by the core from here on. A time it waits for goes with its words: where the person is, only the browser knows. */
  algoStart = (spec: AlgoSpec, guards: Guards) => this.ask({ do: 'algo', guards, spec: spec.kind === 'when' ? { ...spec, conditions: spec.conditions.map((c) => (c.kind === 'time' ? { ...c, said: timeText(c.at) } : c)) } : spec });
  history = (): Promise<PastOrder[]> => this.core.ask({ do: 'history', account: this.is.id }).then(thrown);
  fundingHistory = (since: number): Promise<FundingPay[]> => this.core.ask({ do: 'funding', account: this.is.id, since }).then(thrown).then((list: FundingPay[]) => list.map((p) => ({ ...p, rate: p.rate ?? NaN })));
}

/** A key tried on its exchange, on a hub of its own where nothing is followed and no account read. */
export async function tried(own: Exchange, module: WebAssembly.Module, network: Network, env: Env, c: Creds, bound: boolean, site?: BybitSite): Promise<KeptWith> {
  const hub = new CoreHub(own, network, { ...env, secret: async () => new TextEncoder().encode(JSON.stringify(c)) });
  hub.open(module);
  try {
    // A clock not read stops no key: this device's may do, and if not the exchange says so. One that does not serve this network has said it.
    await hub.setClock().catch((e) => /does not serve/.test(words(e)) && Promise.reject(e));
    return await own.tries!(new CoreConn({ id: '', venue: own.venue, network, owner: c.k, label: '', mode: 'trade', agent: c.k, validUntil: 0, created: 0, ...(bound ? { bound } : {}), ...(site ? { site } : {}) }, hub));
  } finally {
    hub.close();
  }
}

/** The key itself refused, not what was asked with it. */
export const KEY_REFUSED = /refused this API key|does not know this API key|Wrong secret|may not do this/;
/** Said of a key that takes money out: tradoor keeps none. */
export const MAY_WITHDRAW = 'This API key may withdraw, which tradoor never needs: make one without it';
/** Not told what a key may do, one that may withdraw would be let in. `why`: the exchange's own words, where it gave any. */
export const unsaid = (name: string, why: string | null): Error => new Error(`${name} did not say whether this key may withdraw: try again in a moment${why ? ` (${why})` : ''}`);
