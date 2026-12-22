FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates chromium curl dbus-x11 fonts-liberation libasound2 libatomic1 \
      libgbm1 libgtk-3-0 libnotify4 libnss3 libsecret-1-0 libxtst6 libxkbcommon-x11-0 \
      novnc openbox pulseaudio pulseaudio-utils websockify x11vnc xvfb xdotool \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN mkdir -p /home/node/profile /opt/discord \
    && chown node:node /home/node/profile /opt/discord
USER node
RUN curl --fail --location --retry 3 --proto '=https' \
      'https://discord.com/api/download?platform=linux&format=tar.gz' -o /tmp/discord.tar.gz \
    && tar -xzf /tmp/discord.tar.gz -C /opt/discord --strip-components=1 \
    && test -x /opt/discord/discord && rm /tmp/discord.tar.gz

COPY *.mjs entrypoint.sh ./
ENV DISPLAY=:99 CHROME_PATH=/usr/bin/chromium XDG_CONFIG_HOME=/home/node/profile/config
# The container's /tmp survives restarts. Keep audio sockets and PIDs in fresh tmpfs.
ENV PULSE_RUNTIME_PATH=/dev/shm/watchbot-pulse
CMD ["dbus-run-session", "--", "bash", "entrypoint.sh"]
