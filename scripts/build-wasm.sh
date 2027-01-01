#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)
# Build the browser engine and generate its JS glue into web/src/wasm/pkg.
set -euo pipefail
cd "$(dirname "$0")/.."
# Panic locations name files: no one's home directory in the download.
export RUSTFLAGS="--remap-path-prefix=$(rustc --print sysroot)/lib/rustlib/src/rust=rust --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}/registry/src=cargo"
# Where it could panic is some four hundred places in the download: by file and line, their columns are
# most of a kilobyte more. The setting is not yet a stable one, so it is allowed here, for the engine alone.
RUSTC_BOOTSTRAP=1 RUSTFLAGS="$RUSTFLAGS -Zlocation-detail=file,line" cargo build -p tradoor-wasm --target wasm32-unknown-unknown --profile wasm
wasm-bindgen --target web --remove-producers-section --out-dir web/src/wasm/pkg target/wasm32-unknown-unknown/wasm/tradoor_wasm.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  # Nothing is kept in the first kilobyte of memory, the far end of the stack's megabyte: told so, it folds
  # the additions before reads and writes into them. With its branches laid out anew and a round of -Os
  # before -Oz, three kilobytes less to download at the same speed, and a third of one more where a larger
  # function with one caller stays its own, and one of up to four steps goes where it is called. Reads and
  # writes that all name one alignment, a hint no browser goes by, pack closer: more than another half. Not
  # --generate-global-effects: smaller still, but a chart zoomed far out then takes a fifth longer to draw.
  # A sum worked out twice is left so: kept in a local it is fewer bytes but packs worse, half a kilobyte in
  # all, and the browser's compiler joins the two itself.
  wasm-opt --low-memory-unused --flatten --rereloop -Os --converge -Oz --skip-pass=local-cse --one-caller-inline-max-function-size 300 --always-inline-max-function-size 4 --dealign --strip-target-features --strip-producers --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/pkg/tradoor_wasm_bg.wasm web/src/wasm/pkg/tradoor_wasm_bg.wasm
fi
# wasm-bindgen names each import by what it is and a hash, and each says which file it is from: some
# ninety long names, in the glue and again in the wasm, which hardly compress. Only the two of them ever
# read these: numbered in the glue's order instead, `i0` on, from `w`, a kilobyte less to download, and
# the same from one build to the next. So is what the engine gives the glue, some hundred names, `o0` on:
# another kilobyte. Its memory keeps its name.
perl -e '
  use strict;
  local $/;
  my ($js, $wasm) = @ARGV;
  my (%to, $n);
  open my $f, "<", $js or die "$js: $!"; my $glue = <$f>; close $f;
  $glue =~ s/(__wb[A-Za-z0-9_]*_[0-9a-f]{16})(?![0-9A-Za-z_])/$to{$1} \/\/= "i" . ($n++ \/\/ 0)/ge;
  my (%out, $m);
  $glue =~ s/\bwasm\.(?!memory\b)(\w+)/"wasm." . ($out{$1} \/\/= "o" . ($m++ \/\/ 0))/ge;
  $glue =~ s/"\.\/tradoor_wasm_bg\.js"/"w"/g == 1 or die "the glue names its file more than once, or never\n";
  open $f, "<:raw", $wasm or die "$wasm: $!"; my $bin = <$f>; close $f;
  my $at = 8;
  my $read = sub { my ($v, $shift) = (0, 0); while (1) { my $b = ord substr $bin, $at++, 1; $v |= ($b & 127) << $shift; return $v if $b < 128; $shift += 7 } };
  my $leb = sub { my ($v, $out) = (shift, ""); do { my $b = $v & 127; $v >>= 7; $out .= chr($v ? $b | 128 : $b) } while $v; $out };
  my $word = sub { my $len = $read->(); my $s = substr $bin, $at, $len; $at += $len; $s };
  while ($at < length $bin) {
    my $id = ord substr $bin, my $from = $at++, 1;
    my $size = $read->();
    my $body = $at;
    if ($id != 2 && $id != 7) { $at += $size; next }
    my $count = $read->();
    my $out = $leb->($count);
    for (1 .. ($id == 7 ? $count : 0)) {
      my $name = $word->();
      $name = delete $out{$name} // $name;
      $out .= $leb->(length $name) . $name . substr($bin, $at++, 1) . $leb->($read->());
    }
    for (1 .. ($id == 2 ? $count : 0)) {
      $word->();
      my $name = $word->();
      $name = $to{$name} // die "an import the glue does not name: $name\n" if $name =~ /_[0-9a-f]{16}$/;
      ord substr($bin, $at++, 1) and die "an import that is no function: $name\n";
      $out .= "\1w" . $leb->(length $name) . $name . "\0" . $leb->($read->());
    }
    substr($bin, $from, $body + $size - $from) = chr($id) . $leb->(length $out) . $out;
    $at = $from + 1 + length($leb->(length $out)) + length $out;
  }
  %out and die "the glue asks for what the engine does not have: @{[%out]}\n";
  # A panic in the standard library names its file by the hash of the compiler, one in a dependency by that of
  # the registry: noise that no one reads and nothing packs. As many zeros, so that nothing moves.
  $bin =~ s/(?<=\/rustc\/)([0-9a-f]{40})(?=\/)|(?<=index\.crates\.io-)([0-9a-f]{16})(?=\/)/"0" x length($1 \/\/ $2)/ge;
  open $f, ">", $js or die; print $f $glue; close $f;
  open $f, ">:raw", $wasm or die; print $f $bin; close $f;
' web/src/wasm/pkg/tradoor_wasm.js web/src/wasm/pkg/tradoor_wasm_bg.wasm
# Formulas, a module of their own loaded only when a chart has one: no glue, nothing imported.
cargo build -p tradoor-frost-script-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/frost-script
cp target/wasm32-unknown-unknown/wasm/tradoor_frost_script_wasm.wasm web/src/wasm/frost-script/frost-script.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  # A function called from one place stays its own unless it is tiny: 2 kB less, and scripts run some 6% faster.
  # The engine's passes for the rest: 2.5 kB less again.
  wasm-opt --low-memory-unused --flatten --rereloop -Os --converge -Oz --skip-pass=local-cse --one-caller-inline-max-function-size 12 --always-inline-max-function-size 4 --dealign --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/frost-script/frost-script.wasm web/src/wasm/frost-script/frost-script.wasm
fi
# A footprint's minutes read and folded, in the footprint worker: no glue, nothing imported.
cargo build -p tradoor-footprint-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/footprint
cp target/wasm32-unknown-unknown/wasm/tradoor_footprint_wasm.wasm web/src/wasm/footprint/footprint.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --converge --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/footprint/footprint.wasm web/src/wasm/footprint/footprint.wasm
fi
# The order book heatmap, in the heatmap's worker: no glue, nothing imported.
cargo build -p tradoor-heatmap-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/heatmap
cp target/wasm32-unknown-unknown/wasm/tradoor_heatmap_wasm.wasm web/src/wasm/heatmap/heatmap.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -O3 --converge --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/heatmap/heatmap.wasm web/src/wasm/heatmap/heatmap.wasm
fi
# The Spaghetti Chart's lines, in its own worker: no glue, nothing imported.
cargo build -p tradoor-spaghetti-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/spaghetti
cp target/wasm32-unknown-unknown/wasm/tradoor_spaghetti_wasm.wasm web/src/wasm/spaghetti/spaghetti.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -O3 --converge --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/spaghetti/spaghetti.wasm web/src/wasm/spaghetti/spaghetti.wasm
fi
# Ticks and ranges cut from the server's day of trades, in the seconds worker: no glue, nothing imported.
cargo build -p tradoor-tape-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/tape
cp target/wasm32-unknown-unknown/wasm/tradoor_tape_wasm.wasm web/src/wasm/tape/tape.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -O3 --converge --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/tape/tape.wasm web/src/wasm/tape/tape.wasm
fi
# The Order Book panel's books and frames, in its worker: no glue, nothing imported.
cargo build -p tradoor-book-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/book
cp target/wasm32-unknown-unknown/wasm/tradoor_book_wasm.wasm web/src/wasm/book/book.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -O3 --converge --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/book/book.wasm web/src/wasm/book/book.wasm
fi
# Alert rules, a module of their own loaded only for a rule alert: no glue, nothing imported.
cargo build -p tradoor-rules-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/rules
cp target/wasm32-unknown-unknown/wasm/tradoor_rules_wasm.wasm web/src/wasm/rules/rules.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  # A function called from one place stays its own, as in Frost Script's: 2 kB less.
  wasm-opt -Oz --converge --one-caller-inline-max-function-size 12 --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/rules/rules.wasm web/src/wasm/rules/rules.wasm
fi
# The order signer, a module of its own loaded only when someone trades: no glue, nothing imported.
# In 32-bit arithmetic and with the short SHA-256: wasm multiplies no 128 bits, and the long ways are 10 kB more.
RUSTFLAGS='--cfg cpubits="32" --cfg sha2_backend_soft="compact"' cargo build -p tradoor-trade-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/trade
cp target/wasm32-unknown-unknown/wasm/tradoor_trade_wasm.wasm web/src/wasm/trade/trade.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --converge --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/trade/trade.wasm web/src/wasm/trade/trade.wasm
fi
# Lighter's signer, a module of its own loaded only when a Lighter account trades: no glue, nothing imported.
cargo build -p tradoor-lighter-wasm --target wasm32-unknown-unknown --profile wasm
mkdir -p web/src/wasm/lighter
rm -f web/src/wasm/lighter/wasm_exec.js
cp target/wasm32-unknown-unknown/wasm/tradoor_lighter_wasm.wasm web/src/wasm/lighter/lighter.wasm
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --converge --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -o web/src/wasm/lighter/lighter.wasm web/src/wasm/lighter/lighter.wasm
fi
# The order core, in the trade worker: no glue, nothing imported, a module for each exchange (crates/order-wasm/modules).
# First all of them in one with the tests' ways into it, for them alone: `checks.wasm` is in no download.
mkdir -p web/src/wasm/order
rm -f web/src/wasm/order/*.wasm
made=target/wasm32-unknown-unknown/wasm/examples
cargo build -p tradoor-order-wasm --example order-checks --features checks --target wasm32-unknown-unknown --profile wasm
cp "$made/order_checks.wasm" web/src/wasm/order/checks.wasm
cargo build -p tradoor-order-wasm --examples --target wasm32-unknown-unknown --profile wasm
for f in crates/order-wasm/modules/*.rs; do
  name=$(basename "$f" .rs)
  [ "$name" = checks ] && continue
  cp "$made/order_$name.wasm" "web/src/wasm/order/order-$name.wasm"
  if command -v wasm-opt >/dev/null 2>&1; then
    # Packed as the engine is, two kilobytes less of each; a function called from one place stays its own unless
    # it is tiny, as in Frost Script's, and that and no local-cse are half a kilobyte less again.
    wasm-opt --low-memory-unused --flatten --rereloop -Os --converge -Oz --skip-pass=local-cse --one-caller-inline-max-function-size 12 --always-inline-max-function-size 4 --dealign --strip-target-features --strip-producers --strip-debug --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
      -o "web/src/wasm/order/order-$name.wasm" "web/src/wasm/order/order-$name.wasm"
  fi
done
for f in web/src/wasm/pkg/tradoor_wasm_bg.wasm web/src/wasm/pkg/tradoor_wasm.js web/src/wasm/frost-script/frost-script.wasm web/src/wasm/footprint/footprint.wasm web/src/wasm/heatmap/heatmap.wasm web/src/wasm/spaghetti/spaghetti.wasm web/src/wasm/tape/tape.wasm web/src/wasm/book/book.wasm web/src/wasm/rules/rules.wasm web/src/wasm/trade/trade.wasm web/src/wasm/lighter/lighter.wasm web/src/wasm/order/order-*.wasm; do
  printf '%-45s %8d bytes  %7d gzip\n' "$f" "$(wc -c <"$f")" "$(gzip -9c "$f" | wc -c)"
done
