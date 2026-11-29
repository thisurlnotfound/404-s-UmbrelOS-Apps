import { createConnection, createServer } from 'node:net';

const path = process.env.MINER_SOCKET_PATH;
if (!path) throw new Error('MINER_SOCKET_PATH is required.');

createServer(client => {
  const upstream = createConnection({ path });
  client.on('error', () => upstream.destroy());
  client.on('close', () => upstream.destroy());
  upstream.once('error', () => {
    if (upstream.connecting || upstream.bytesWritten === 0) {
      client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    } else {
      client.destroy();
    }
  });
  upstream.once('connect', () => {
    client.pipe(upstream);
    upstream.pipe(client);
  });
}).listen(3248, '0.0.0.0');
