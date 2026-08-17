module.exports = {
  apps: [{
    name: 'abapay',
    script: 'server.js',
    cwd: '/var/www/abapay',
    env: {
      PORT: 3080,
      NODE_ENV: 'production',
      SESSION_SECRET: 'f0b219b2430785f50464125ade7a6675aec792fe38df50dec3ccec0769a33ad3',
      ADMIN_USERNAMES: 'admin'
    }
  }]
};
