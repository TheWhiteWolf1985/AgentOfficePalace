import { lstatSync, realpathSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { check, LIMITS, RequestError, type OfficeBinding } from './contract.js';

const MAX_RESPONSE = 262_144;

/** The audit service holds its own Forgejo credential. No headers or tokens are forwarded by Office. */
export class ForgejoAuditSocket {
  constructor(private readonly file: string, private readonly uid: number) {
    check(process.platform === 'linux' && typeof file === 'string' && path.isAbsolute(file) &&
      path.normalize(file) === file && Number.isSafeInteger(uid) && uid > 0 && uid !== process.getuid?.(),
      'INVALID_AUDIT_SOCKET', 409);
  }

  private assertCustody() {
    try {
      const parent = path.dirname(this.file), dir = lstatSync(parent), sock = lstatSync(this.file);
      check(realpathSync(parent) === parent && dir.isDirectory() && (dir.uid === this.uid || dir.uid === 0) &&
        !(dir.mode & 0o022) && sock.isSocket() && sock.uid === this.uid && (sock.mode & 0o777) === 0o660,
        'UNSAFE_AUDIT_SOCKET', 409);
      for (let ancestor = path.dirname(parent);;) {
        const info = lstatSync(ancestor);
        check(info.isDirectory() && info.uid === 0 && !(info.mode & 0o022), 'UNSAFE_AUDIT_SOCKET', 409);
        if (ancestor === path.dirname(ancestor)) break;
        ancestor = path.dirname(ancestor);
      }
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError('PROVIDER_PROTECTION_UNAVAILABLE', 503);
    }
  }

  async read(endpoint: string): Promise<Response> {
    this.assertCustody();
    return new Promise((resolve, reject) => {
      const req = request({ socketPath: this.file, path: endpoint, method: 'GET', agent: false,
        signal: AbortSignal.timeout(LIMITS.timeoutMs), headers: { Accept: 'application/json' } }, res => {
        const parts: Buffer[] = [];
        let length = 0;
        res.on('data', (part: Buffer) => {
          length += part.length;
          if (length > MAX_RESPONSE) {
            reject(new RequestError('PROVIDER_PROTECTION_LIMIT', 503));
            req.destroy();
          } else parts.push(part);
        });
        res.on('error', () => reject(new RequestError('PROVIDER_PROTECTION_UNAVAILABLE', 503)));
        res.on('end', () => {
          const status = res.statusCode ?? 503;
          if (status !== 200 && status !== 404) {
            reject(new RequestError('PROVIDER_PROTECTION_UNAVAILABLE', 503));
            return;
          }
          resolve(new Response(Buffer.concat(parts), { status }));
        });
      });
      req.on('error', () => reject(new RequestError('PROVIDER_PROTECTION_UNAVAILABLE', 503)));
      req.end();
    });
  }

  async assertScope(binding: OfficeBinding) {
    const response = await this.read('/scope');
    check(response.ok, 'PROVIDER_PROTECTION_UNAVAILABLE', 503);
    const scope = await response.json();
    check(scope?.version === 1 && scope.server === binding.server && scope.repository === binding.repository &&
      scope.repositoryId === binding.repositoryId && scope.mode === 'repository-metadata-only',
      'UNSAFE_PROVIDER_AUDITOR', 409);
  }
}
