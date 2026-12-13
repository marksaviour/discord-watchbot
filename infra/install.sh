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
docker build -t watchbot:current - < "$work/source.tar.gz"

# Finish the build before interrupting a running worker. Preserve its profile
# and roll back the container if the replacement immediately exits.
if docker container inspect watchbot >/dev/null 2>&1; then
  docker stop -t 30 watchbot
  docker rename watchbot watchbot-previous
fi
if docker run -d --name watchbot --hostname watchbot --init --restart unless-stopped --shm-size=1g \
    --log-opt max-size=10m --log-opt max-file=3 \
    -p 127.0.0.1:6080:6080 -v watchbot-profile:/home/node/profile \
    --env-file "$work/worker.env" watchbot:current; then
  sleep 15
  if [ "$(docker inspect -f '{{.State.Running}}:{{.RestartCount}}' watchbot)" = true:0 ]; then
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
