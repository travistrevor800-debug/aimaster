const agentTokenInput=document.getElementById("localAgentToken");
const agentStatus=document.getElementById("localAgentStatus");
const agentOutput=document.getElementById("localAgentOutput");
const agentRun=document.getElementById("localAgentRun");
let localAgentToken="";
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
 try{const data=await agentRequest("/health");agentMessage(`Connected · ${data.platform}/${data.arch} · ${data.cwd}`,true);agentRun.disabled=false;}
 catch(e){localAgentToken="";agentRun.disabled=true;agentMessage(e.message+" Make sure the agent is running in Termux.");}
});
document.getElementById("localAgentDisconnect")?.addEventListener("click",()=>{
 localAgentToken="";agentTokenInput.value="";agentRun.disabled=true;agentOutput.textContent="";agentMessage("Disconnected.");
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
