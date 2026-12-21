# AWS-RunShellScript sets archive and config from the deployment script.
set -eu
umask 077
exec 9>/run/watchbot-install.lock
flock -n 9 || { echo "Another deployment is running."; exit 1; }

if ! command -v docker >/dev/null; then
  dnf install -y docker
fi
systemctl enable --now docker

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf '%s' "$config" | base64 -d > "$work/worker.env"
printf '%s' "$archive" | base64 -d > "$work/source.tar.gz"
timer=watchbot-setup-stop.timer
if grep -qx 'WATCHBOT_SETUP_ONLY=1' "$work/worker.env"; then
    # Survives container restarts and re-arms if EC2 is started for another login.
    cat > "/etc/systemd/system/$timer" <<'TIMER'
[Unit]
Description=Stop the Watchbot desktop after the sign-in window

[Timer]
OnActiveSec=45min
AccuracySec=1s
Unit=poweroff.target

[Install]
WantedBy=timers.target
TIMER
    systemctl daemon-reload
    systemctl enable --now "$timer"
fi
docker build -t watchbot:current - < "$work/source.tar.gz"

# Finish the build before interrupting a running worker. Preserve its profile
# and roll back the container if the replacement immediately exits.
if docker container inspect watchbot >/dev/null 2>&1; then
  docker stop -t 30 watchbot
  docker rename watchbot watchbot-previous
fi
if docker run -d --name watchbot --hostname watchbot --init --restart unless-stopped --shm-size=1g \
    --stop-timeout 25 \
    --log-opt max-size=10m --log-opt max-file=3 \
    -p 127.0.0.1:6080:6080 -v watchbot-profile:/home/node/profile \
    --env-file "$work/worker.env" watchbot:current; then
    sleep 15
    if [ "$(docker inspect -f '{{.State.Running}}:{{.RestartCount}}' watchbot)" = true:0 ] &&
       docker exec watchbot xdotool getdisplaygeometry | grep -qx '1920 1080' &&
       curl --fail --silent --max-time 5 http://127.0.0.1:6080/vnc.html >/dev/null &&
       docker exec watchbot bash -c 'read -r -t 3 hello </dev/tcp/127.0.0.1/5900 && [[ "$hello" == RFB* ]]'; then
        if grep -qx 'WATCHBOT_SETUP_ONLY=1' "$work/worker.env"; then
            systemctl restart "$timer"
            systemctl is-active --quiet "$timer"
        elif [ -f "/etc/systemd/system/$timer" ]; then
            systemctl disable --now "$timer"
            rm "/etc/systemd/system/$timer"
            systemctl daemon-reload
        fi
        docker rm watchbot-previous >/dev/null 2>&1 || true
        exit 0
    fi
fi
docker rm -f watchbot >/dev/null 2>&1 || true
if docker container inspect watchbot-previous >/dev/null 2>&1; then
  docker rename watchbot-previous watchbot
  docker start watchbot
fi
echo "Worker failed at startup."
exit 1
