#!/bin/bash
set -euo pipefail
umask 077
mkdir -p "$XDG_CONFIG_HOME"
# The container keeps /tmp across EC2 stops, but process IDs get reused.
# Only clear our own display lock if Xvfb is gone and the display is offline.
if [[ "$DISPLAY" == :99 && -O /tmp/.X99-lock && -f /tmp/.X99-lock && ! -L /tmp/.X99-lock ]] &&
   ! xdotool getdisplaygeometry >/dev/null 2>&1; then
  read -r owner < /tmp/.X99-lock || true
  if [[ "${owner:-}" =~ ^[0-9]+$ ]] && ! grep -qsx Xvfb "/proc/$owner/comm"; then
    unlink /tmp/.X99-lock
  fi
fi
Xvfb "$DISPLAY" -screen 0 1920x1080x24 -nolisten tcp -noreset &
for attempt in {1..50}; do
  if xdotool getdisplaygeometry >/dev/null 2>&1; then break; fi
  sleep 0.2
done
xdotool getdisplaygeometry
openbox &
mkdir -p -m 700 "$PULSE_RUNTIME_PATH"
pulseaudio --start --exit-idle-time=-1
for attempt in {1..25}; do
  if pactl info >/dev/null 2>&1; then break; fi
  sleep 0.2
done
pactl info >/dev/null
# This host is dedicated to playback. A new voice stream must not tell
# PulseAudio to pause the browser as it would on a personal desktop.
if pactl list short modules | grep -qw module-role-cork; then
  pactl unload-module module-role-cork
fi
pactl load-module module-null-sink sink_name=player rate=48000
pactl load-module module-null-sink sink_name=call rate=48000
pactl set-default-sink player
pactl set-default-source call.monitor
pactl set-source-mute call.monitor 1

# Local desktop access for signing in. Only publish 6080 on host loopback.
x11vnc -display "$DISPLAY" -localhost -forever -shared -nopw -rfbport 5900 -quiet &
websockify --web=/usr/share/novnc 6080 127.0.0.1:5900 &
if [[ "${WATCHBOT_SETUP_ONLY:-0}" == 1 ]]; then
  # Interactive sign-in only. Do not attach debugging clients or read the queue.
  PULSE_SINK=call /opt/discord/discord --no-sandbox --ozone-platform=x11 &
  exec "$CHROME_PATH" --no-sandbox --user-data-dir=/home/node/profile/player \
    --no-first-run --no-default-browser-check --start-maximized \
    https://www.movieboxpro.app/
fi
PULSE_SINK=call /opt/discord/discord --no-sandbox --remote-debugging-port=9222 \
  --remote-debugging-address=127.0.0.1 --ozone-platform=x11 &
exec node worker.mjs
