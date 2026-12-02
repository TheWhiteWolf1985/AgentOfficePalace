import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export function privateDirectory(dir: string) {
  mkdirSync(dir, { recursive:true, mode:0o700 });
  if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) throw Error('Directory di configurazione non valida');
}

export function recoveryCopy(file: string, bytes: Buffer) {
  try { writeFileSync(file, bytes, { flag:'wx', mode:0o600 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || lstatSync(file).isSymbolicLink() || !readFileSync(file).equals(bytes)) throw error;
  }
}

export function retireVerified(file: string, copy: string) {
  if (!existsSync(file)) return;
  if (lstatSync(file).isSymbolicLink() || !existsSync(copy) || lstatSync(copy).isSymbolicLink() || !readFileSync(copy).equals(readFileSync(file)))
    throw Error('JSON inatteso dopo la migrazione: originale conservato, verificare le copie di recupero');
  unlinkSync(file);
}

/** Replace a private JSON snapshot without exposing a partial write. */
export function atomicConfigurationFile(file: string,bytes: Buffer, temporaryId: string = randomUUID()) {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(temporaryId)) throw Error('Identificativo temporaneo non valido');
  if (existsSync(file) && (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile())) throw Error('File di configurazione non valido');
  const temp=file+'.'+temporaryId+'.tmp';
  let created=false;
  try {
    const fd=openSync(temp,'wx',0o600);
    created=true;
    try { writeFileSync(fd,bytes);fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temp,file);
    syncConfigurationDirectory(file);
  } finally { if (created && existsSync(temp)) unlinkSync(temp); }
}

function syncConfigurationDirectory(file:string) {
  if(process.platform==='win32')return;
  const fd=openSync(path.dirname(file),'r');try{fsyncSync(fd);}finally{closeSync(fd);}
}
export function removeConfigurationFile(file:string) {unlinkSync(file);syncConfigurationDirectory(file);}
