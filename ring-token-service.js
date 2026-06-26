const { RingApi } = require('@tsightler/ring-client-api');
const fs = require('fs');
const path = require('path');

const ENV_PATH = path.join(__dirname, '.env');
const REFRESH_INTERVAL = 6 * 60 * 60 * 1000; // Refresh every 6 hours

function getTokenFromEnv() {
  const content = fs.readFileSync(ENV_PATH, 'utf8');
  const match = content.match(/^RING_REFRESH_TOKEN=(.+)$/m);
  return match ? match[1].trim() : null;
}

function saveTokenToEnv(newToken) {
  let content = fs.readFileSync(ENV_PATH, 'utf8');
  content = content.replace(/^RING_REFRESH_TOKEN=.+$/m, `RING_REFRESH_TOKEN=${newToken}`);
  fs.writeFileSync(ENV_PATH, content);
  console.log(`[${new Date().toISOString()}] Token saved to .env`);
}

async function refreshToken() {
  const token = getTokenFromEnv();
  if (!token) {
    console.log(`[${new Date().toISOString()}] ERROR: No RING_REFRESH_TOKEN in .env`);
    return;
  }

  try {
    const api = new RingApi({ refreshToken: token });

    api.onRefreshTokenUpdated.subscribe(({ newRefreshToken }) => {
      console.log(`[${new Date().toISOString()}] New token received (${newRefreshToken.length} chars)`);
      saveTokenToEnv(newRefreshToken);
    });

    // Force a token refresh by making any API call
    const locs = await api.getLocations();
    console.log(`[${new Date().toISOString()}] API call success - ${locs.length} location(s). Token refresh triggered.`);
  } catch (e) {
    console.log(`[${new Date().toISOString()}] ERROR: ${e.message}`);
  }
}

console.log(`[${new Date().toISOString()}] Ring Token Refresh Service started`);
console.log(`  Interval: every ${REFRESH_INTERVAL / 3600000} hours`);
console.log(`  ENV: ${ENV_PATH}`);

// Run immediately on start, then every 6 hours
refreshToken();
setInterval(refreshToken, REFRESH_INTERVAL);
