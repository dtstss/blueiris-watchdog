const { Service } = require('node-windows');
const path = require('path');

const svc = new Service({
  name: 'BlueIris Watchdog',
  description: 'Hardware watchdog for BlueIris NVR - power cycles via Ring/Shelly on failure',
  script: path.join(__dirname, 'index.js'),
  execPath: path.join(__dirname, '..', 'node-new.exe'),
  nodeOptions: [],
  env: [{ name: 'NODE_ENV', value: 'production' }]
});

svc.on('install', () => {
  svc.start();
  console.log('Service installed and started.');
});

svc.on('alreadyinstalled', () => {
  console.log('Service already installed.');
});

svc.on('error', (e) => {
  console.error('Error:', e);
});

svc.install();
