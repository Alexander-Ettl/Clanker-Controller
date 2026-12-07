'use strict';

// Cross-platform long-lived grandchild process spawned by fake CLIs to prove
// that Stop / interrupt() reaps the entire process tree (child + grandchild).

const fs = require('node:fs');

const pidFile = process.argv[2];
if (pidFile) {
  const tmp = `${pidFile}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, String(process.pid), 'utf8');
  fs.renameSync(tmp, pidFile);
}

// Keep alive until terminated by the process-tree killer.
setInterval(() => {}, 60000);
