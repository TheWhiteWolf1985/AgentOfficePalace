#!/usr/bin/env node
// Local operator intent only. No database access, HTTP, credentials or service restarts.
import{lstatSync,readFileSync,writeFileSync,renameSync,openSync,fsyncSync,closeSync,realpathSync,existsSync,unlinkSync}from'node:fs';
import path from'node:path';import{randomUUID}from'node:crypto';
const args=process.argv.slice(2),options={};
function require(ok,message){if(!ok)throw Error(message);}
for(let i=0;i<args.length;i+=2){require(['--configuration','--office','--request','--sequence','--key'].includes(args[i])&&typeof args[i+1]==='string'&&!Object.hasOwn(options,args[i]),'Usage: office-resume-delivery.mjs --configuration /private/configuration.json --office ID --request UUID --sequence N --key STABLE_KEY');options[args[i]]=args[i+1];}
function load(file){require(path.isAbsolute(file)&&realpathSync(file)===file,'Private absolute regular file required');const s=lstatSync(file);
  require(s.isFile()&&!s.isSymbolicLink()&&s.size<=262144&&(process.platform==='win32'||(s.mode&0o077)===0&&s.uid===process.getuid()),'Run as the configuration owner; private0600 regular file required');return JSON.parse(readFileSync(file,'utf8'));}
function save(file,value){require(realpathSync(path.dirname(file))===path.dirname(file),'No redirected parent directory');const tmp=file+'.'+randomUUID()+'.tmp';
  writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});const fd=openSync(tmp,'r+');try{fsyncSync(fd);}finally{closeSync(fd);}renameSync(tmp,file);
  if(process.platform!=='win32'){const fd=openSync(path.dirname(file),'r');try{fsyncSync(fd);}finally{closeSync(fd);}}}
let lock,lockFd;
try{
  require(Object.keys(options).length===5,'All five options are required');const file=options['--configuration'];load(file);
  lock=file+'.resume.lock';lockFd=openSync(lock,'wx',0o600);const config=load(file);
  require(config.version===1&&config.mode==='controlled'&&config.offices?.length===1,'Existing controlled documentation configuration required');
  const command={office:options['--office'],request:options['--request'],sequence:Number(options['--sequence']),key:options['--key']};
  require(config.offices[0].id===command.office&&config.offices[0].policy?.publication==='verified-git-target','Office must match the configured documentation binding');
  require(/^[\w-]{1,100}$/.test(command.office)&&/^[a-f0-9-]{36}$/.test(command.request)&&Number.isSafeInteger(command.sequence)&&command.sequence>=0&&/^[A-Za-z0-9_-]{1,100}$/.test(command.key),'Invalid command');
  const fresh=!config.deliveryResumesFile,target=config.deliveryResumesFile??path.join(path.dirname(file),'delivery-resumes.json');
  require(path.isAbsolute(target)&&target!==file&&path.dirname(target)===path.dirname(file),'Resume file must be a private sibling of configuration');
  const queue=existsSync(target)?load(target):{version:1,commands:[]};require(queue.version===1&&Array.isArray(queue.commands)&&queue.commands.length<=16,'Invalid existing queue');
  for(const c of queue.commands)require(c&&Object.keys(c).sort().join(',')==='key,office,request,sequence'&&typeof c.office==='string'&&/^[\w-]{1,100}$/.test(c.office)&&typeof c.request==='string'&&/^[a-f0-9-]{36}$/.test(c.request)&&Number.isSafeInteger(c.sequence)&&c.sequence>=0&&typeof c.key==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(c.key),'Invalid existing queue command');
  require(new Set(queue.commands.map(c=>c.office+'/'+c.request+'/'+c.key)).size===queue.commands.length,'Duplicate existing queue command');
  const old=queue.commands.find(c=>c.office===command.office&&c.request===command.request&&c.key===command.key);
  if(old)require(Object.keys(old).length===4&&['office','request','sequence','key'].every(k=>old[k]===command[k]),'IDEMPOTENCY_CONFLICT: retain the original command and key');
  else{require(queue.commands.length<16,'Queue full; retain history and reconcile before retiring the operator file');queue.commands.push(command);save(target,queue);}
  if(fresh){config.deliveryResumesFile=target;save(file,config);}
  console.log(JSON.stringify({queued:true,replay:!!old,restartRequired:fresh,request:command.request,key:command.key,note:'Intent queued, not delivery/completion. First activation requires graceful restart of this isolated instance only. Inspect chief notification and request status. Never remerge or republish.'}));
}catch(error){console.error(error.code==='EEXIST'?'Another operator command or stale lock exists; inspect the lock before retry.':error.message);process.exitCode=1;}
finally{if(lockFd!==undefined){closeSync(lockFd);unlinkSync(lock);}}
