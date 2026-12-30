// CodeKit entry shell (<8KiB): right split-pane, single-active lease, chat quote/ref bridges.
window.__ModuleLoader__.load({id:'@lumiacgn/dsh-codekit',factory(require){
const React=require('react'),h=React.createElement,TAB_ID='@lumiacgn/dsh-codekit',NS='codekit'
const DICTS={
zh:{panel:'代码工作台',guideDesc:'轻量代码编辑、快速定位、搜索替换、Git Blame/历史、终端与文本转换',loadingPanel:'正在加载 CodeKit…',loadPanelError:'无法加载 CodeKit：{message}',retry:'重试',noSession:'当前没有活动对话'},
en:{panel:'Code Workbench',guideDesc:'Editor, quick open, search/replace, Git Blame/history, terminal & transforms',loadingPanel:'Loading CodeKit…',loadPanelError:'Failed to load: {message}',retry:'Retry',noSession:'No active conversation'},
}
const PRIMITIVES=(()=>{try{const m=require('@deepseek-ai/dsh-client-ui-primitives/client');return m&&typeof m==='object'?m:null}catch{return null}})()
const PanelIcon=({size=20}={})=>h('span',{style:{display:'inline-flex',alignItems:'center',justifyContent:'center',width:size,height:size}},h('svg',{width:size,height:size,viewBox:'0 0 16 16',fill:'none',stroke:'currentColor',strokeWidth:1.45,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},h('path',{d:'M5.4 4.8 2.2 8l3.2 3.2M10.6 4.8 13.8 8l-3.2 3.2M9.4 3.4 6.6 12.6'})))
function CodekitRightTab(p){
const loader=p.codekitLoader,coord=p.codekitCoordinator
const info=typeof p.useTabInfo==='function'?p.useTabInfo(v=>v):null
const sid=p.sessionId??info?.tab?.sessionId??null
const vis=info?.tab?.visible!==undefined?Boolean(info.tab.visible):true
const mid=React.useMemo(()=>coord.nextMountId(),[coord])
const snap=React.useSyncExternalStore(coord.subscribe,coord.getSnapshot)
const isOwner=snap.ownerMountId===mid&&vis
const[loaded,setLoaded]=React.useState(()=>loader.current())
const[err,setErr]=React.useState(null),[tryN,setTryN]=React.useState(0)
React.useEffect(()=>{coord.registerMount(mid,sid,vis)},[coord,mid,sid,vis])
React.useEffect(()=>()=>coord.unregisterMount(mid),[coord,mid])
React.useEffect(()=>{
if(!isOwner)return
if(loaded){loaded.controller.syncContext({visible:true,chatId:snap.activeChatId,workspacePath:snap.workspacePath});return}
let off=false;setErr(null)
loader.ensure().then(rt=>{if(off)return;setLoaded(rt);const c=coord.getSnapshot();if(c.ownerMountId===mid)rt.controller.syncContext({visible:true,chatId:c.activeChatId,workspacePath:c.workspacePath})}).catch(e=>{if(!off)setErr(e instanceof Error?e.message:String(e))})
return()=>{off=true}
},[coord,loader,isOwner,loaded,tryN,mid,snap.activeChatId,snap.workspacePath])
if(!isOwner)return null
if(loaded)return h(loaded.CodekitPanel,{codekit:loaded.controller,codekitLocale:loader.locale})
const box={display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:10,height:'100%',padding:20,fontSize:12,textAlign:'center'}
return err!==null?h('div',{style:box,role:'alert'},h('div',null,loader.t('loadPanelError',{message:err})),h('button',{type:'button',onClick:()=>setTryN(v=>v+1)},loader.t('retry'))):h('div',{style:box,role:'status'},loader.t('loadingPanel'))
}
return{inject:['slots','locale','sidebarRightTabs'],apply(ctx){
ctx.effect(()=>ctx.locale.register(NS,DICTS),'codekit:dict')
const shellT=ctx.locale.bind(NS)
let off=false,rt=null,pend=null,seq=0,sOff=null,bOff=null,bId=null
let snap={ownerMountId:null,activeChatId:null,workspacePath:null}
const mounts=new Map(),subs=new Set()
const svc=n=>{try{return typeof ctx.get==='function'?(ctx.get(n)??ctx[n]):ctx[n]}catch{return ctx[n]}}
const fgId=()=>{const k=svc('uiSession')?.adapter?.current?.getSnapshot?.()?.key;return typeof k==='string'&&k?k:null}
const wdOf=id=>{try{const w=id&&svc('sessions')?.binding?.(id)?.session?.workingDirectory?.();return typeof w==='string'&&w.trim()?w.trim():null}catch{return null}}
const watch=id=>{if(bId===id)return;bOff?.();bOff=null;bId=id;const s=id&&svc('sessions')?.binding?.(id)?.session;if(typeof s?.subscribe==='function')bOff=s.subscribe(sync)}
const sync=()=>{
if(off)return
const fg=fgId();let own=null
for(const e of mounts.values()){if(!e.visible)continue;if(fg){if(e.sessionId===fg){own=e;break}if(!e.sessionId&&!own)own=e}else if(!own)own=e}
const cid=own?(own.sessionId??fg):fg,wd=own?wdOf(cid):null
watch(own?cid:null)
const oid=own?own.mountId:null
if(snap.ownerMountId===oid&&snap.activeChatId===cid&&snap.workspacePath===wd)return
snap={ownerMountId:oid,activeChatId:cid,workspacePath:wd}
rt?.controller.syncContext({visible:oid!==null,chatId:cid,workspacePath:wd})
for(const fn of[...subs])fn()
}
const cur=svc('uiSession')?.adapter?.current
if(typeof cur?.subscribe==='function')sOff=cur.subscribe(sync)
const notify=(t,ok)=>{try{const m=svc('contextMenus');if(typeof m?.notify==='function'){m.notify(t,ok);return true}}catch{}return false}
const inputOf=cid=>{const ss=svc('sessions'),b=cid&&ss?.binding?.(cid),inp=b&&svc('conversation')?.input?.for?.(b.ctx);return inp&&ss.binding(cid)===b?inp:null}
const insertChatReference=(cid,it)=>{if(!cid||!it?.ref)return false;try{const inp=inputOf(cid);if(!inp?.canInsertReferences?.()||!inp.addReferences([{source:'reference',ref:it.ref,label:it.label,appearance:it.appearance??'file',clipboardText:it.clipboardText??it.ref}]))return false;inp.focus?.();return true}catch{return false}}
const insertChatText=(cid,text,summary)=>{if(!cid||!text)return false;try{const inp=inputOf(cid);if(!inp||typeof inp.insertQuote!=='function'||!inp.insertQuote(text,summary))return false;inp.focus?.();return true}catch{return false}}
const coord={nextMountId:()=>++seq,activeSessionId:fgId,getSnapshot:()=>snap,subscribe:fn=>{subs.add(fn);return()=>subs.delete(fn)},registerMount(id,sid,vis){mounts.set(id,{mountId:id,sessionId:sid??null,visible:Boolean(vis)});sync()},unregisterMount(id){if(mounts.delete(id))sync()}}
const loader={locale:ctx.locale,t:(k,p)=>shellT(k,p),current:()=>rt,ensure(){
if(rt)return Promise.resolve(rt);if(pend)return pend
if(typeof require?.async!=='function')return Promise.reject(new Error('panel loader unavailable'))
return(pend=Promise.resolve().then(()=>require.async('./client.panel.js')).then(mod=>{
if(off)throw new Error('codekit disposed')
return(rt=mod.createPanelRuntime({React,primitives:PRIMITIVES,requireAsync:s=>require.async(s),locale:ctx.locale,notify,insertChatReference,insertChatText}))
}).catch(e=>{pend=null;throw e}))
}}
ctx.effect(()=>()=>{off=true;sOff?.();bOff?.();sOff=bOff=null;mounts.clear();subs.clear();rt?.dispose();rt=pend=null},'codekit:rt')
const regSc=sc=>sc.register({id:'codekit.open',label:()=>shellT('panel'),aliases:['codekit','code workbench','editor'],defaults:{'desktop:macos':{code:'Backslash',modifiers:['alt']},'desktop:windows':{code:'Backslash',modifiers:['alt']},'desktop:linux':{code:'Backslash',modifiers:['alt']},'web:macos':{code:'Backslash',modifiers:['primary','alt']},'web:windows':{code:'Backslash',modifiers:['primary','alt']},'web:linux':{code:'Backslash',modifiers:['primary','alt']}},regions:['page','editable','terminal'],modals:[],resolve:({target:el})=>{const sr=svc('sidebarRight'),t=sr?.commandTarget?.(el);return t?{status:'handled',run:()=>sr.openTabFromTarget('codekit',t)}:{status:'blocked',reason:shellT('noSession')}}})
if(typeof ctx.inject==='function')ctx.inject(['shortcuts'],s=>s.effect(()=>regSc(s.shortcuts),'codekit:sc'));else{const sc=svc('shortcuts');if(typeof sc?.register==='function')ctx.effect(()=>regSc(sc),'codekit:sc')}
ctx.effect(()=>ctx.sidebarRightTabs.register({id:TAB_ID,kind:'codekit',priority:'extension',keepMounted:false,title:()=>shellT('panel'),guide:[{id:'codekit',commandId:'codekit.open',order:5,title:()=>shellT('panel'),description:()=>shellT('guideDesc'),icon:PanelIcon}]}),'codekit:tab')
ctx.effect(()=>ctx.slots.inject('sidebar.right.pane.tab',()=>ctx.slots.register({name:'sidebar.right.pane.tab',key:TAB_ID,locale:NS,inject:()=>({codekitLoader:loader,codekitCoordinator:coord})},CodekitRightTab)),'codekit:body')
}}}})
