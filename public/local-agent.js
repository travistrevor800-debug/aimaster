const agentTokenInput=document.getElementById("localAgentToken");
const agentStatus=document.getElementById("localAgentStatus");
const agentOutput=document.getElementById("localAgentOutput");
const agentRun=document.getElementById("localAgentRun");
let localAgentToken="";
const agentAsk=document.getElementById("localAgentAsk");
const agentChat=document.getElementById("localAgentChat");
const agentPrompt=document.getElementById("localAgentPrompt");
const approvalBox=document.getElementById("localAgentApproval");
let history=[],decide=null;
const LOCAL_AGENT="http://127.0.0.1:43177";
function agentMessage(message,ok=false){agentStatus.textContent=message;agentStatus.classList.toggle("ok",ok);}
async function agentRequest(path,body){
 const response=await fetch(LOCAL_AGENT+path,{method:body?"POST":"GET",headers:{"Authorization":`Bearer ${localAgentToken}`,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const data=await response.json().catch(()=>({}));
 if(!response.ok){const e=new Error(data.error||`Agent request failed (${response.status})`);e.status=response.status;e.approvalRequired=data.approvalRequired;throw e;}
 return data;
}
document.getElementById("localAgentConnect")?.addEventListener("click",async()=>{
 localAgentToken=agentTokenInput.value.trim();
 if(localAgentToken.length<32){agentMessage("Enter the local pairing token (at least 32 characters).");return;}
 agentMessage("Connecting to the local Android agent…");
 try{const data=await agentRequest("/health");agentMessage(`Connected · ${data.platform}/${data.arch} · ${data.cwd}`,true);agentRun.disabled=false;agentAsk.disabled=false;}
 catch(e){localAgentToken="";agentRun.disabled=true;agentAsk.disabled=true;agentMessage(e.message+" Make sure the agent is running in Termux.");}
});
document.getElementById("localAgentDisconnect")?.addEventListener("click",()=>{
 localAgentToken="";agentTokenInput.value="";agentRun.disabled=true;agentAsk.disabled=true;history=[];agentChat.textContent="";decide?.(false);agentOutput.textContent="";agentMessage("Disconnected.");
});
agentRun?.addEventListener("click",async()=>{
 const command=document.getElementById("localAgentCommand").value.trim();
 const argsText=document.getElementById("localAgentArgs").value;
 const args=argsText.split("\n").map(s=>s.trim()).filter(Boolean);
 if(!command){agentMessage("Enter a command first.");return;}
 agentRun.disabled=true;agentOutput.textContent="Running…";
 try{
  let data;
  try{data=await agentRequest("/run",{command,args});}
  catch(e){
   if(!e.approvalRequired)throw e;
   const approved=window.confirm(`BUTCHERAI is requesting approval to run: ${command} ${args.join(" ")}\n\nOnly approve if you understand the command and trust its effect.`);
   if(!approved){agentOutput.textContent="Cancelled by user.";return;}
   data=await agentRequest("/run",{command,args,approved:true});
  }
  agentOutput.textContent=[data.stdout||"",data.stderr?("STDERR:\n"+data.stderr):"",`Exit code: ${data.code??"—"}`].filter(Boolean).join("\n\n");
  agentMessage(data.ok?"Command completed.":"Command returned an error.",data.ok);
 }catch(e){agentOutput.textContent=e.message;agentMessage(e.message);}
 finally{agentRun.disabled=!localAgentToken;}
});

function say(text){agentChat.textContent+=text+"\n\n";}
function askApproval(text){
 document.getElementById("localAgentAction").textContent=text;approvalBox.classList.remove("hidden");
 return new Promise(resolve=>{decide=yes=>{decide=null;approvalBox.classList.add("hidden");resolve(yes);};});
}
document.getElementById("localAgentApprove")?.addEventListener("click",()=>decide?.(true));
document.getElementById("localAgentDeny")?.addEventListener("click",()=>decide?.(false));
function describe(name,a){
 if(name==="run_command")return `Run in ${a.where}:\n${a.command}`;
 if(name==="write_file")return `Write ${a.path}:\n${a.content}`;
 return `${name}: ${a.path??JSON.stringify(a)}`;
}
agentAsk?.addEventListener("click",async()=>{
 const prompt=agentPrompt.value.trim();
 if(!prompt)return;
 agentAsk.disabled=true;agentPrompt.value="";say("You: "+prompt);
 const start=history.length;history.push({role:"user",content:prompt});
 try{
  for(let i=0;i<15;i++){
   agentMessage("Thinking…",true);
   const {message}=await agentRequest("/step",{messages:history});
   if(!localAgentToken)return;
   history.push(message);
   if(message.content)say("AI: "+message.content);
   if(!message.tool_calls?.length)break;
   for(const call of message.tool_calls){
    let result;
    try{
     const name=call.function.name,args=JSON.parse(call.function.arguments);
     if(await askApproval(describe(name,args))){
      agentMessage("Working…",true);
      result=(await agentRequest("/tool",{name,args,approved:true})).result;
     }else result="User refused.";
    }catch(e){result="Error: "+e.message;}
    say(result);
    history.push({role:"tool",tool_call_id:call.id,content:result});
   }
  }
  agentMessage("Done.",true);
 }catch(e){history.length=start;agentMessage(e.message);}
 finally{agentAsk.disabled=!localAgentToken;}
});
