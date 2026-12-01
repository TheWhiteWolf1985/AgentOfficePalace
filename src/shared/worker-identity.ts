export const cleanWorkerName = (name: string) => name.normalize('NFKC').trim().replace(/\s+/gu,' ');
export const workerNameKey = (name: string) => cleanWorkerName(name).toLowerCase();
