import { lstatSync,readFileSync } from 'node:fs';
import path from 'node:path';
import { check,fields,object } from './contract.js';

export interface DeliveryResume {office:string;request:string;sequence:number;key:string}
/** Local operator capabilities. Deliberately not exposed through GUI/requester MCP. */
export function deliveryResumes(file:string):DeliveryResume[]{
  check(typeof file==='string'&&path.isAbsolute(file),'INVALID_DELIVERY_RESUME_FILE');const s=lstatSync(file);
  check(s.isFile()&&!s.isSymbolicLink()&&s.size<=32768&&(process.platform==='win32'||(s.mode&0o077)===0&&s.uid===process.getuid!()),'INVALID_DELIVERY_RESUME_FILE');
  const value=object(JSON.parse(readFileSync(file,'utf8')));fields(value,['version','commands']);
  check(value.version===1&&Array.isArray(value.commands)&&value.commands.length<=16,'INVALID_DELIVERY_RESUME_FILE');
  const commands=value.commands as DeliveryResume[];
  for(const item of commands){const c=object(item);fields(c,['office','request','sequence','key']);
    check(typeof c.office==='string'&&/^[\w-]{1,100}$/.test(c.office)&&typeof c.request==='string'&&/^[a-f0-9-]{36}$/.test(c.request)&&
      Number.isSafeInteger(c.sequence)&&(c.sequence as number)>=0&&typeof c.key==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(c.key),'INVALID_DELIVERY_RESUME_COMMAND');}
  check(new Set(commands.map(c=>c.office+'/'+c.request+'/'+c.key)).size===commands.length,'DUPLICATE_DELIVERY_RESUME_COMMAND');return commands;
}
export class DeliveryResumeQueue {
  private processed=new Set<string>();
  constructor(private execute:(command:DeliveryResume)=>Promise<unknown>){}
  async run(file:string){for(const command of deliveryResumes(file)){
    const key=JSON.stringify([command.office,command.request,command.sequence,command.key]);
    if(this.processed.has(key))continue;await this.execute(command);this.processed.add(key);
  }}
}
