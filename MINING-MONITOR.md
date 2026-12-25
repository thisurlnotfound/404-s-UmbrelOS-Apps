# Mining Monitor for umbrelOS

Mining Monitor discovers local miners and displays hashrate, ASIC and VR temperatures, accepted and rejected shares, all-time best share, pool and reachability. The dashboard overlays three days of USD prices. Bitcoin and Bitcoin Cash use independent, color-coded scales on the left with quotes from Kraken. Pearl uses the right USD scale and Kraken’s PEARL/USD feed. The NEB wallet at the top shows the balance and its USD value. Use the chart checkboxes to select which coins are plotted. Miner requests are read-only. Kryptex Pool worker lookups run when pool accounts are configured.

## Install on Umbrel

### Community app store

Add `https://github.com/thisurlnotfound/404-s-UmbrelOS-Apps` under **App Store → ⋯ → Community App Stores**, open the **404** store, and install **Mining Monitor**. The community package uses Umbrel's app proxy for the dashboard. The collector uses host networking to identify your LAN and passes dashboard traffic through a Unix socket shared with the web container.

The store install requires the public `ghcr.io/thisurlnotfound/mining-monitor:1.0.2` image. The **Publish Mining Monitor image** workflow tests the container and publishes the Linux AMD64 and ARM64 variants.

### Standalone Docker Compose

Copy this folder to your Umbrel and open a shell in the copied folder. Start the custom Docker Compose app:

```sh
sudo docker compose up -d --build
```

On the same network, open `http://umbrel.local:3248` or use your Umbrel IP address in place of `umbrel.local`. The custom container serves its own LAN port. Keep it on a trusted network and leave the port closed to the internet.

## Discovery and settings

Discovery starts at launch and repeats every five minutes. Use **Scan network** to check immediately. Known miners are polled every 15 seconds and keep their last readings when they go offline.

The container uses host networking to detect the Umbrel's private IPv4 subnets. Automatic discovery scans the local /24 on larger networks. Set `MINER_SUBNETS` to cover other reachable local subnets or to focus on particular miner IPs. The settings below can be placed in a `.env` file alongside `compose.yaml`. Re-run the start command to apply changes.

```dotenv
# Comma-separated private IPv4 CIDRs (/22 through /32) or individual addresses.
# MINER_SUBNETS=192.168.1.0/24,192.168.10.42
# Set if port 3248 is already occupied.
# PORT=3248
# Optional read-only status path for a different firmware release.
# MINER_STATUS_PATH=/api/status
```

The collector tries HarloOS's `/api/telemetry` first, followed by `/api/system/info`, `/api/v1/status`, and `/api/v1/system/info` on miner port 80. For HarloOS, the display name comes from `miner_name` in `/api/telemetry` when available. The collector also reads `/api/pools` for active pool hostnames and ports. A pool is marked **Connected** when the miner identifies it as active or supplies a positive connection flag. A known endpoint without connection evidence is labeled **Configured**. Fields the firmware does not provide show a dash.

Avalon discovery uses the read-only cgminer API on TCP port 4028. It uses the same table as HarloOS and requires the port to be reachable from Umbrel. Avalon reports a best share for its current mining session. Mining Monitor saves the highest value it has observed for each Avalon across app and miner restarts and labels it **Best observed**.

## Bitcoin wallet

Open **Settings** from the dashboard header and save a public Bitcoin mainnet address. The app queries mempool.space every 15 seconds and includes pending transactions in the BTC balance. The USD equivalent uses the same Kraken quote as the Bitcoin price card. Clear the address and save to stop tracking it.

## NEB wallet

In Settings, save a public NEB address beginning with neb1. The dashboard shows its on-chain balance from NEB Explorer and converts it to USD using CoinGecko prices.

## Kryptex workers

Open **Settings** from the dashboard header and find **Kryptex**. Enter each pool's coin slug and your Kryptex mining ID or public payout address separated by a space, such as `btc YOUR_MINING_ID`, then select **Save accounts**. The app stores the settings on Umbrel and queries the public Kryptex Pool API. Use the coin slug from the pool URL for coins with several algorithms, for example `quai-sha256`.

The combined pool balance appears in BTC and USD beside the Kryptex workers heading. Non-BTC amounts are converted using the latest available prices. The Kryptex table shows the pool-reported worker name, hashrate, and accepted and rejected shares. It prefers the 30-minute average hashrate when provided. Stale shares are separate from rejected shares. Monthly revenue is a 30-day projection before electricity costs. The app multiplies the worker's pool hashrate by Kryptex's estimated daily coin revenue per H/s and converts it using the latest available Kryptex USD price. A dash means the pool did not supply the necessary data.

If no miners appear, confirm that the Umbrel can reach the miner's web dashboard and that the subnet containing the miner is included. Check app logs with `sudo docker compose logs --tail=100 mining-monitor`. The dashboard requires internet access from the Umbrel for live market data. It keeps the last available readings during a temporary price feed outage and marks them when stale.

[Umbrel custom container documentation](https://umbrel.com/support/apps/running-custom-docker-containers) · [Kraken market API](https://docs.kraken.com/api-reference/market-data/get-ohlc-data) · [Kryptex Pool API](https://pool.kryptex.com/api)
