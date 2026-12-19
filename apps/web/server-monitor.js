/** Read-only Linux collector. No listener, command execution, package install or cloud credentials. */
import { cpus, totalmem, freemem, loadavg } from 'node:os';
import { open, readFile, statfs } from 'node:fs/promises';
import { constants } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export function cpuCounters() {
  return cpus().reduce((result, cpu) => ({ idle: result.idle + cpu.times.idle,
    total: result.total + (cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq) }), { idle: 0, total: 0 });
}
export async function collect(previous, at = Date.now()) {
  const cpu = cpuCounters(); const delta = cpu.total - previous.total;
  const disk = await statfs('/');
  let available = freemem();
  const memory = await readFile('/proc/meminfo', 'utf8');
  const matched = memory.match(/^MemAvailable:\s+(\d+)\s+kB$/m);
  if (matched) available = Number(matched[1]) * 1024;
  const network = await readFile('/proc/net/dev', 'utf8');
  let networkReceived = 0; let networkSent = 0;
  for (const line of network.split('\n')) {
    const match = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!match || match[1].trim() === 'lo') continue;
    const fields = match[2].trim().split(/\s+/).map(Number);
    networkReceived += (Number.isFinite(fields[0]) ? fields[0] : 0); networkSent += (Number.isFinite(fields[8]) ? fields[8] : 0);
  }
  return { cpu, sample: { at, cpuPercent: delta <= 0 ? 0 : Math.max(0, Math.min(100, (1 - (cpu.idle - previous.idle) / delta) * 100)),
    memoryUsed: Math.max(0, totalmem() - available), memoryTotal: totalmem(), diskUsed: (disk.blocks - disk.bfree) * disk.bsize,
    diskTotal: disk.blocks * disk.bsize, load: loadavg()[0], networkReceived, networkSent } };
}
export async function run(configPath) {
  if (process.platform !== 'linux') throw new Error('Linux is required');
  const file = await open(configPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let config;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) throw new Error('Config must be a private file owned by this user');
    config = JSON.parse(await file.readFile('utf8'));
  } finally { await file.close(); }
  const endpoint = new URL(config.endpoint);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || !/^\/api\/server-monitor\/[^/]+$/.test(endpoint.pathname) || !/^[a-f\d]{64}$/.test(config.token)) throw new Error('Invalid collector configuration');
  const controller = new AbortController();
  const stop = () => { controller.abort(); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  let previous = cpuCounters();
  try {
    while (!controller.signal.aborted) {
      await delay(15_000, undefined, { signal: controller.signal });
      const reading = await collect(previous); previous = reading.cpu;
      try {
        const response = await fetch(endpoint, { method: 'POST', redirect: 'error', headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ sequence: reading.sample.at, sample: reading.sample }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) });
        await response.body?.cancel();
        if (response.status === 401 || response.status === 410) { process.stderr.write('Collector authorization expired or was revoked\n'); break; }
        if (!response.ok) process.stderr.write(`Sample rejected: HTTP ${String(response.status)}\n`);
      } catch { if (!controller.signal.aborted) process.stderr.write('Sample delivery unavailable\n'); }
    }
  } catch (error) { if (!controller.signal.aborted) throw error; }
  finally { process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--config' || !process.argv[3]) { process.stderr.write('Usage: node server-monitor.js --config /path/to/private-config.json\n'); process.exitCode = 1; }
  else await run(process.argv[3]).catch(() => { process.stderr.write('Collector failed; check private config and Linux access\n'); process.exitCode = 1; });
}
