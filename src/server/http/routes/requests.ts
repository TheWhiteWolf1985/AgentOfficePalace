import type { Route } from '../router.js';
import { readBody,sameOrigin,isSecure,send } from '../util.js';
import { OPERATIONS,LIMITS,CriteriaError,RequestError,check,object,fields,type Operation } from '../../requests/contract.js';
import { redact } from '../../requests/http.js';

/** Named browser account explicitly provisioned with requester scopes. Shared password is insufficient. */
export const requestsRoute:Route={path:'/api/requests/command',auth:'session',method:'POST',async handle(ctx,{req,res,session}) {
  try {
    check(session.account&&ctx.accounts.get(session.account.id),'UNAUTHORIZED',401);
    check(sameOrigin(req,ctx.cfg)&&new URL(req.headers.origin!).protocol===(isSecure(req,ctx.cfg)?'https:':'http:'),'INVALID_ORIGIN',403);
    check(ctx.requestServices,'REQUESTS_UNAVAILABLE',503);
    check(req.headers['content-type']==='application/json'&&!req.headers['content-encoding'],'INVALID_CONTENT_TYPE',415);
    const body=object(JSON.parse(await readBody(req,65536)));fields(body,['operation','arguments']);
    check(OPERATIONS.includes(body.operation as Operation),'OPERATION_UNSUPPORTED',404);
    const account=session.account.id;
    const result=redact(await ctx.requestServices.service.browser(body.operation as Operation,body.arguments??{},account,
      ()=>!!ctx.accounts.get(account)&&ctx.auth.fromRequest(req)?.account?.id===account));
    check(Buffer.byteLength(JSON.stringify(result))<=LIMITS.responseBytes,'RESPONSE_LIMIT',503);send(res,200,result);
  }catch(error){send(res,error instanceof RequestError?error.status:503,{error:error instanceof RequestError?error.code:'REQUESTS_UNAVAILABLE',...(error instanceof CriteriaError?{issues:error.issues}:{})});}
}};
