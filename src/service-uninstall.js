const { Service } = require('node-windows');
const path = require('path');

const svc = new Service({
  name: 'BlueIris Watchdog',
  script: path.join(__dirname, 'index.js')
});

svc.on('uninstall', () => {
  console.log('Service uninstalled.');
});

svc.uninstall();
