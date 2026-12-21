#!/usr/bin/env bash
# Run once per fresh X display in a disposable Linux runner.
set -euo pipefail
ulimit -c 0
mode=${1:?expected no-tray or with-tray}
[[ $mode == no-tray || $mode == with-tray ]] || exit 2
[[ -x ./BeingTested.AppImage && $EUID != 0 ]] || exit 2
if [[ -n ${2:-} ]]; then exec >>"$2"; fi
display=$(xdotool getdisplaygeometry)
echo "display=$display"

log=$(mktemp)
tray=
launcher=
cleanup() {
  if [[ $launcher ]]; then kill "$launcher" 2>/dev/null || true; fi
  if [[ $tray ]]; then
    kill "$tray" 2>/dev/null || true
    wait "$tray" || true
  fi
  rm -f -- "$log"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [[ $mode == with-tray ]]; then
  stalonetray --geometry 1x1+0+0 --icon-size 48 --window-type dock \
    --decorations none --skip-taskbar >"$log" 2>&1 &
  tray=$!
  for ((i=0; i<10; i++)); do
    sleep 1
    kill -0 "$tray" 2>/dev/null || break
    if xdotool search --classname stalonetray >/dev/null; then break; fi
  done
  if ! kill -0 "$tray" 2>/dev/null || ! xdotool search --classname stalonetray >/dev/null; then
    echo "result=tray-unavailable"
    exit 2
  fi
fi

export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 RUST_BACKTRACE=1
start=$SECONDS
# Ask Firejail to propagate its first child's status instead of the last helper's.
firejail --quiet --noprofile --net=none --read-only="$PWD" --deterministic-exit-code \
  --appimage ./BeingTested.AppImage >"$log" 2>&1 &
launcher=$!
result=timeout
declare -A seen=()
while kill -0 "$launcher" 2>/dev/null; do
  elapsed=$((SECONDS - start))
  for path in /proc/[0-9]*/comm; do
    read -r name 2>/dev/null <"$path" || continue
    case "$name" in
      m-xterm|WebKitWebProces|WebKitNetworkPr)
        if [[ ! ${seen[$name]+yes} ]]; then
          seen[$name]=1
          echo "observed=$name elapsed=${elapsed}s"
        fi ;;
    esac
  done
  if [[ $tray ]] && ! kill -0 "$tray" 2>/dev/null; then
    result='tray-exited'
    break
  fi
  if ((elapsed >= 10)) && geometry=$(timeout 3 xdotool search --onlyvisible \
      --name '^MXterm$' getwindowgeometry 2>/dev/null); then
    echo "$geometry"
    result=visible
    break
  fi
  if ((elapsed >= 30)); then break; fi
  sleep 1
done

elapsed=$((SECONDS - start))
if kill -0 "$launcher" 2>/dev/null && kill "$launcher" 2>/dev/null; then
  stopped_by=probe
else
  stopped_by=process
  result=early-exit
fi
if wait "$launcher"; then status=0; else status=$?; fi
launcher=
echo "result=$result elapsed=${elapsed}s stopped_by=$stopped_by firejail_status=$status"

# Keep only known diagnostic fragments. Never publish arbitrary application output.
patterns='AT-SPI|Gdk-CRITICAL|panicked at|segmentation fault|aborted|permission denied|operation not permitted'
patterns+='|cannot open display|no such file or directory|invalid argument|cannot mount|failed to mount|error loading shared libraries'
patterns+='|lib[A-Za-z0-9_.+-]+\.so(\.[0-9]+)*|symbol lookup error|illegal instruction|failed to create|failed to initialize|sandboxing disabled|unrecognized option'
patterns+='|X Window System error|Bad[A-Za-z]+|XIO:|X connection|fatal IO error|broken pipe|assertion failed|assertion failure|out of memory|could not connect|SIG[A-Z]{3,12}'
patterns+='|Xlib is not thread-safe|could not initialize Xlib thread support'
if grep -Eio "$patterns" "$log" | sort | uniq -c; then
  if grep -qi 'sandboxing disabled' "$log"; then exit 2; fi
elif [[ $? != 1 ]]; then
  exit 2
fi
[[ $result == visible ]]
