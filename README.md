# BlueIris NVR Hardware Watchdog

A self-healing surveillance system that automatically detects NVR failures and performs hardware-level power cycling via Ring Z-Wave smart switch — with Twilio voice call alerts and full remote phone control.

## What It Does

- **Pings** your BlueIris NVR every 60 seconds
- **Power cycles** the NVR via a Ring Z-Wave smart switch after 2 consecutive failures
- **Calls you** via Twilio with real-time voice alerts
- **Lets you call in** to a DTMF phone menu for status, pause, resume, manual power cycle, and lockout control
- **Protects against loops** — max 3 power cycles per hour, then 30-minute lockout
- **Runs unattended** as Windows services with auto-start on boot

## Architecture

```
┌────────────────────────────────────────────────────┐
│              Windows Server (Host)                   │
│                                                      │
│  BlueIris Watchdog Service                          │
│    • ICMP ping monitor → Ring Z-Wave power cycle    │
│    • Twilio voice alerts                            │
│    • Express webhook (port 3456)                    │
│                                                      │
│  Ring Token Refresh Service                         │
│    • Keeps Ring OAuth token alive (every 6 hours)   │
│                                                      │
│  Cloudflare Tunnel Service                          │
│    • Routes public domain → localhost:3456          │
└────────────────────────────────────────────────────┘
```

## Prerequisites

- Windows 10/11 or Windows Server
- [Node.js](https://nodejs.org/) v18+
- Ring account with Z-Wave hub + smart switch controlling NVR power
- Twilio account with a voice-capable phone number
- Cloudflare account with a domain (for inbound call webhooks)

## Installation

### 1. Clone and install dependencies

```cmd
git clone https://github.com/<your-username>/blueiris-watchdog.git
cd blueiris-watchdog
npm install
```

### 2. Configure environment

```cmd
copy .env.example .env
```

Edit `.env` with your actual values (see [Configuration](#configuration) below).

### 3. Get Ring refresh token

```cmd
node src/ring-auth.js
```

Follow the 2FA prompts. Paste the token into `.env`.

### 4. Install Windows services

Run from an **elevated (Administrator) command prompt**:

```cmd
:: Main watchdog
node src/service-install.js

:: Ring token refresh
node install-token-service.js
```

### 5. Set up Cloudflare Tunnel

1. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)
2. `cloudflared tunnel login`
3. `cloudflared tunnel create blueiris-watchdog`
4. `cloudflared tunnel route dns <tunnel-id> watchdog.yourdomain.com`
5. Edit `cloudflared/config.yml` with your tunnel ID
6. `cloudflared service install`

### 6. Configure Twilio webhook

In Twilio console → Phone Numbers → your number → Voice webhook:
```
https://watchdog.yourdomain.com/voice (POST)
```

### 7. Verify

```cmd
sc query blueiriswatchdog.exe
sc query ringtokenrefresh.exe
sc query cloudflared
```

All should show `STATE: 4  RUNNING`.

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `NVR_IP` | `10.1.1.26` | IP address of NVR to monitor |
| `PING_INTERVAL_MS` | `60000` | Ping interval (ms) |
| `PING_TIMEOUT_MS` | `5000` | Ping timeout (ms) |
| `FAILURE_THRESHOLD` | `2` | Consecutive failures before power cycle |
| `COOLDOWN_MS` | `120000` | Post-cycle boot wait (ms) |
| `RING_DEVICE_NAME` | `BlueIris` | Z-Wave switch name in Ring app |
| `MAX_CYCLES_IN_WINDOW` | `3` | Max cycles before lockout |
| `LOCKOUT_WINDOW_MS` | `3600000` | Lockout counting window (ms) |
| `LOCKOUT_DURATION_MS` | `1800000` | Lockout duration (ms) |
| `SMS_WEBHOOK_PORT` | `3456` | Express server port |

## Phone Menu (DTMF)

Call your Twilio number to access:

| Key | Action |
|-----|--------|
| 1 | Status report |
| 2 | Pause monitoring |
| 3 | Resume monitoring |
| 4 | Manual power cycle |
| 5 | Clear lockout |
| 6 | Switch OFF |
| 7 | Switch ON |

Admin phone is auto-authenticated. Other callers need PIN: `*10211021`

## System States

| State | Meaning |
|-------|---------|
| `unknown` | Just started, first ping not yet completed |
| `up` | NVR responding normally |
| `down` | NVR not responding, counting failures |
| `cooldown` | Power cycled, waiting for boot |
| `locked` | Too many cycles, manual intervention needed |
| `paused` | Monitoring paused by admin |

## How It Works

1. Pings NVR every 60 seconds
2. After 2 consecutive failures (~2 minutes), sends Z-Wave OFF command to smart switch
3. Waits 5 seconds, sends ON command
4. Calls admin via Twilio with status
5. Enters 2-minute cooldown for NVR to boot
6. After cooldown, pings again — reports recovery or continued failure
7. If 3 cycles happen within 1 hour → 30-minute lockout to prevent damage

## Service Management

```cmd
:: Requires elevated prompt
net stop blueiriswatchdog.exe
net start blueiriswatchdog.exe

net stop ringtokenrefresh.exe
net start ringtokenrefresh.exe

net stop cloudflared
net start cloudflared
```

## Uninstall

```cmd
node src/service-uninstall.js
```

## Important Notes

- **NVR BIOS**: Set "After Power Loss" to "Power On" so the NVR boots when the switch turns back on
- **Ring token**: Expires if unused for ~30 days. The token refresh service prevents this automatically
- **Twilio balance**: Keep your Twilio account funded — voice calls cost ~$0.014/min
- **Single failure tolerance**: The 2-failure threshold means one dropped ping (heavy NVR load) won't trigger a cycle

## Tech Stack

- **Runtime**: Node.js
- **Power Control**: [@tsightler/ring-client-api](https://github.com/tsightler/ring-client-api) (Z-Wave via Ring)
- **Voice Alerts**: [Twilio](https://www.twilio.com/) (outbound calls + inbound DTMF webhook)
- **Tunnel**: [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (public webhook without port forwarding)
- **Service Manager**: [node-windows](https://github.com/coreybutler/node-windows) (WinSW wrapper)
- **Web Framework**: Express.js

## License

MIT
