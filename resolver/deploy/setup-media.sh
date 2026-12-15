#!/usr/bin/env bash
# Run from the resolver checkout on a Linux household host with Tailscale.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
lan=$(sed -n 's/^MARQUEE_LAN_IP=//p' .env)
tail_ip=$(tailscale ip -4 | head -1)
for ip in "$lan" "$tail_ip"; do
  [[ "$ip" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || exit 1
done
dir=../marquee-media-tls
sudo install -d -m 700 -o 10001 -g 10001 "$dir"
if ! sudo openssl x509 -in "$dir/cert.pem" -checkend 2592000 -noout 2>/dev/null ||
   ! sudo openssl x509 -in "$dir/cert.pem" -noout -checkip "$lan" | grep -q 'does match' ||
   ! sudo openssl x509 -in "$dir/cert.pem" -noout -checkip "$tail_ip" | grep -q 'does match'; then
  sudo openssl req -newkey rsa:2048 -nodes -x509 -sha256 -days 365 -subj "/CN=Marquee Media" \
    -addext "subjectAltName=IP:$lan,IP:$tail_ip" -addext 'basicConstraints=critical,CA:FALSE' \
    -addext 'extendedKeyUsage=serverAuth' -keyout "$dir/key.pem" -out "$dir/cert.pem"
  sudo chown 10001:10001 "$dir/key.pem" "$dir/cert.pem"
  sudo chmod 600 "$dir/key.pem" "$dir/cert.pem"
fi
envfile=$(readlink -f .env)
if grep -q '^MARQUEE_TAIL_IP=' "$envfile"; then
  sed -i "s/^MARQUEE_TAIL_IP=.*/MARQUEE_TAIL_IP=$tail_ip/" "$envfile"
else
  printf '\nMARQUEE_TAIL_IP=%s\n' "$tail_ip" >> "$envfile"
fi
