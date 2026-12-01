'use strict';

const http = require('node:http');
const readline = require('node:readline');

function connectCompare(code, onAction, onClose) {
  const match = /^(\d{1,5})-([0-9a-f]{32})$/.exec(code);
  if (!match || +match[1] < 1 || +match[1] > 65535) throw new Error('Copy the pairing code from Atlas → Compare.');
  const request = http.request({ hostname: '127.0.0.1', port: +match[1], path: '/compare-live/' + match[2], method: 'POST',
    headers: { 'Content-Type': 'application/x-ndjson' } });
  let connected = false;
  const timeout = setTimeout(() => request.destroy(new Error('Atlas did not answer.')), 5000);
  request.on('response', response => {
    clearTimeout(timeout);
    if (response.statusCode !== 200) return request.destroy(new Error('The pairing code expired. Reopen Compare and copy its new code.'));
    connected = true;
    readline.createInterface({ input: response }).on('line', id => {
      if (id.length <= 160) onAction(id);
    }).on('error', () => {});
    response.on('error', () => request.destroy());
    response.on('close', () => request.destroy());
  });
  request.on('error', err => onClose(err.message));
  request.on('close', () => { clearTimeout(timeout); connected = false; onClose(); });
  request.flushHeaders();
  return {
    send(type, text) {
      if (connected && !request.destroyed) {
        if (request.writableLength > 262144) return request.destroy(new Error('Atlas stopped reading.'));
        const value = String(text || '');
        if (type === 'delta') {
          for (let offset = 0; offset < value.length; offset += 16000) request.write(JSON.stringify({ type, text: value.slice(offset, offset + 16000) }) + '\n');
        } else request.write(JSON.stringify({ type, text: value }) + '\n');
      }
    },
    close() { request.destroy(); },
  };
}

module.exports = { connectCompare };
