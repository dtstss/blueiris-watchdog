const { Service } = require('node-windows');
const path = require('path');

const svc = new Service({
  name: 'Ring Token Refresh',
  description: 'Keeps Ring API refresh token alive by refreshing every 6 hours',
  script: path.join(__dirname, 'ring-token-service.js'),
  execPath: path.join(__dirname, 'node-new.exe'),
  nodeOptions: [],
  env: [{ name: 'NODE_ENV', value: 'production' }]
});

svc.on('install', () => {
  console.log('Service installed. Starting...');
  svc.start();
});

svc.on('alreadyinstalled', () => {
  console.log('Service already installed.');
});

svc.on('start', () => {
  console.log('Service started.');
});

svc.install();
