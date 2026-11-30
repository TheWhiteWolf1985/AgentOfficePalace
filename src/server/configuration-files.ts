import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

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
