#!/usr/bin/env node
// The workshop's one open port (spec 12.3): dsh serves on 127.0.0.1 only and
// refuses to bind elsewhere, so the platform reaches it through this relay,
// which plays the part E2B's proxy plays in nobel. It carries bytes and decides
// nothing: dsh's own launch token and Host fence still guard what is behind it.
//
//   node arabfy-forward.mjs <listen-port> <target-port>
import net from 'node:net';

const [listenPort, targetPort] = process.argv.slice(2).map(Number);
if (!Number.isInteger(listenPort) || !Number.isInteger(targetPort)) {
  process.stderr.write('usage: arabfy-forward.mjs <listen-port> <target-port>\n');
  process.exit(2);
}

const server = net.createServer((client) => {
  const upstream = net.connect(targetPort, '127.0.0.1');
  client.pipe(upstream);
  upstream.pipe(client);
  const end = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', end);
  upstream.on('error', end);
  client.on('close', end);
  upstream.on('close', end);
});
server.on('error', (error) => {
  process.stderr.write(`forward: ${error.message}\n`);
  process.exit(1);
});
server.listen(listenPort, '0.0.0.0');
