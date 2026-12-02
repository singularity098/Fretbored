#!/bin/sh
# Fretbored @VERSION@ for Linux, run by the Electron installed on this computer (Electron 35 or
# newer; Arch / CachyOS: `sudo pacman -S electron`). https://singularity098.github.io/fretbored/
#
#   ./fretbored               start the app (other options go to Electron)
#   ./fretbored --install     add Fretbored to the application menu (in ~/.local/share)
#   ./fretbored --uninstall   remove the menu entry and icon again
# (Release downloads are named Fretbored-<version>-linux-any.run; any name works.)
#
# FRETBORED_ELECTRON=/path/to/electron picks a particular Electron. The app (an Electron .asar
# archive) is appended to this script; it is unpacked once into ~/.cache/fretbored and run there.
# Template: desktop/single-launcher.sh, filled in by desktop/make-single.js.
set -e

version=@VERSION@
id=@ID@
offset=@OFFSET@
self=$(readlink -f "$0")
cache="${XDG_CACHE_HOME:-$HOME/.cache}/fretbored"
app="$cache/fretbored-$version-$id.asar"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
desktop_file="$data/applications/fretbored.desktop"
icon_file="$data/icons/hicolor/512x512/apps/fretbored.png"

fail() {
  echo "Fretbored: $1" >&2
  # Started from a menu there is no terminal to read the message in.
  if [ ! -t 2 ] && command -v notify-send >/dev/null 2>&1; then
    notify-send -i dialog-error "Fretbored" "$1" || true
  fi
  exit 1
}

case "$1" in
  --install)
    mkdir -p "$(dirname "$desktop_file")" "$(dirname "$icon_file")"
    base64 -d > "$icon_file" <<'ICON'
@ICON@
ICON
    cat > "$desktop_file" <<EOF
[Desktop Entry]
Type=Application
Name=Fretbored
GenericName=Guitar practice
Comment=Guitar and bass practice: scales, chords, arpeggios, trainer, tuner, metronome
Exec="$self" %U
Icon=fretbored
Terminal=false
Categories=Audio;Music;Education;
StartupWMClass=fretbored
EOF
    command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$data/applications" || true
    command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q -t "$data/icons/hicolor" || true
    echo "Added Fretbored to the application menu ($desktop_file)."
    echo "It runs $self — run --install again if you move that file."
    exit 0
    ;;
  --uninstall)
    rm -f "$desktop_file" "$icon_file"
    rm -rf "$cache"
    echo "Removed the menu entry, icon and $cache. Settings stay in ~/.config/fretbored."
    exit 0
    ;;
esac

# Electron: $FRETBORED_ELECTRON, else `electron`, else the newest versioned one (Arch's electron37,
# electron38, …) on PATH or in /usr/lib/electronNN. main.js shows an error if it is older than 35.
# Plain shell globs, no ls/sed: the user's own ls (an alias target or wrapper) can't break it.
electron=${FRETBORED_ELECTRON:-}
if [ -z "$electron" ]; then
  electron=$(command -v electron 2>/dev/null || true)
fi
best=0
pick() { # $1 = candidate file, $2 = its major version (digits only)
  case $2 in ''|*[!0-9]*) return 0 ;; esac
  if [ -f "$1" ] && [ -x "$1" ] && [ "$2" -gt "$best" ]; then best=$2; electron=$1; fi
}
if [ -z "$electron" ]; then
  oldifs=$IFS; IFS=:
  for d in $PATH; do
    [ -n "$d" ] || d=.
    for f in "$d"/electron[0-9]*; do pick "$f" "${f##*/electron}"; done
  done
  IFS=$oldifs
  for f in /usr/lib/electron[0-9]*/electron /usr/lib64/electron[0-9]*/electron /opt/electron[0-9]*/electron; do
    v=${f%/electron}; pick "$f" "${v##*/electron}"
  done
fi
[ -n "$electron" ] || fail "Electron is not installed: no electron or electronNN in PATH ($PATH) or /usr/lib/electronNN. Install it (Arch / CachyOS: sudo pacman -S electron) or set FRETBORED_ELECTRON=/path/to/electron."
if [ ! -f "$app" ]; then
  mkdir -p "$cache"
  rm -f "$cache"/fretbored-*.asar # older versions
  tail -c +"$offset" "$self" > "$app.part.$$" || fail "could not unpack into $cache"
  mv -f "$app.part.$$" "$app"
fi

exec "$electron" "$app" "$@"
exit 1
