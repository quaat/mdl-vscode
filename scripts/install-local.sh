#!/bin/sh
# Install the standalone MDL tooling (mdl-repl, mdl-language-server) and,
# optionally, the Emacs integration into user-local directories.
#
# Idempotent: rerun after updating the repository. Only the directories below
# and the Emacs init file are modified. See integrations/emacs/README.md.
#
#   scripts/install-local.sh [options]
#   scripts/install-local.sh --uninstall [options]
#
# Options:
#   --data-dir DIR         Parent data directory; files go to DIR/mdl-tools
#                          (default: ${XDG_DATA_HOME:-~/.local/share})
#   --bin-dir DIR          Executable directory (default: ~/.local/bin)
#   --node PATH            Node.js (>= 20) to run the tools (default: `command -v node`)
#   --racket PATH          Racket executable baked into mdl-repl (default: `command -v racket`)
#   --mdl-racket-path DIR  MDL-Racket checkout (default: the installed `mdl` Racket package)
#   --no-emacs             Install only the command-line tools
#   --no-init              Install the Emacs package but do not edit the init file
#   --init-file PATH       Emacs init file to configure (default: auto-detected)
#   --skip-build           Use existing build output
#   --uninstall            Remove the installation and the init-file block
set -eu

MARK_BEGIN=";; >>> mdl-tools (managed by mdl-vscode scripts/install-local.sh) >>>"
MARK_END=";; <<< mdl-tools <<<"
WRAPPER_TAG="# mdl-tools wrapper (managed by mdl-vscode scripts/install-local.sh)"
MANIFEST=.mdl-tools-install

REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="$HOME/.local/bin"
NODE=""
RACKET=""
MDL_RACKET_PATH=""
WITH_EMACS=1
WITH_INIT=1
INIT_FILE=""
SKIP_BUILD=0
UNINSTALL=0

die() { printf 'install-local: error: %s\n' "$*" >&2; exit 1; }
say() { printf 'install-local: %s\n' "$*"; }

need_arg() { [ $# -ge 2 ] || die "$1 requires an argument"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --data-dir) need_arg "$@"; DATA_DIR=$2; shift 2 ;;
    --prefix) die "--prefix was replaced by --data-dir DIR (files go to DIR/mdl-tools)" ;;
    --bin-dir) need_arg "$@"; BIN_DIR=$2; shift 2 ;;
    --node) need_arg "$@"; NODE=$2; shift 2 ;;
    --racket) need_arg "$@"; RACKET=$2; shift 2 ;;
    --mdl-racket-path) need_arg "$@"; MDL_RACKET_PATH=$2; shift 2 ;;
    --no-emacs) WITH_EMACS=0; shift ;;
    --no-init) WITH_INIT=0; shift ;;
    --init-file) need_arg "$@"; INIT_FILE=$2; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1" ;;
  esac
done

# Paths are embedded in shell wrappers and Emacs Lisp strings; refuse the few
# characters that would need quoting there rather than escaping them.
check_path() {
  case "$2" in
    *'"'*|*'$'*|*'`'*|*'\'*) die "$1 contains a character (\" \$ \` \\) that is not supported: $2" ;;
  esac
  case "$2" in
    *'
'*) die "$1 contains a newline" ;;
  esac
}
absolute() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$(pwd -P)" "$1" ;;
  esac
}

DATA_DIR=$(absolute "$DATA_DIR")
BIN_DIR=$(absolute "$BIN_DIR")
[ -z "$INIT_FILE" ] || INIT_FILE=$(absolute "$INIT_FILE")
PREFIX="${DATA_DIR%/}/mdl-tools"
check_path --data-dir "$PREFIX"
check_path --bin-dir "$BIN_DIR"
[ -z "$INIT_FILE" ] || check_path --init-file "$INIT_FILE"

timestamp() { date +%Y%m%d%H%M%S; }

# Emacs init file in Emacs' own precedence order (Emacs 27+).
detect_init_file() {
  if [ -n "$INIT_FILE" ]; then printf '%s\n' "$INIT_FILE"; return; fi
  for f in "$HOME/.emacs" "$HOME/.emacs.el"; do
    [ -e "$f" ] && { printf '%s\n' "$f"; return; }
  done
  if [ -d "$HOME/.doom.d" ] || [ -d "${XDG_CONFIG_HOME:-$HOME/.config}/doom" ] || [ -e "$HOME/.spacemacs" ]; then
    printf '%s\n' "UNSUPPORTED"; return
  fi
  if [ -d "$HOME/.emacs.d" ]; then printf '%s\n' "$HOME/.emacs.d/init.el"; return; fi
  xdg="${XDG_CONFIG_HOME:-$HOME/.config}/emacs"
  if [ -d "$xdg" ]; then printf '%s\n' "$xdg/init.el"; return; fi
  printf '%s\n' "$HOME/.emacs.d/init.el"
}

backup_file() {
  backup="$1.mdl-tools-backup-$(timestamp)"
  n=0
  while [ -e "$backup" ]; do n=$((n + 1)); backup="$1.mdl-tools-backup-$(timestamp)-$n"; done
  cp -p "$1" "$backup"
  say "backed up $1 -> $backup"
}

# Print FILE without the managed block (and the blank line before it).
# Marker lines may carry trailing whitespace or CR (CRLF files). Fails, and
# prints nothing, unless the file holds exactly one well-formed block, so a
# damaged block never makes us delete the user's configuration.
strip_block() {
  awk -v b="$MARK_BEGIN" -v e="$MARK_END" '
    { line = $0; sub(/[ \t\r]+$/, "", line) }
    line == b { nb++; if (skip || nb > 1) bad = 1; skip = 1; held = 0; next }
    line == e { ne++; if (!skip) bad = 1; skip = 0; next }
    skip { next }
    line == "" { if (held) out = out held_line "\n"; held = 1; held_line = $0; next }
    { if (held) out = out held_line "\n"; held = 0; out = out $0 "\n" }
    END {
      if (held) out = out held_line "\n"
      if (bad || skip || nb != ne || nb > 1) exit 3
      printf "%s", out
    }' "$1"
}

has_block() { [ -f "$1" ] && grep -q '^;; >>> mdl-tools (managed by mdl-vscode scripts/install-local.sh) >>>' "$1"; }

# Replace FILE with the content of NEW if they differ (backing FILE up first).
update_file() {
  file=$1 new=$2
  if [ -f "$file" ] && cmp -s "$file" "$new"; then rm -f "$new"; return 1; fi
  [ -f "$file" ] && backup_file "$file"
  cat "$new" > "$file"
  rm -f "$new"
  return 0
}

remove_wrapper() {
  w=$1
  if [ -f "$w" ] && grep -qF "$WRAPPER_TAG" "$w"; then rm -f "$w"; say "removed $w"; fi
}

# Only a directory this script created (it holds the manifest) or a new/empty
# one is used; only the files this script creates are ever removed.
prefix_is_ours() { [ -f "$PREFIX/$MANIFEST" ]; }
prefix_is_free() { [ ! -e "$PREFIX" ] || { [ -d "$PREFIX" ] && [ -z "$(ls -A "$PREFIX")" ]; }; }
remove_prefix() {
  rm -rf "$PREFIX/lib" "$PREFIX/emacs"
  rm -f "$PREFIX/$MANIFEST" "$PREFIX/install-verify.log"
  rmdir "$PREFIX" 2>/dev/null || say "kept $PREFIX (it contains other files)"
}

if [ "$UNINSTALL" -eq 1 ]; then
  init=$(detect_init_file)
  if [ "$init" != "UNSUPPORTED" ] && has_block "$init"; then
    tmp="$init.mdl-tools-tmp"
    strip_block "$init" > "$tmp" || { rm -f "$tmp"; die "the mdl-tools block in $init is damaged (missing or repeated markers); remove it by hand"; }
    update_file "$init" "$tmp" && say "removed the mdl-tools block from $init"
  fi
  remove_wrapper "$BIN_DIR/mdl-repl"
  remove_wrapper "$BIN_DIR/mdl-language-server"
  if prefix_is_ours; then remove_prefix; say "removed $PREFIX"; fi
  say "uninstalled (init-file backups were kept)"
  exit 0
fi

prefix_is_ours || prefix_is_free || die "$PREFIX exists and was not created by this script; choose another --data-dir"

# ---------------------------------------------------------------- toolchain
if [ -z "$NODE" ]; then NODE=$(command -v node || true); fi
[ -n "$NODE" ] && [ -x "$NODE" ] || die "Node.js not found; pass --node PATH"
NODE=$(cd "$(dirname "$NODE")" && printf '%s/%s' "$(pwd -P)" "$(basename "$NODE")")
check_path --node "$NODE"
node_major=$("$NODE" -p 'process.versions.node.split(".")[0]')
[ "$node_major" -ge 20 ] || die "Node.js >= 20 required ($NODE is v$node_major)"
if [ -z "$RACKET" ]; then RACKET=$(command -v racket || true); fi
if [ -n "$RACKET" ]; then
  RACKET=$(absolute "$RACKET")
  check_path --racket "$RACKET"
else
  say "warning: racket not found on PATH; mdl-repl will look for it at run time"
fi
if [ -n "$MDL_RACKET_PATH" ]; then
  MDL_RACKET_PATH=$(cd "$MDL_RACKET_PATH" && pwd -P) || die "no such directory: $MDL_RACKET_PATH"
  check_path --mdl-racket-path "$MDL_RACKET_PATH"
fi

# -------------------------------------------------------------------- build
if [ "$SKIP_BUILD" -eq 0 ]; then
  say "building mdl-repl and mdl-language-server"
  cd "$REPO_ROOT"
  [ -d node_modules ] || npm ci
  for ws in mdl-syntax mdl-registry mdl-analysis mdl-workspace mdl-formatter \
            mdl-language-server mdl-runtime mdl-repl; do
    npm run --silent build --workspace="packages/$ws" >/dev/null
  done
fi
REPL_JS="$REPO_ROOT/packages/mdl-repl/dist/mdl-repl.js"
LSP_JS="$REPO_ROOT/packages/mdl-language-server/dist/server.js"
[ -f "$REPL_JS" ] || die "missing $REPL_JS (build first)"
[ -f "$LSP_JS" ] || die "missing $LSP_JS (build first)"

# ------------------------------------------------------------------ install
mkdir -p "$PREFIX/lib" "$BIN_DIR"
: > "$PREFIX/$MANIFEST"
cp "$REPL_JS" "$PREFIX/lib/mdl-repl.js"
cp "$LSP_JS" "$PREFIX/lib/mdl-language-server.js"
commit=$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)
version=$("$NODE" "$PREFIX/lib/mdl-repl.js" --version </dev/null)
{
  printf 'source=%s\ncommit=%s\nversion=%s\nnode=%s\nracket=%s\nmdl_racket_path=%s\ninstalled=%s\n' \
    "$REPO_ROOT" "$commit" "$version" "$NODE" "$RACKET" "$MDL_RACKET_PATH" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$PREFIX/$MANIFEST"

write_wrapper() {
  target=$1 script=$2 envlines=$3
  if [ -e "$target" ] && ! grep -qF "$WRAPPER_TAG" "$target"; then
    die "$target exists and was not installed by this script; refusing to overwrite"
  fi
  {
    printf '#!/bin/sh\n%s\n' "$WRAPPER_TAG"
    printf '%s' "$envlines"
    printf 'exec "%s" "%s" "$@"\n' "$NODE" "$script"
  } > "$target.tmp"
  chmod 755 "$target.tmp"
  mv "$target.tmp" "$target"
  say "installed $target"
}

repl_env=""
if [ -n "$RACKET" ]; then
  repl_env="${repl_env}: \"\${MDL_REPL_RACKET:=$RACKET}\"; export MDL_REPL_RACKET
"
fi
if [ -n "$MDL_RACKET_PATH" ]; then
  repl_env="${repl_env}: \"\${MDL_REPL_MDL_RACKET_PATH:=$MDL_RACKET_PATH}\"; export MDL_REPL_MDL_RACKET_PATH
"
fi
write_wrapper "$BIN_DIR/mdl-repl" "$PREFIX/lib/mdl-repl.js" "$repl_env"
write_wrapper "$BIN_DIR/mdl-language-server" "$PREFIX/lib/mdl-language-server.js" ""

# Bounded, non-interactive checks: never wait on the terminal.
with_timeout() {
  if command -v timeout >/dev/null 2>&1; then timeout "$@"; else shift; "$@"; fi
}

say "checking the MDL runtime"
if with_timeout 120 "$BIN_DIR/mdl-repl" --check </dev/null; then :; else
  say "warning: 'mdl-repl --check' failed; see integrations/emacs/README.md (Troubleshooting)"
fi

# -------------------------------------------------------------------- emacs
if [ "$WITH_EMACS" -eq 0 ]; then say "done (command-line tools only)"; exit 0; fi
EMACS_BIN=$(command -v emacs || true)
[ -n "$EMACS_BIN" ] || { say "emacs not found; skipping the Emacs integration"; exit 0; }

EL_DIR="$PREFIX/emacs"
LOG="$PREFIX/install-verify.log"
mkdir -p "$EL_DIR"
rm -f "$EL_DIR"/*.el "$EL_DIR"/*.elc
cp "$REPO_ROOT/integrations/emacs/mdl-mode.el" "$REPO_ROOT/integrations/emacs/inferior-mdl-mode.el" "$EL_DIR/"
with_timeout 300 "$EMACS_BIN" --batch -Q -L "$EL_DIR" --eval "
(let* ((dir \"$EL_DIR\")
       (file (expand-file-name \"mdl-autoloads.el\" dir)))
  ;; Warnings do not fail the installation: newer Emacs releases add new
  ;; ones (CI compiles with byte-compile-error-on-warn); only errors do.
  (dolist (f '(\"mdl-mode.el\" \"inferior-mdl-mode.el\"))
    (unless (byte-compile-file (expand-file-name f dir)) (kill-emacs 1)))
  (if (fboundp 'loaddefs-generate)
      (loaddefs-generate dir file)
    (require 'autoload)
    (let ((generated-autoload-file file) (backup-inhibited t))
      (update-directory-autoloads dir))))" </dev/null >"$LOG" 2>&1 \
  || die "byte-compiling the Emacs package failed; see $LOG"
say "installed Emacs package in $EL_DIR"

if [ "$WITH_INIT" -eq 0 ]; then say "done (init file not modified: --no-init)"; exit 0; fi
INIT=$(detect_init_file)
block="$MARK_BEGIN
;; MDL editing and REPL (M-x mdl-repl).  Remove with scripts/install-local.sh --uninstall.
(let ((mdl-tools-dir \"$EL_DIR\"))
  (when (file-directory-p mdl-tools-dir)
    (add-to-list 'load-path mdl-tools-dir)
    (setq mdl-repl-program \"$BIN_DIR/mdl-repl\"
          mdl-language-server-program \"$BIN_DIR/mdl-language-server\"
          mdl-eglot-auto-start t)
    (load \"mdl-autoloads\" t t)))
$MARK_END"

if [ "$INIT" = "UNSUPPORTED" ]; then
  say "Doom Emacs / Spacemacs detected: add the following to your private config manually:"
  printf '%s\n' "$block"
  exit 0
fi
check_path "init file" "$INIT"
mkdir -p "$(dirname "$INIT")"
tmp="$INIT.mdl-tools-tmp"
if [ -f "$INIT" ]; then
  strip_block "$INIT" > "$tmp" || { rm -f "$tmp"; die "the mdl-tools block in $INIT is damaged (missing or repeated markers); fix it by hand, then rerun"; }
else
  : > "$tmp"
fi
{
  [ -s "$tmp" ] && [ "$(tail -c1 "$tmp")" != "" ] && printf '\n'
  printf '\n%s\n' "$block"
} >> "$tmp"
if update_file "$INIT" "$tmp"; then say "configured $INIT"; else say "$INIT is already configured"; fi

# Verify that the real init file loads without errors in a fresh Emacs.
if with_timeout 120 "$EMACS_BIN" --batch --eval "
(progn
  (setq user-init-file \"$INIT\")
  (load user-init-file nil t)
  (unless (and (fboundp 'mdl-repl) (eq (assoc-default \"x.mud\" auto-mode-alist #'string-match) 'mdl-mode))
    (error \"mdl-tools not configured\")))" </dev/null >>"$LOG" 2>&1; then
  say "verified: $INIT loads and provides M-x mdl-repl"
else
  say "warning: loading $INIT in batch mode failed; see $LOG, then start Emacs and check *Messages*"
fi
say "done. Start Emacs and run M-x mdl-repl"
