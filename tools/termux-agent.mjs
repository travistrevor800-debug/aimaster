import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";

const HOST="127.0.0.1", PORT=43177;
const TOKEN=process.env.BUTCHERAI_AGENT_TOKEN || "";
const APP_ORIGIN=process.env.BUTCHERAI_APP_ORIGIN || "https://aimaster-pink.vercel.app";
if (Buffer.byteLength(TOKEN)<32) {
  console.error("Set BUTCHERAI_AGENT_TOKEN to a random secret of at least 32 characters.");
  process.exit(1);
}
const ALLOWED = new Set(["pwd","whoami","id","uname","date","ls","cat","head","tail","grep","find","git","node","npm","npx","python","python3","pip","pip3","nmap","ip","ss","ps","df","du","free","termux-info","pkg","apt","apt-get","proot-distro","nh","nethunter"]);
const SENSITIVE = new Set(["git","node","npm","npx","python","python3","pip","pip3","nmap","pkg","apt","apt-get","proot-distro","nh","nethunter"]);
const BLOCKED = /(^|[;&|\n])\s*(sudo\s+)?(rm\s+-rf\s+\/|mkfs|dd\s+if=|shutdown|reboot|passwd|useradd|userdel|iptables|nft|curl\s+.*\|\s*(sh|bash)|wget\s+.*\|\s*(sh|bash))/i;
const corsHeaders = { "Access-Control-Allow-Origin": APP_ORIGIN, "Access-Control-Allow-Methods":"GET,POST,OPTIONS", "Access-Control-Allow-Headers":"Content-Type,Authorization", "Vary":"Origin" };
function send(res,status,data){res.writeHead(status,{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...corsHeaders});res.end(JSON.stringify(data));}
function valid(req){return req.headers.origin===APP_ORIGIN && req.headers.authorization===`Bearer ${TOKEN}`;}
function readBody(req){return new Promise((resolve,reject)=>{let s="";req.on("data",b=>{s+=b;if(s.length>20000){reject(new Error("Request too large"));req.destroy();}});req.on("end",()=>{try{resolve(JSON.parse(s||"{}"));}catch{reject(new Error("Invalid JSON"));}});});}
function run(command,args){return new Promise(resolve=>{const child=spawn(command,args,{cwd:process.env.BUTCHERAI_WORKDIR||os.homedir(),shell:false,env:process.env,timeout:60000});let stdout="",stderr="";child.stdout.on("data",b=>stdout+=b.toString());child.stderr.on("data",b=>stderr+=b.toString());child.on("error",e=>resolve({ok:false,error:e.message}));child.on("close",(code,signal)=>resolve({ok:code===0,code,signal,stdout:stdout.slice(0,12000),stderr:stderr.slice(0,6000)}));});}
const server=http.createServer(async(req,res)=>{
 if(req.method==="OPTIONS"){res.writeHead(204,corsHeaders);return res.end();}
 if(req.url==="/health"&&req.method==="GET"){if(!valid(req))return send(res,401,{error:"Unauthorized"});return send(res,200,{ok:true,platform:process.platform,arch:process.arch,home:os.homedir(),cwd:process.env.BUTCHERAI_WORKDIR||os.homedir()});}
 if(req.url!=="/run"||req.method!=="POST")return send(res,404,{error:"Not found"});
 if(!valid(req))return send(res,401,{error:"Unauthorized"});
 try{
  const body=await readBody(req),command=String(body.command||""),args=Array.isArray(body.args)?body.args.map(String):[];
  if(!ALLOWED.has(command))return send(res,403,{error:"Command is not on the local agent allowlist."});
  if(args.length>40||args.some(a=>a.length>2000||a.includes("\0")))return send(res,400,{error:"Invalid arguments."});
  const joined=[command,...args].join(" ");
  if(BLOCKED.test(joined))return send(res,403,{error:"This command pattern is blocked by the local safety policy."});
  if(SENSITIVE.has(command)&&body.approved!==true)return send(res,428,{approvalRequired:true,error:"This command requires explicit approval in BUTCHERAI."});
  return send(res,200,await run(command,args));
 }catch(e){return send(res,400,{error:e.message});}
});
server.listen(PORT,HOST,()=>console.log(`BUTCHERAI local agent listening on http://${HOST}:${PORT}`));
