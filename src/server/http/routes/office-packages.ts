import { readImports } from '../../office-import-journal.js';
import { settings, saveSettings, settingsDigest } from '../../requests/validator-settings.js';
import { RequestError } from '../../requests/contract.js';
import { OFFICE_PACKAGE_MAX_BYTES } from '../../../shared/office-package.js';
import { exportOfficePackage } from '../../office-package-export.js';
import { validateOfficePackage } from '../../office-package-format.js';
import { OfficePackageError, packageCheck } from '../../office-package-zip.js';
import type { Route } from '../router.js';
import { readBody, readBytes, sameOrigin, send } from '../util.js';
import { officeImporter } from '../../office-package-import.js';

export const officePackagesRoute: Route = {
  path: ['/api/office-packages/validators', '/api/office-packages/export', '/api/office-packages/validate', '/api/office-packages/preview', '/api/office-packages/import',
    '/api/office-packages/operations', '/api/office-packages/cancel', '/api/office-packages/recover'], auth: 'session',
  async handle(ctx, { req, res, session, url, path }) {
    res.setHeader('Cache-Control', 'no-store');
    if (!ctx.meOf(session.account?.id).admin) return send(res, 403, { code: 'ADMIN_REQUIRED', error: 'Operazione riservata agli amministratori' });
    if (req.method !== 'POST') return send(res, 405, { error: 'Metodo non consentito' });
    if (!sameOrigin(req, ctx.cfg)) return send(res, 403, { error: 'Origine della richiesta non valida' });
    try {
      if(!path.endsWith('/export') && !path.endsWith('/validate')) {
        const jsonInput=path.endsWith('/import')||path.endsWith('/preview');
        if(req.headers['content-type']?.split(';')[0].trim()!=='application/json') return send(res,415,{error:'Dati JSON richiesti'});
        const limit=jsonInput?8*1024*1024:65536;
        if(Number(req.headers['content-length']??0)>limit){req.resume();return send(res,413,{error:'Richiesta troppo grande'});}
        const body=JSON.parse(await readBody(req,limit));
        if(req.aborted || res.destroyed) return;
        packageCheck(body && typeof body==='object' && !Array.isArray(body),'IMPORT_INVALID','Richiesta non valida');
        if(path.endsWith('/validators')){
          if(typeof body.office!=='string'||!ctx.floors.has(body.office))return send(res,404,{error:'Ufficio non disponibile'});
          try{
            if(Object.hasOwn(body,'value'))saveSettings(ctx.cfg.dataDir,body.office,body.value,body.expected);
            const value=settings(ctx.cfg.dataDir,body.office);
            const proposal=body.office.startsWith('import-')&&!value?readImports(ctx.cfg.dataDir).find(j=>j.floor.id===body.office&&j.state==='completed')?.definition.profile?.validators:undefined;
            return send(res,200,{value,proposal,expected:settingsDigest(value)});
          }catch(e){if(e instanceof RequestError)return send(res,409,{error:e.code});throw e;}
        }
        const importer=officeImporter(ctx);
        if(path.endsWith('/operations')) return send(res,200,body.settings===true?importer.importedSettings(body.id):body.id?importer.status(body.id):importer.list());
        if(path.endsWith('/cancel')) return send(res,200,importer.cancel(body.id));
        if(path.endsWith('/recover')) return send(res,202,importer.retry(body.id));
        packageCheck(Object.keys(body).every(k=>['id','packageBase64','options','confirmation'].includes(k))
          && typeof body.packageBase64==='string' && body.packageBase64.length<=Math.ceil(OFFICE_PACKAGE_MAX_BYTES/3)*4,'IMPORT_INVALID','Pacchetto non valido');
        const bytes=Buffer.from(body.packageBase64,'base64');
        packageCheck(bytes.toString('base64')===body.packageBase64,'IMPORT_INVALID','Codifica pacchetto non valida');
        if(path.endsWith('/preview')) return send(res,200,importer.preview(bytes,body.id,body.options));
        return send(res,202,importer.start(bytes,body.id,body.options,body.confirmation,session.account?.name??'admin'));
      }
      if (path.endsWith('/export')) {
        const id = url.searchParams.get('floor') ?? '';
        if (!/^[a-z0-9-]{1,40}$/.test(id)) return send(res, 400, { error: 'Identificativo ufficio non valido' });
        const floor = ctx.floors.get(id);
        if (!floor) return send(res, 404, { error: 'Ufficio non trovato' });
        const bytes = exportOfficePackage(ctx.cfg.dataDir, id, floor.workers.officeDefault,undefined,ctx.prompts.state().custom);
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
