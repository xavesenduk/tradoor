# Contributing to Tradoor Terminal

Fixes and ideas are welcome. For anything larger than a fix, ask in [Discussions](https://github.com/tradoor-terminal/tradoor/discussions) or on [Discord](https://discord.gg/zCaWsFpXq4) first, so no work is done twice.

## Before you open a pull request

- One subject a pull request, and say how you checked it.
- Keep the style of the file you are in. Edit by hand: `cargo fmt` and prettier would rewrite the whole project.
- Start a new source file with the license notice. `./scripts/notices.sh` adds it.
- Run what CI runs:

```bash
cargo test --workspace --exclude tradoor-wasm --locked
./scripts/build-wasm.sh
cd web && deno task check && deno task test && deno task build && deno task size
```

## Contributor terms

By sending a contribution to this repository, as a pull request, a patch or code in a message, you agree to this:

1. **It is yours to give.** You wrote it, or you have the right to send it, also towards your employer. Where it holds someone else's code, you say whose it is and under which license.
2. **You keep your copyright.** Nothing here takes it from you.
3. **Everyone gets it under the AGPL-3.0**, with the added terms in [LICENSING.md](LICENSING.md), like the rest of tradoor.
4. **The owner may also license it in other ways.** You give rsalianto, the owner of Tradoor Terminal, a permanent, worldwide, free and non-exclusive right to use, change, share and sublicense your contribution under other terms too, the [Business License](LICENSING.md#business-license) among them. The right cannot be withdrawn, and it covers any patent of yours that your contribution would otherwise infringe.
5. **It stays open.** Your contribution, as published here, stays available to everyone under the AGPL-3.0. The Business License does not change that.
6. **No pay and no warranty.** Contributions are not paid unless that was agreed in writing, and you give them as they are.

You agree by ticking the box in the pull request. One without it is not merged.

These terms are for contributions sent after they were published here. For earlier ones, the owner asks their authors.
