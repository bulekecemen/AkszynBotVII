// PM2: pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
// File .cjs dipakai karena package.json memakai "type": "module".
module.exports = {
  apps: [
    {
      name: 'bot',
      script: 'src/bot.js',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 20,
      restart_delay: 5000,
      env: {
        NODE_ENV: 'production',
        TZ: 'Asia/Jakarta',
      },
      out_file: 'logs/bot.out.log',
      error_file: 'logs/bot.err.log',
      merge_logs: true,
      time: true,
    },
    // Worker Rust OPSIONAL (default mati; hanya dipakai bila USE_RUST_WORKER=true).
    // Build dulu: cd rust-worker && cargo build --release
    // {
    //   name: 'rust-worker',
    //   script: 'target/release/rust-worker',
    //   cwd: __dirname + '/rust-worker',
    //   instances: 1,
    //   autorestart: true,
    //   env: { TZ: 'Asia/Jakarta' },
    // },
  ],
};
