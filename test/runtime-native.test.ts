import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { videoTeam } from "../utils/visual-review";
import { DEFAULT_SETTINGS } from "../utils/reviewer";
import { connectRuntime, connectionId, runtimeTransport } from "../utils/runtime-native";
import { loadCompanionSettings } from "../utils/companion-settings";

const grant = "a".repeat(64);
const config = () => ({ kind: "acu-tapnow-companion", schema: 1, apiKey: "sk-native-isolated-fixture", settings: {
  llmBaseUrl: "https://acu.best/v1", llmProtocol: "responses", llmModel: "acu-auto"
} });
const storage = () => {
  const data: Record<string, any> = { teamRule: "preserve" };
  return { data, get: async () => ({ ...data }), set: async (value: Record<string, any>) => { Object.assign(data, value); } };
};
test("native connection removes legacy credentials and acknowledges only after readback", async () => {
  const local = storage();
  local.data.apiKey=config().apiKey;
  const runtime = { getManifest: () => ({version:"0.1.23"}), sendNativeMessage: async (host: string, msg: any) => {
    assert.equal(host,"com.acucompute.tapnow");
    if (msg.action === "pair") return {ok:true,grant,settings:config().settings};
    assert.equal(local.data.apiKey,"");assert.deepEqual(local.data.runtimeConnection.settings,config().settings);
    assert.equal(msg.action,"commit");assert.equal(msg.grant,grant);return {ok:true};
  }};
  await connectRuntime("companion",runtime,local);
  assert.equal(local.data.teamRule,"preserve");assert.equal(local.data.runtimePendingReceipt,null);
  const loaded = await loadCompanionSettings({local:{get:async defaults=>({...defaults,...local.data}),set:local.set},sync:{get:async defaults=>({...defaults,requiredTerms:["team"]}),set:async()=>{throw Error("managed config must not sync")}}});
  assert.equal(loaded.settings.llmBaseUrl,"https://acu.best/v1");assert.equal(loaded.apiKey,"");assert.equal(loaded.runtimeGrant,grant);assert.deepEqual(loaded.settings.requiredTerms,["team"]);
});
test("backup never accepts a credential and failed readback sends negative receipt", async () => {
  for(const edition of ["backup","companion"] as const){
    const local=storage();let failed=false;
    const runtime={getManifest:()=>({version:"0.1.23"}),sendNativeMessage:async(_host:string,msg:any)=>{
      if(msg.action==="connect")return {ok:true,grant,config:config()};
      if(msg.action==="pair")return {ok:true,grant,settings:config().settings};
      failed=msg.success===false && msg.action===(edition==="backup"?"ack":"reject");return {ok:true};
    }};
    if(edition==="companion")local.get=async()=>({});
    await assert.rejects(()=>connectRuntime(edition,runtime,local));assert.equal(failed,true);
    assert(!local.data.apiKey);
  }
});
test("lost receipt can retry without claiming another key; no waiting grant causes no writes",async()=>{
  const local=storage();local.data.runtimePendingReceipt={grant,version:"0.1.23"};local.data.runtimeConnection={settings:config().settings,managed:true,grant,version:"0.1.23"};let calls=0;
  await connectRuntime("companion",{getManifest:()=>({version:"0.1.23"}),sendNativeMessage:async(_host,msg:any)=>{calls++;assert.equal(msg.action,"commit");return {ok:true};}},local);
  assert.equal(calls,1);assert.equal(local.data.apiKey,undefined);
  const clean=storage();await assert.rejects(()=>connectRuntime("companion",{getManifest:()=>({version:"0.1.23"}),sendNativeMessage:async()=>({ok:false,error:"no grant"})},clean));
  assert.deepEqual(clean.data,{teamRule:"preserve"});
});

test("another connection page can confirm only existing valid local configuration",async()=>{
  const local=storage();local.data.runtimeConnection={version:"0.1.23",settings:config().settings,grant,managed:true};
  const runtime={getManifest:()=>({version:"0.1.23"}),sendNativeMessage:async()=>({ok:true,confirmed:true,grant,settings:config().settings})};
  await connectRuntime("companion",runtime,local);
  delete local.data.runtimeConnection.settings;
  await assert.rejects(()=>connectRuntime("companion",runtime,local));
});

test("automatic upgrade restore rejects a new grant from another account waiting on the old Runtime",async()=>{
  const local=storage();
  local.data.runtimeConnection={version:"0.1.38",settings:config().settings,grant,managed:true};
  let writes=0;
  const actions:string[]=[];
  const set=local.set;
  local.set=async value=>{writes++;await set(value);};
  const runtime={getManifest:()=>({version:"0.1.39"}),sendNativeMessage:async(_host:string,msg:any)=>{
    actions.push(msg.action);assert.equal(msg.grant,grant);return {ok:true,grant:"b".repeat(64),settings:config().settings};
  }};
  const expected = await connectionId(local.data);
  await assert.rejects(()=>connectRuntime("companion",runtime,local,false,expected),/账号或连接已改变/);
  assert.equal(writes,0);assert.deepEqual(actions,["restore"]);assert.equal(local.data.runtimeConnection.grant,grant);
  assert.equal(local.data.runtimeConnection.version,"0.1.38");assert.equal(local.data.runtimePendingReceipt,undefined);
});

test("binding changed while automatic restore is pending causes zero writes and rejects its late reply",async()=>{
  const local=storage();local.data.runtimeConnection={version:"0.1.38",settings:config().settings,grant,managed:true};
  const expected=await connectionId(local.data);let release!:(value:any)=>void,writes=0;
  const set=local.set;local.set=async value=>{writes++;await set(value);};
  const pending=new Promise(resolve=>{release=resolve;});
  const started=Promise.withResolvers<void>();
  const running=connectRuntime("companion",{getManifest:()=>({version:"0.1.39"}),sendNativeMessage:async()=>{started.resolve();return pending;}},local,false,expected);
  await started.promise;
  local.data.apiKey="manual-B";local.data.runtimeConnection=null;
  release({ok:true,confirmed:true,grant,settings:config().settings});
  await assert.rejects(()=>running,/账号或连接已改变/);
  assert.equal(writes,0);assert.equal(local.data.apiKey,"manual-B");
});

test("automatic restore refuses an absent or pending prior receipt without contacting Runtime",async()=>{
  for(const saved of [{},{runtimePendingReceipt:{grant,version:"0.1.38"}}]){
    const local=storage();Object.assign(local.data,saved);let calls=0;
    await assert.rejects(()=>connectRuntime("companion",{getManifest:()=>({version:"0.1.39"}),sendNativeMessage:async()=>{calls++;return {ok:true,grant,settings:config().settings};}},local,false),/没有可自动恢复/);
    assert.equal(calls,0);assert.deepEqual(local.data,{teamRule:"preserve",...saved});
  }
});

test("same-account automatic restore preserves the grant and updates only its local version",async()=>{
  const local=storage();local.data.runtimeConnection={version:"0.1.38",settings:config().settings,grant,managed:true};
  const actions:string[]=[];
  const accepted=await connectRuntime("companion",{getManifest:()=>({version:"0.1.39"}),sendNativeMessage:async(_host:string,msg:any)=>{
    actions.push(msg.action);return {ok:true,confirmed:true,grant,settings:config().settings};
  }},local,false);
  assert.equal(accepted,grant);assert.deepEqual(actions,["restore"]);assert.equal(local.data.runtimeConnection.grant,grant);
  assert.equal(local.data.runtimeConnection.version,"0.1.39");assert.equal(local.data.apiKey,undefined);
});

test("Chrome storage may reorder JSON keys without changing the saved configuration",async()=>{
  const local=storage();const get=local.get;
  local.get=async()=>{const value=await get();if(value.runtimeConnection){const s=value.runtimeConnection.settings;value.runtimeConnection={...value.runtimeConnection,settings:{llmModel:s.llmModel,llmProtocol:s.llmProtocol,llmBaseUrl:s.llmBaseUrl}}}return value};
  await connectRuntime("companion",{getManifest:()=>({version:"0.1.23"}),sendNativeMessage:async(_host,msg:any)=>msg.action==="pair"?{ok:true,grant,settings:config().settings}:{ok:msg.action==="commit"}},local);
});

test("lost acknowledgement resumes the original grant when Runtime still has a saving connection",async()=>{
 const local=storage();local.data.runtimePendingReceipt={grant,version:"0.1.30"};
 local.data.runtimeConnection={settings:config().settings,managed:true,grant,version:"0.1.30"};const messages:any[]=[];
 await connectRuntime("companion",{getManifest:()=>({version:"0.1.30"}),sendNativeMessage:async(_,msg:any)=>{
  messages.push(msg);
  if(messages.length===1)return {ok:false,error:"receipt not confirmed"};
  if(msg.action==="pair"){assert.equal(msg.grant,undefined);return {ok:true,grant,settings:config().settings};}
  return {ok:true};
 }},local);
 assert.deepEqual(messages.map(msg=>msg.action),["commit","pair","commit"]);
 assert.equal(local.data.runtimePendingReceipt,null);
});

test("a stale profile needs only a single explicit click and never accepts a legacy key",async()=>{
  const local=storage();local.data.runtimeConnection={grant:"b".repeat(64),version:"0.1.36",managed:true,settings:config().settings};
  const actions:string[]=[];
  const runtime={getManifest:()=>({version:"0.1.36"}),sendNativeMessage:async(_:string,msg:any)=>{
    actions.push(msg.action);
    if(msg.action==="restore")return {ok:false,error:"account changed"};
    if(msg.action==="pair")return {ok:true,grant,settings:config().settings};
    return {ok:msg.action==="commit"};
  }};
  await assert.rejects(connectRuntime("companion",runtime,local,false));
  await connectRuntime("companion",runtime,local,true);
  assert.deepEqual(actions,["restore","pair","commit"]);
  await assert.rejects(connectRuntime("companion",{...runtime,sendNativeMessage:async()=>({ok:true,grant,config:config()})},local));
  assert(!JSON.stringify(local.data).includes(config().apiKey));
});

test("saving a model preference explicitly updates the existing Runtime binding", async () => {
  const local = storage();
  const updatedGrant = "c".repeat(64);
  local.data.runtimeConnection = { managed: true, grant, version: "0.1.39", settings: config().settings };
  const actions: any[] = [];
  await connectRuntime("companion", {
    getManifest: () => ({ version: "0.1.39" }),
    sendNativeMessage: async (_host, message: any) => {
      actions.push(message);
      if (message.action === "pair") {
        assert.equal(message.grant, grant);
        assert.equal(message.model, "gpt-6.3-astra");
        return { ok: true, grant: updatedGrant, settings: { ...config().settings, llmModel: "gpt-6.3-astra" } };
      }
      assert.equal(message.action, "commit");
      return { ok: true };
    }
  }, local, true, undefined, "gpt-6.3-astra");
  assert.deepEqual(actions.map(message => message.action), ["pair", "commit"]);
  assert.equal(local.data.runtimeConnection.settings.llmModel, "gpt-6.3-astra");
  assert.equal(local.data.runtimeConnection.grant, updatedGrant);
});

test("model selection is not committed when an older Runtime ignores the requested model", async () => {
  const local = storage();
  local.data.runtimeConnection = { managed: true, grant, version: "0.1.40", settings: config().settings };
  const actions: any[] = [];
  await assert.rejects(() => connectRuntime("companion", {
    getManifest: () => ({ version: "0.1.40" }),
    sendNativeMessage: async (_host, message: any) => {
      actions.push(message);
      if (message.action === "pair") return { ok: true, grant: "b".repeat(64), settings: config().settings };
      assert.equal(message.action, "reject");
      return { ok: true };
    }
  }, local, true, undefined, "gpt-6.3-astra"), /未应用所选模型/);
  assert.deepEqual(actions.map(message => message.action), ["pair", "reject"]);
  assert.equal(local.data.runtimeConnection.grant, grant);
  assert.equal(local.data.runtimeConnection.settings.llmModel, "acu-auto");
  assert.equal(local.data.runtimePendingReceipt, undefined);
});

test("managed review never forwards caller credentials, provider host or arbitrary headers",async()=>{
  const messages:any[]=[];
  const {fetchImpl}=runtimeTransport({getManifest:()=>({version:"0.1.36"}),sendNativeMessage:async(_,msg)=>{
    messages.push(msg);return {ok:true,result:{status:200,body:"{}"}};
  }},grant,"https://acu.best/v1");
  await fetchImpl("https://acu.best/v1/responses",{body:"{}",headers:{Authorization:"forbidden",Cookie:"forbidden"}});
  assert.equal(messages[0].call.path,"/responses");assert(!JSON.stringify(messages).includes("forbidden"));
  await assert.rejects(fetchImpl("https://example.com/v1/responses"));assert.equal(messages.length,1);
});

test("managed fetch stops waiting on abort and ignores late replies", async () => {
  const pending = Promise.withResolvers<unknown>();
  const base = "https://acu.best/v1";
  let calls = 0;
  const { fetchImpl } = runtimeTransport({ getManifest: () => ({ version: "0.1.36" }),
    sendNativeMessage: async () => ++calls === 1 ? pending.promise : { ok: true, result: { status: 200, body: "next" } }
  }, grant, base);
  const controller = new AbortController();
  const signal = controller.signal;
  const waiting = fetchImpl(`${base}/private-acu/creative-assist`, { signal });
  const reason = new DOMException("deadline", "TimeoutError");
  controller.abort(reason);
  const outcome = await Promise.race([waiting.catch(error => error), new Promise(resolve => setImmediate(() => resolve("still waiting")))]);
  assert.equal(outcome, reason);
  assert.equal(getEventListeners(signal, "abort").length, 0);
  await assert.rejects(fetchImpl(`${base}/responses`, { signal }), error => error === reason);
  assert.equal(calls, 1);
  pending.reject(new Error("late native failure"));
  const next = new AbortController();
  assert.equal(await (await fetchImpl(`${base}/responses`, { signal: next.signal })).text(), "next");
  assert.equal(getEventListeners(next.signal, "abort").length, 0);
  await new Promise(resolve => setImmediate(resolve));
});

test("managed capability timeout falls back even if native messaging never answers", async t => {
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const { fetchImpl } = runtimeTransport({ getManifest: () => ({ version: "0.1.36" }),
    sendNativeMessage: () => new Promise(() => {}) }, grant, "https://acu.best/v1");
  let notice = "";
  const check = videoTeam({ ...DEFAULT_SETTINGS, enabled:true, llmEnabled:true, llmBaseUrl:"https://acu.best/v1" }, grant,
    reason => { notice = reason; }, true, fetchImpl);
  assert.equal(timeout.mock.calls[0].arguments[0], 20_000);
  controller.abort(new DOMException("deadline", "TimeoutError"));
  assert.equal(await Promise.race([check, new Promise(resolve => setImmediate(() => resolve("still waiting")))]), null);
  assert.match(notice, /核验超时/);
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});
