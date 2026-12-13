import http from 'node:http';
import { chmodSync, existsSync } from 'node:fs';
import { LIMITS, OPERATIONS, CriteriaError, RequestError, check, fields, object, type Operation } from './contract.js';
import type { OfficeRequests } from './service.js';

export function redact(value: unknown, token = ''): unknown {
  if(typeof value==='string')return (token?value.split(token).join('[redacted]'):value)
    .replace(/(?:Bearer|token)\s+[A-Za-z0-9._-]{16,}/gi,'[redacted]')
    .replace(/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ya29\.[A-Za-z0-9_-]+|sk-(?:proj-|svcacct-)[A-Za-z0-9_-]+)/g,'[redacted]');
  if(Array.isArray(value))return value.map(v=>redact(v,token));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,redact(v,token)]));
  return value;
}
/** Private backend listener. Gateway is a transport, never an authority. */
export function requestHandler(service: OfficeRequests): http.RequestListener {
  return async(req,res)=>{
    if(req.method==='GET'&&req.url==='/health') {
      res.writeHead(service.healthy()?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ready:service.healthy(),contract:'1'}));return;
    }
    const controller=new AbortController();let token='';
    const timer=setTimeout(()=>{controller.abort();if(!res.headersSent)res.writeHead(504,{'Content-Type':'application/json'}).end('{"error":"TIMEOUT"}');},LIMITS.timeoutMs);
    res.once('close',()=>controller.abort());
    const send=(status:number,value:unknown)=>{
      if(res.writableEnded||controller.signal.aborted)return;
      const body=JSON.stringify(redact(value,token));check(Buffer.byteLength(body)<=LIMITS.responseBytes,'RESPONSE_LIMIT',503);
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(body);
    };
    try {
      check(req.method==='POST'&&req.url==='/command','NOT_FOUND',404);
      check(req.headers['content-type']==='application/json','INVALID_CONTENT_TYPE',415);
      check(!req.headers['content-encoding'],'INVALID_CONTENT_ENCODING',415);
      check(typeof req.headers.authorization==='string'&&req.headers.authorization.startsWith('Bearer '),'UNAUTHORIZED',401);
      token=req.headers.authorization.slice(7);
      const chunks:Buffer[]=[];let size=0;
      for await(const chunk of req){size+=chunk.length;check(size<=LIMITS.bodyBytes,'BODY_LIMIT',413);chunks.push(chunk);}
      let value:Record<string,unknown>;try{value=object(JSON.parse(Buffer.concat(chunks).toString('utf8')));}catch{throw new RequestError('INVALID_JSON');}
      fields(value,['operation','arguments']);check(OPERATIONS.includes(value.operation as Operation),'OPERATION_UNSUPPORTED',404);
      const result=await service.call(value.operation as Operation,value.arguments??{}, {token,instance:String(req.headers['x-aop-instance']??''),
        contract:String(req.headers['x-aop-contract']??''),signal:controller.signal});send(200,result);
    } catch(e) { if(!res.headersSent)send(e instanceof RequestError?e.status:503,{error:e instanceof RequestError?e.code:'SERVICE_UNAVAILABLE',...(e instanceof CriteriaError?{issues:e.issues}:{})}); }
    finally{clearTimeout(timer);}
  };
}
export async function listenRequests(service:OfficeRequests,socket:string) {
  check(!existsSync(socket),'SOCKET_ALREADY_EXISTS',409);
  const server=http.createServer(requestHandler(service));server.requestTimeout=LIMITS.timeoutMs;server.headersTimeout=LIMITS.timeoutMs;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(socket,resolve);});
  if(process.platform!=='win32')chmodSync(socket,0o666); // Host parent private; dedicated mount contains only this socket.
  return server;
}
