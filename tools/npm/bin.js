#!/usr/bin/env node
// The npm package's command (npx volant-code): checks Node.js, then runs the release's server.js. Its syntax stays what an old Node.js parses,
// so one too old reads why rather than a syntax error.
'use strict';

var path = require('path');
var spawn = require('child_process').spawn;

var needed = Number(/\d+/.exec(require('./package.json').engines.node)[0]);

if (Number(process.versions.node.split('.')[0]) < needed) {
  console.error('Volant Code needs Node.js ' + needed + ' or newer, and this is ' + process.versions.node + '. Install it from https://nodejs.org/en/download, then run this again.');
  process.exit(1);
}

var env = {};

// The server and the login entries keep this environment, so npm's variables, and the folders npx puts on PATH, the current project's commands
// among them, are left out.
Object.keys(process.env).forEach(function (name) {
  if (/^(npm_|INIT_CWD$)/i.test(name)) return;
  env[name] = /^path$/i.test(name)
    ? process.env[name].split(path.delimiter).filter(function (dir) { return !/[\\/](node_modules[\\/]\.bin|node-gyp-bin)[\\/]?$/.test(dir); }).join(path.delimiter)
    : process.env[name];
});

var args = process.argv.slice(2);

if (args.length === 0 || (/^--/.test(args[0]) && args[0] !== '--help')) args.unshift('setup');

spawn(process.execPath, [path.join(__dirname, 'release', 'server.js')].concat(args), { stdio: 'inherit', env: env })
  .on('error', function (error) { console.error(error.message); process.exit(1); })
  .on('exit', function (code) { process.exit(code === null ? 1 : code); });
