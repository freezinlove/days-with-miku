import { candidates, imageReply, pagePictures, type WebImages } from './web-images.js';
import type { Result } from './web-network.js';
import { htmlIssue, type Page } from './web-page.js';
import { webProblem } from './web-problem.js';
import type { Region, renderPage } from './web-render.js';

export type ViewRequest = {images:WebImages; view?:unknown; region?:Region; vision:boolean; failed?:Set<string>; dynamic?:boolean; extend?:string};

export function galleryPage(images:WebImages,url:string,offset:number,id?:unknown) {
  const text=images.page(url,offset,id);
  return text ? reply(url,'来源 '+url+'\n'+text) : reply(url,'图片列表已过期，请重新获取。',true);
}

function reply(url:string,text:string,error=false):Result {
  const row={url,title:'',content:error?'':text,error:error?text:null};
  return {isError:error,content:[{type:'text',text}],details:error?{error:text}:{},
    structuredContent:{responseId:null,urls:[row]}};
}

export async function webViews(request:ViewRequest,row:Page,url:URL,proxy:string|undefined,address:string|undefined,
    render:typeof renderPage,signal?:AbortSignal):Promise<Result> {
  const fail=(error:string)=>reply(url.href,error,true);
  if (row.status && (row.status<200 || row.status>=300)) return fail('HTTP '+row.status);
  if (row.mimeType && !/^(text\/html|application\/xhtml\+xml)\b/i.test(row.mimeType)) return fail('此链接不是 HTML 网页。');
  const issue=htmlIssue(row.content);
  if (issue==='需要登录' || issue==='站点验证页') return fail(issue);
  const {pictures,assets,dynamic}=pagePictures(row.content,url.href);
  const view=request.view==='screenshot'?'screenshot':'images';
  // A static cover does not mean the script-driven gallery is complete.
  let rendered=false;
  if (view==='screenshot' || request.dynamic || dynamic || issue==='脚本跳转页' || !pictures.length) {
    const doc=await render(url,proxy,address,signal,{view,assets,region:request.region}).catch(error=>{
      signal?.throwIfAborted();
      if (!request.dynamic && view==='images' && pictures.length) return {error:'unavailable',status:undefined} as const;
      throw error;
    });
    signal?.throwIfAborted();
    if ('error' in doc) {
      if (doc.error==='blocked') return fail('地址检查拦截');
      if (doc.error==='challenge') return fail('站点验证页');
      if (doc.error==='login') return fail('需要登录');
      if (request.dynamic) return fail(doc.status && doc.status>=400?'HTTP '+doc.status:webProblem(doc.error));
      if (doc.error!=='empty' && (view==='screenshot' || !pictures.length)) return fail(doc.status?'HTTP '+doc.status:webProblem(doc.error));
      if (view==='screenshot') return fail('网页未显示可用内容。');
    } else if (view==='screenshot') {
      if (!doc.screenshot) return fail('网页截图失败。');
      const r=request.region;
      const result=reply(url.href,(r?'局部截图 '+[r.x,r.y,r.width,r.height].join(','):'网页截图 1280×800')+' · '+url.href);
      result.content.push({type:'image',mimeType:'image/png',data:doc.screenshot});
      return imageReply(result,url.href,request.images,request.vision,r?'局部截图':'网页截图');
    } else {
      rendered=true;
      pictures.push(...doc.images || []);
    }
  }
  const found=candidates(url.href,pictures);
  return reply(url.href,'来源 '+url.href+'\n'+request.images.gallery(url.href,found,rendered,request.extend));
}
