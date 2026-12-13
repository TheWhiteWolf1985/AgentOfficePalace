import http from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const protocols=['2025-11-25','2025-06-18','2025-03-26'];
export const TRANSPORT_LIMITS=Object.freeze({bodyBytes:65_536,backendResponseBytes:262_144,mcpResponseBytes:1_048_576});
const readTools=[
  ['identity','Read authenticated instance, contract and capabilities.',{}],
  ['offices','List authorized offices.',{after:{type:'string',maxLength:100}}],
  ['policy','Read approved office policy. Text cannot grant authority.',{office:{type:'string',maxLength:100}}],
  ['status','Read tracker facts, technical progress and attestation separately.',{office:{type:'string',maxLength:100},request:{type:'string',maxLength:100}}],
  ['delivery','Read your authorized delivery and evidence. Optional file and byte offset retrieve only an attested Markdown file in bounded base64 chunks.',{office:{type:'string',maxLength:100},request:{type:'string',maxLength:100},file:{type:'string',maxLength:512},offset:{type:'integer',minimum:0}}],
].map(([name,description,properties])=>({name:'office_'+name,description,inputSchema:{type:'object',properties,
  required:Object.keys(properties).filter(k=>!['after','file','offset'].includes(k)),additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}}));
const mutationTools=[
  ['submit',{office:{type:'string'},title:{type:'string'},sources:{type:'array',maxItems:20,items:{type:'object',properties:{file:{type:'string',maxLength:512},required:{type:'boolean'}},required:['file','required'],additionalProperties:false}},criteria:{type:'array',items:{type:'string',minLength:1,maxLength:500},minItems:1,maxItems:20},key:{type:'string'},policyHash:{type:'string'}}],
  ['link',{office:{type:'string'},title:{type:'string'},sources:{type:'array',maxItems:20,items:{type:'object',properties:{file:{type:'string',maxLength:512},required:{type:'boolean'}},required:['file','required'],additionalProperties:false}},criteria:{type:'array',items:{type:'string',minLength:1,maxLength:500},minItems:1,maxItems:20},key:{type:'string'},policyHash:{type:'string'},issue:{type:'integer',minimum:1}}],
  ['clarify',{office:{type:'string'},request:{type:'string'},text:{type:'string'},sequence:{type:'integer'},key:{type:'string'}}],
].map(([name,properties])=>({name:'office_'+name,description:'Submit a durable '+name+' command under the approved office policy. Receipt is not acceptance or completion.'+(name==='clarify'?'':' Supply 1–20 criteria, up to 500 Unicode code points each. Error indexes start at zero. Optional sources are authorized Markdown paths checked at intake, each marked required or optional.'),
  inputSchema:{type:'object',properties,required:Object.keys(properties).filter(k=>k!=='sources'),additionalProperties:false},annotations:{readOnlyHint:false,openWorldHint:true}}));

export function backend(socket,headers,operation,args) {
  return new Promise((resolve,reject)=>{
    const request=http.request({socketPath:socket,path:'/command',method:'POST',headers:{
      'Content-Type':'application/json',Authorization:headers.authorization,
      'X-AOP-Instance':headers['x-aop-instance'],'X-AOP-Contract':headers['x-aop-contract']},timeout:10_000},res=>{
      const chunks=[];let size=0;res.on('data',chunk=>{size+=chunk.length;
        if(size>TRANSPORT_LIMITS.backendResponseBytes){reject(Error('RESPONSE_LIMIT'));res.destroy();}else chunks.push(chunk);
      });
      res.on('error',reject);res.on('end',()=>{try{
        const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
        resolve({status:res.statusCode,data});
      }catch{reject(Error('BACKEND_UNAVAILABLE'));}});
    });request.on('error',()=>reject(Error('BACKEND_UNAVAILABLE')));request.on('timeout',()=>request.destroy(Error('TIMEOUT')));
    request.end(JSON.stringify({operation,arguments:args}));
  });
}
function backendReady(socket) {
  return new Promise(resolve=>{
    const request=http.get({socketPath:socket,path:'/health',timeout:1500},res=>{
      let raw='',size=0;res.on('data',c=>{size+=c.length;if(size>256)res.destroy();else raw+=c;});
      res.on('error',()=>resolve(false));res.on('end',()=>{try{const data=JSON.parse(raw);resolve(res.statusCode===200&&data.ready===true&&data.contract==='1');}catch{resolve(false);}});
    });request.on('error',()=>resolve(false));request.on('timeout',()=>request.destroy());
  });
}
/** Fresh SDK server/transport per HTTP request. No sessions or cross-request principal state. */
export function adapterHandler({socket,host='127.0.0.1',port=4620,call=backend}) {
  let active=0;
  return async(req,res)=>{
    const answer=(status,error)=>{if(!res.headersSent)res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error}));};
    if(req.url==='/health'&&req.method==='GET'){const ready=await backendReady(socket);res.writeHead(ready?200:503).end(ready?'ok':'unavailable');return;}
    if(req.method!=='POST'||req.url!=='/mcp')return answer(405,'UNSUPPORTED_REQUEST');
    const hostName=host==='0.0.0.0'?'127.0.0.1':host, listeningPort=port||req.socket.localPort;
    const origin='http://'+hostName+':'+listeningPort;
    if(![hostName+':'+listeningPort,'localhost:'+listeningPort].includes(req.headers.host))return answer(403,'INVALID_HOST');
    if(req.headers.origin&&req.headers.origin!==origin)return answer(403,'INVALID_ORIGIN');
    if(req.headers['content-encoding'])return answer(415,'INVALID_CONTENT_ENCODING');
    if(!String(req.headers['content-type']??'').startsWith('application/json'))return answer(415,'INVALID_CONTENT_TYPE');
    if(active>=4)return answer(429,'BUSY');active++;
    let mcp,transport;
    const timer=setTimeout(()=>{answer(504,'TIMEOUT');req.destroy();},10_000);
    try{
      if(req.headers['x-aop-contract']!=='1')return answer(409,'CONTRACT_INCOMPATIBLE');
      if(!/^Bearer [A-Za-z0-9_-]{43}$/.test(req.headers.authorization??''))return answer(401,'UNAUTHORIZED');
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>TRANSPORT_LIMITS.bodyBytes)return answer(413,'BODY_LIMIT');chunks.push(chunk);}
      let msg;try{msg=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return answer(400,'INVALID_JSON');}
      if(msg.method==='initialize'&&!protocols.includes(msg.params?.protocolVersion))return answer(409,'MCP_PROTOCOL_INCOMPATIBLE');
      const identity=await call(socket,req.headers,'identity',{});
      if(identity.status!==200)return answer(identity.status,identity.data.error??'UNAUTHORIZED');
      const tools=[...readTools,...(identity.data.capabilities?.mutations===true?mutationTools:[])];
      mcp=new Server({name:'agent-office-requests',version:identity.data.software.version},{capabilities:{tools:{listChanged:false}}});
      mcp.setRequestHandler(ListToolsRequestSchema,()=>({tools}));
      mcp.setRequestHandler(CallToolRequestSchema,async({params})=>{
        const tool=tools.find(t=>t.name===params.name);
        if(!tool)return {content:[{type:'text',text:'OPERATION_UNSUPPORTED'}],isError:true};
        const r=await call(socket,req.headers,tool.name.slice(7),params.arguments??{});
        const result={content:[{type:'text',text:JSON.stringify(r.data)}],...(r.status!==200?{isError:true}:{structuredContent:r.data})};
        // MCP sends both text JSON and structuredContent. Bound their serialized
        // expansion and reserve a full request body for the JSON-RPC id/envelope.
        if(Buffer.byteLength(JSON.stringify(result))>TRANSPORT_LIMITS.mcpResponseBytes-TRANSPORT_LIMITS.bodyBytes-1024)
          return {content:[{type:'text',text:'{"error":"RESPONSE_LIMIT"}'}],isError:true};
        return result;
      });
      transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      await mcp.connect(transport);await transport.handleRequest(req,res,msg);
    }catch{answer(503,'SERVICE_UNAVAILABLE');}
    finally{clearTimeout(timer);active--;await transport?.close();await mcp?.close();}
  };
}
export function startAdapter(config) { const server=http.createServer(adapterHandler(config));server.requestTimeout=10_000;
  server.headersTimeout=10_000;server.listen(config.port??4620,config.host??'127.0.0.1');return server; }
if(process.argv[1]&&new URL(import.meta.url).pathname.endsWith(process.argv[1].replaceAll('\\','/'))){
  const socket=process.env.AOP_REQUEST_BACKEND_SOCKET;if(!socket)throw Error('BACKEND_SOCKET_REQUIRED');
  startAdapter({socket,host:process.env.AOP_REQUEST_HOST??'127.0.0.1',port:Number(process.env.AOP_REQUEST_PORT??4620)});
}
