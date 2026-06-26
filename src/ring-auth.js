const { RingRestClient } = require('ring-client-api/rest-client');
const { requestInput } = require('ring-client-api/util');

(async () => {
  const email = await requestInput('Email: ');
  const password = await requestInput('Password: ');

  const restClient = new RingRestClient({ email, password });

  async function getAuthWith2fa() {
    const code = await requestInput('2FA Code: ');
    try {
      return await restClient.getAuth(code);
    } catch (e) {
      console.log('Incorrect 2FA code. Please try again.');
      return getAuthWith2fa();
    }
  }

  try {
    const auth = await restClient.getCurrentAuth();
    console.log('\n=== YOUR REFRESH TOKEN ===');
    console.log(auth.refresh_token);
  } catch (e) {
    if (restClient.promptFor2fa) {
      console.log(restClient.promptFor2fa);
      const auth = await getAuthWith2fa();
      console.log('\n=== YOUR REFRESH TOKEN ===');
      console.log(auth.refresh_token);
    } else {
      console.error('Auth failed:', e.message);
      process.exit(1);
    }
  }

  console.log('\nPaste this into RING_REFRESH_TOKEN in your .env file');
  process.exit(0);
})();
