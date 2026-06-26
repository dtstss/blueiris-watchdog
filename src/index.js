require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const { RingApi } = require('@tsightler/ring-client-api');
const twilio = require('twilio');
const express = require('express');

// Config
const {
  RING_REFRESH_TOKEN, NVR_IP, PING_INTERVAL_MS, PING_TIMEOUT_MS,
  FAILURE_THRESHOLD, COOLDOWN_MS, RING_DEVICE_NAME,
  MAX_CYCLES_IN_WINDOW, LOCKOUT_WINDOW_MS, LOCKOUT_DURATION_MS,
  TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER,
  ADMIN_PHONE_NUMBER, SMS_WEBHOOK_PORT
} = process.env;

// State
let consecutiveFailures = 0;
let isCoolingDown = false;
let isLockedOut = false;
let isPaused = false;
let cycleHistory = [];
let lastState = 'unknown';

// Twilio client
const twilioClient = TWILIO_ACCOUNT_SID
  ? twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN)
  : null;

// Ring API
let ringApi = null;
let switchDevice = null;

async function initRing() {
  if (!RING_REFRESH_TOKEN) {
    console.log('[RING] No refresh token configured — power cycling disabled');
    return;
  }

  ringApi = new RingApi({ refreshToken: RING_REFRESH_TOKEN });
  ringApi.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
    const envPath = path.join(__dirname, '..', '.env');
    let env = fs.readFileSync(envPath, 'utf8');
    env = env.replace(/^RING_REFRESH_TOKEN=.*/m, `RING_REFRESH_TOKEN=${newRefreshToken}`);
    fs.writeFileSync(envPath, env);
    console.log('[RING] Refresh token auto-saved to .env');
  });

  try {
    const locations = await ringApi.getLocations();
    let location = null;
    for (const loc of locations) {
      if (!loc.hasHubs) continue;
      const devices = await loc.getDevices();
      switchDevice = devices.find(d =>
        d.name.toLowerCase().includes(RING_DEVICE_NAME.toLowerCase())
      );
      if (switchDevice) { location = loc; break; }
    }

    if (!switchDevice) {
      console.error(`[RING] Device "${RING_DEVICE_NAME}" not found.`);
    } else {
      console.log(`[RING] Found device: ${switchDevice.name} (${switchDevice.id})`);
      // Wait for websocket to be connected
      await new Promise((resolve) => {
        if (location.onConnected.value) return resolve();
        const sub = location.onConnected.subscribe(connected => {
          if (connected) { sub.unsubscribe(); resolve(); }
        });
      });
      console.log('[RING] Websocket connected — power cycling ready');
    }
  } catch (e) {
    console.error(`[RING] Init failed: ${e.message}`);
    console.log('[RING] Power cycling will be unavailable until Ring is configured with owner account');
  }
}

// Ping
function ping(ip) {
  return new Promise((resolve) => {
    exec(`ping -n 1 -w ${PING_TIMEOUT_MS} ${ip}`, (err, stdout) => {
      resolve(!err && stdout.includes('Reply from'));
    });
  });
}

// Power cycle
async function powerCycle() {
  if (!switchDevice) {
    console.log('[POWER] No Ring device available — cannot power cycle');
    await callAlert('NVR is down and requires a power cycle, but Ring device is not configured. Manual intervention needed.');
    return;
  }

  const now = Date.now();
  cycleHistory.push(now);
  cycleHistory = cycleHistory.filter(t => now - t < parseInt(LOCKOUT_WINDOW_MS));

  if (cycleHistory.length > parseInt(MAX_CYCLES_IN_WINDOW)) {
    isLockedOut = true;
    lastState = 'locked';
    console.log(`[LOCKOUT] Max cycles exceeded. Locked out for ${LOCKOUT_DURATION_MS / 60000} min`);
    await callAlert(`Warning. Watchdog locked out. Power cycled ${MAX_CYCLES_IN_WINDOW} times in ${LOCKOUT_WINDOW_MS / 60000} minutes. Manual intervention required. Call back and press 5 to unlock.`);
    setTimeout(() => {
      isLockedOut = false;
      consecutiveFailures = 0;
      console.log('[LOCKOUT] Lockout expired, resuming monitoring');
      callAlert('Watchdog lockout has expired. Monitoring resumed.');
    }, parseInt(LOCKOUT_DURATION_MS));
    return;
  }

  console.log('[POWER] Cycling NVR power...');
  await callAlert(`Watchdog is power cycling the NVR. Failure count: ${consecutiveFailures}.`);

  try {
    switchDevice.setInfo({ device: { v1: { on: false } } });
    console.log('[POWER] Switch OFF command sent');
    // Wait for OFF confirmation
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('OFF not confirmed in 10s')), 10000);
      const sub = switchDevice.onData.subscribe(data => {
        if (data.on === false) { clearTimeout(timeout); sub.unsubscribe(); resolve(); }
      });
    });
    console.log('[POWER] Switch OFF confirmed');
    await sleep(5000);
    switchDevice.setInfo({ device: { v1: { on: true } } });
    console.log('[POWER] Switch ON command sent');
    // Wait for ON confirmation
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('ON not confirmed in 10s')), 10000);
      const sub = switchDevice.onData.subscribe(data => {
        if (data.on === true) { clearTimeout(timeout); sub.unsubscribe(); resolve(); }
      });
    });
    console.log('[POWER] Switch ON confirmed');
  } catch (e) {
    console.error('[POWER] Failed to cycle:', e.message);
    await callAlert(`Watchdog failed to power cycle. Error: ${e.message}`);
    return;
  }

  isCoolingDown = true;
  lastState = 'cooldown';
  console.log(`[COOLDOWN] Waiting ${COOLDOWN_MS / 1000}s for NVR to boot...`);

  setTimeout(async () => {
    isCoolingDown = false;
    consecutiveFailures = 0;
    const alive = await ping(NVR_IP);
    if (alive) {
      lastState = 'up';
      console.log('[COOLDOWN] NVR is back online');
      await callAlert('Good news. The NVR is back online after power cycle.');
    } else {
      lastState = 'down';
      console.log('[COOLDOWN] NVR still not responding after cooldown');
      await callAlert('Warning. NVR is still not responding after power cycle and cooldown period.');
    }
  }, parseInt(COOLDOWN_MS));
}

// Monitor loop
async function check() {
  if (isPaused || isCoolingDown || isLockedOut) return;

  const alive = await ping(NVR_IP);

  if (alive) {
    if (consecutiveFailures > 0) {
      console.log(`[MONITOR] NVR recovered after ${consecutiveFailures} failed ping(s)`);
    }
    consecutiveFailures = 0;
    lastState = 'up';
  } else {
    consecutiveFailures++;
    console.log(`[MONITOR] Ping failed (${consecutiveFailures}/${FAILURE_THRESHOLD})`);
    lastState = 'down';

    if (consecutiveFailures >= parseInt(FAILURE_THRESHOLD)) {
      await powerCycle();
    }
  }
}

// Voice call alert
async function callAlert(message) {
  if (!twilioClient) return;
  try {
    const call = await twilioClient.calls.create({
      to: ADMIN_PHONE_NUMBER,
      from: TWILIO_FROM_NUMBER,
      twiml: `<Response><Say voice="alice">${message}</Say></Response>`
    });
    console.log(`[CALL] Alert sent: ${call.sid}`);
  } catch (e) {
    console.error('[CALL] Failed to call:', e.message);
  }
}

// Express webhook for inbound calls
function startWebhook() {
  const app = express();
  app.use(express.urlencoded({ extended: false }));

  // PIN auth for non-admin callers
  app.post('/voice/pin', (req, res) => {
    const digits = req.body.Digits || '';
    const twiml = new twilio.twiml.VoiceResponse();

    if (digits === '*10211021') {
      twiml.redirect('/voice/menu');
    } else {
      twiml.say({ voice: 'alice' }, 'Invalid code. Goodbye.');
      twiml.hangup();
    }
    res.type('text/xml').send(twiml.toString());
  });

  // Inbound call - auth gate
  app.post('/voice', (req, res) => {
    const from = req.body.From;
    const twiml = new twilio.twiml.VoiceResponse();

    if (from === ADMIN_PHONE_NUMBER) {
      twiml.redirect('/voice/menu');
      return res.type('text/xml').send(twiml.toString());
    }

    const gather = twiml.gather({ numDigits: 9, timeout: 5, action: '/voice/pin', method: 'POST' });
    gather.say({ voice: 'alice' }, 'You are not authorized to use this system. Enter access code or hang up.');
    twiml.say({ voice: 'alice' }, 'Goodbye.');
    twiml.hangup();
    res.type('text/xml').send(twiml.toString());
  });

  // Main menu
  app.post('/voice/menu', (req, res) => {
    const twiml = new twilio.twiml.VoiceResponse();
    const gather = twiml.gather({ numDigits: 1, action: '/voice/action', method: 'POST' });
    gather.say({ voice: 'alice' },
      `BlueIris Watchdog. Current state: ${lastState}. ` +
      `Failures: ${consecutiveFailures} of ${FAILURE_THRESHOLD}. ` +
      `Paused: ${isPaused ? 'yes' : 'no'}. ` +
      `Locked out: ${isLockedOut ? 'yes' : 'no'}. ` +
      'Press 1 for status repeat. ' +
      'Press 2 to pause. ' +
      'Press 3 to resume. ' +
      'Press 4 to power cycle. ' +
      'Press 5 to unlock. ' +
      'Press 6 to turn switch off. ' +
      'Press 7 to turn switch on.'
    );

    twiml.say({ voice: 'alice' }, 'No input received. Goodbye.');
    res.type('text/xml').send(twiml.toString());
  });

  // Handle DTMF input
  app.post('/voice/action', async (req, res) => {
    const digit = req.body.Digits;
    const twiml = new twilio.twiml.VoiceResponse();

    switch (digit) {
      case '1':
        twiml.say({ voice: 'alice' },
          `State: ${lastState}. Failures: ${consecutiveFailures} of ${FAILURE_THRESHOLD}. Paused: ${isPaused ? 'yes' : 'no'}. Locked: ${isLockedOut ? 'yes' : 'no'}. Cycles this window: ${cycleHistory.length}.`
        );
        break;
      case '2':
        isPaused = true;
        lastState = 'paused';
        twiml.say({ voice: 'alice' }, 'Watchdog paused.');
        break;
      case '3':
        isPaused = false;
        consecutiveFailures = 0;
        twiml.say({ voice: 'alice' }, 'Watchdog resumed.');
        break;
      case '4':
        twiml.say({ voice: 'alice' }, 'Manual power cycle initiated.');
        powerCycle();
        break;
      case '5':
        isLockedOut = false;
        cycleHistory = [];
        consecutiveFailures = 0;
        twiml.say({ voice: 'alice' }, 'Lockout cleared. Monitoring resumed.');
        break;
      case '6':
        if (switchDevice) {
          switchDevice.setInfo({ device: { v1: { on: false } } });
          twiml.say({ voice: 'alice' }, 'Switch turned off.');
        } else {
          twiml.say({ voice: 'alice' }, 'Ring device not available.');
        }
        break;
      case '7':
        if (switchDevice) {
          switchDevice.setInfo({ device: { v1: { on: true } } });
          twiml.say({ voice: 'alice' }, 'Switch turned on.');
        } else {
          twiml.say({ voice: 'alice' }, 'Ring device not available.');
        }
        break;
      default:
        twiml.say({ voice: 'alice' }, 'Invalid option.');
    }

    // Return to menu
    twiml.redirect('/voice/menu');
    res.type('text/xml').send(twiml.toString());
  });

  app.listen(parseInt(SMS_WEBHOOK_PORT), () => {
    console.log(`[WEBHOOK] Voice webhook listening on port ${SMS_WEBHOOK_PORT}`);
  });
}

// Helpers
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// Main
(async () => {
  console.log('[WATCHDOG] Starting BlueIris NVR Hardware Watchdog');
  console.log(`[CONFIG] Target: ${NVR_IP} | Interval: ${PING_INTERVAL_MS / 1000}s | Threshold: ${FAILURE_THRESHOLD} | Cooldown: ${COOLDOWN_MS / 1000}s`);
  console.log(`[CONFIG] Lockout: ${MAX_CYCLES_IN_WINDOW} cycles in ${LOCKOUT_WINDOW_MS / 60000} min = ${LOCKOUT_DURATION_MS / 60000} min lockout`);

  await initRing();
  startWebhook();

  setInterval(check, parseInt(PING_INTERVAL_MS));
  console.log('[WATCHDOG] Monitoring active');
  await callAlert('BlueIris NVR Watchdog started. Call this number for status and controls.');
})();
