# Private Fire TV playback

Use the authenticated HTTPS resolver URL on the TV. Keep Cloudflare Access and
the resolver token enabled. The TV retrieves the media certificate and private
addresses from `GET /v1/media-route` over that authenticated connection.
Signed video travels over TLS on TCP 8445. The TV tries the LAN first, then the
server's Tailscale address. Remote viewing requires the TV to be connected to
the same tailnet with access to that port. Keep both private ports off the
public internet. The LAN binding on 8099 still serves HTTP for the existing
gateway. Restrict that binding to trusted clients and the gateway.

## Server setup

1. Install Docker Compose 2.24.4 or newer, OpenSSL and Tailscale on Linux.
   Sign in to Tailscale and use a stable LAN IPv4 address.
2. In the resolver directory, set MARQUEE_LAN_IP, RESOLVER_TOKEN and
   RESOLVER_STREAM_SECRET in a protected .env file. Use separate random
   secrets. Set MARQUEE_REPLAY_LISTINGS=1 to enable external basketball
   listings and playback for content you have permission to access.
3. Run `bash deploy/setup-media.sh`. It writes MARQUEE_TAIL_IP and creates
   a private key and certificate in the sibling marquee-media-tls directory.
4. Apply the media overlay last. Retain any existing recommendation overlays
   before it. For a standalone resolver run

   ```sh
   docker compose -f docker-compose.yml -f deploy/compose.home.yml \
     -f deploy/compose.media.yml up -d --build resolver
   ```

5. Check the authenticated routes /v1/media-route and /v1/media-stats.
   An unsigned stream must fail. Test seeking from the TV and check the
   MarqueePlayback log for lan-tls or tailscale.

Rerun setup monthly and after address changes. It rotates certificates with
under 30 days left. Recreate the resolver after rotation and reopen playback
on the TV. Never publish the key, .env, signed URLs or the playback volume.

## Limits

Verified links are reused for 20 minutes by default, up to 128 entries.
The in-memory range cache holds at most 8 MiB of eligible responses, each
up to 256 KiB. Open-ended reads stream directly. It is not offline storage.
The relay respects HTTP 429 Retry-After per origin, with a 60-second default.
Health counters reset on restart. A listing does not guarantee a working feed.
On Home press Up from a replay to reach See all. In Basketball Replays hold
OK on a game to manage teams for the active profile.
