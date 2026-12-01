import { OFFICE_PACKAGE_MAX_BYTES } from '../../../shared/office-package.js';
import { exportOfficePackage } from '../../office-package-export.js';
import { validateOfficePackage } from '../../office-package-format.js';
import { OfficePackageError } from '../../office-package-zip.js';
import type { Route } from '../router.js';
import { readBytes, sameOrigin, send } from '../util.js';

export const officePackagesRoute: Route = {
  path: ['/api/office-packages/export', '/api/office-packages/validate'], auth: 'session',
  async handle(ctx, { req, res, session, url, path }) {
    res.setHeader('Cache-Control', 'no-store');
    if (!ctx.meOf(session.account?.id).admin) return send(res, 403, { code: 'ADMIN_REQUIRED', error: 'Operazione riservata agli amministratori' });
    if (req.method !== 'POST') return send(res, 405, { error: 'Metodo non consentito' });
    if (!sameOrigin(req, ctx.cfg)) return send(res, 403, { error: 'Origine della richiesta non valida' });
    try {
      if (path.endsWith('/export')) {
        const id = url.searchParams.get('floor') ?? '';
        if (!/^[a-z0-9-]{1,40}$/.test(id)) return send(res, 400, { error: 'Identificativo ufficio non valido' });
        const floor = ctx.floors.get(id);
        if (!floor) return send(res, 404, { error: 'Ufficio non trovato' });
        const bytes = exportOfficePackage(ctx.cfg.dataDir, id, floor.workers.officeDefault);
        if (req.aborted || res.destroyed) return;
        res.writeHead(200, { 'content-type': 'application/zip', 'content-length': bytes.length,
          'content-disposition': `attachment; filename="office-${id}.zip"`, 'x-content-type-options': 'nosniff' });
        res.end(bytes); return;
      }
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/zip') return send(res, 415, { error: 'Caricare un archivio ZIP' });
      if (Number(req.headers['content-length'] ?? 0) > OFFICE_PACKAGE_MAX_BYTES) { req.resume(); return send(res, 413, { error: 'Pacchetto troppo grande (massimo 4 MiB)' }); }
      const bytes = await readBytes(req, OFFICE_PACKAGE_MAX_BYTES);
      if (req.aborted || res.destroyed) return;
      return send(res, 200, validateOfficePackage(bytes).report);
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      if (error instanceof OfficePackageError) return send(res, 400, { code: error.code, error: error.message });
      // Do not echo SQL, private paths or archive contents into the response or the journal.
      return send(res, 400, { code: 'PACKAGE_UNAVAILABLE', error: 'Operazione sul pacchetto non riuscita' });
    }
  },
};
