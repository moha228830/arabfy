// A made-up certificate authority for the ZATCA tests: it signs a unit's certificate request the way ZATCA's compliance service does, so a
// test holds a real certificate for a real key. OpenSSL does the signing (it checks the request's own signature on the way). Nothing here is
// ZATCA's, and the authority's key lives only in a temporary directory that is removed at once.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let serial = 1000;

export interface Issued {
  /** The certificate's DER as base64 text: what the signer takes. */
  readonly certificate: string;
  /** What ZATCA calls the binary security token: the base64 of that text. */
  readonly token: string;
  /** The authority's certificate (PEM), which verifies the certificate it signed. */
  readonly authority: string;
}

/** One authority's key and certificate, made once per call of `withAuthority`. */
export function issueCertificate(csrPem: string): Issued {
  const dir = mkdtempSync(join(tmpdir(), 'zatca-test-'));
  try {
    const run = (...args: string[]): void => void execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
    run('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'ca.key');
    run('req', '-new', '-x509', '-key', 'ca.key', '-subj', '/DC=local/DC=gov/DC=test/CN=Test-Authority', '-days', '30', '-out', 'ca.crt');
    writeFileSync(join(dir, 'unit.csr'), csrPem);
    serial += 1;
    run('x509', '-req', '-in', 'unit.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-set_serial', String(serial), '-days', '30', '-outform', 'DER', '-out', 'unit.der');
    const certificate = readFileSync(join(dir, 'unit.der')).toString('base64');
    return { certificate, token: Buffer.from(certificate).toString('base64'), authority: readFileSync(join(dir, 'ca.crt'), 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What OpenSSL makes of a request: its own check of the signature and the text of every field. */
export function describeCsr(csrPem: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'zatca-test-'));
  try {
    writeFileSync(join(dir, 'unit.csr'), csrPem);
    const done = spawnSync('openssl', ['req', '-in', 'unit.csr', '-noout', '-text', '-verify'], { cwd: dir, encoding: 'utf8' });
    return `${done.stdout}\n${done.stderr}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
