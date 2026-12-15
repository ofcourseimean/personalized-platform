use std::{io::{BufRead,BufReader,Read,Write},path::Path,process::{Child,ChildStdin,Command,Stdio},sync::{atomic::{AtomicU64,Ordering},mpsc::{self,Receiver}},time::{Instant,Duration}};
use serde_json::{Value,json};
use super::job::ProcessJob;
use super::forms::MAX_FORM_COMMAND;
pub struct Worker { child:Child,input:ChildStdin,output:Receiver<Result<Value,String>>,limits:mpsc::SyncSender<u64>,sequence:u64,_job:ProcessJob,pub login:bool,pub recording:bool }
impl Worker {
    pub fn start(directory:&Path,profile:&Path)->Result<Self,String>{
        let mut command=Command::new(directory.join("node.exe"));
        command.arg(directory.join("engine/main.mjs")).arg(profile).current_dir(directory).env_clear();
        for key in ["SystemRoot","WINDIR","TEMP","TMP","LOCALAPPDATA","APPDATA","USERPROFILE","PROGRAMFILES","PROGRAMFILES(X86)","COMSPEC"]{if let Some(value)=std::env::var_os(key){command.env(key,value);}}
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]{use std::os::windows::process::CommandExt;command.creation_flags(0x08000000);}
        let mut child=command.spawn().map_err(|_|"BROWSER_MANAGED_INSTALL:")?;
        let job=match ProcessJob::attach(&child){Ok(job)=>job,Err(error)=>{let _=child.kill();let _=child.wait();return Err(error)}};
        let input=child.stdin.take().ok_or("BROWSER_RUNTIME:")?;let stdout=child.stdout.take().ok_or("BROWSER_RUNTIME:")?;
        let (tx,output)=mpsc::sync_channel(2);
        let (limits,next_limit)=mpsc::sync_channel::<u64>(1);
        std::thread::spawn(move||{
            let mut reader=BufReader::new(stdout);
            while let Ok(limit)=next_limit.recv() {
                let mut bytes=Vec::new();
                let result=reader.by_ref().take(limit+1).read_until(b'\n',&mut bytes);
                if result.is_err()||bytes.is_empty(){break}
                let value=if bytes.len() as u64>limit||!bytes.ends_with(b"\n"){Err("BROWSER_RESULT:".into())}else{serde_json::from_slice(&bytes).map_err(|_|"BROWSER_RESULT:".into())};
                if tx.send(value).is_err(){break}
            }
        });
        Ok(Self{child,input,output,limits,sequence:0,_job:job,login:false,recording:false})
    }
    pub fn call(&mut self,mut command:Value,epoch:&AtomicU64,expected:u64)->Result<Value,String>{
        if epoch.load(Ordering::SeqCst)!=expected{return Err("BROWSER_CANCELLED:".into())}
        let form_commit=command["kind"]=="form"&&command["request"]["kind"]=="commit";
        let after_dispatch=|code:&str|if form_commit{"BROWSER_FORM_UNKNOWN:".into()}else{String::from(code)};
        self.sequence+=1;command["id"]=json!(self.sequence);
        let mut bytes=serde_json::to_vec(&command).map_err(|_|"BROWSER_ARGUMENT:")?;
        if bytes.len()>if form_commit{MAX_FORM_COMMAND}else{16384}{return Err("BROWSER_ARGUMENT:".into())}bytes.push(b'\n');
        let limit=if command["kind"]=="workflow" && command["request"]["kind"]=="visual_capture"{6*1024*1024}else if command["kind"]=="assignments"{2*1024*1024}else{131072};
        self.limits.send(limit).map_err(|_|"BROWSER_RUNTIME:")?;
        self.input.write_all(&bytes).and_then(|_|self.input.flush()).map_err(|_|after_dispatch("BROWSER_RUNTIME:"))?;
        drop(bytes);
        let deadline=Instant::now()+Duration::from_secs(40);
        loop {
            if epoch.load(Ordering::SeqCst)!=expected{return Err(after_dispatch("BROWSER_CANCELLED:"))}
            if Instant::now()>deadline{return Err(after_dispatch("BROWSER_TIMEOUT:"))}
            match self.output.recv_timeout(Duration::from_millis(50)) {
                Ok(result)=>{let value=result.map_err(|error|after_dispatch(&error))?;if value["id"].as_u64()!=Some(self.sequence){return Err(after_dispatch("BROWSER_RESULT:"))}if value["ok"]==true{return Ok(value["data"].clone())}let code=value["error"].as_str().unwrap_or("BROWSER_RUNTIME");return Err(match code {"BROWSER_BUSY"|"BROWSER_LOGIN_ACTIVE"|"BROWSER_MANAGED_LOGIN"|"BROWSER_STALE"|"BROWSER_ACTION_BLOCKED"|"BROWSER_ACTION_UNKNOWN"|"BROWSER_FORM_UNAVAILABLE"|"BROWSER_DOWNLOAD_FAILED"|"BROWSER_TAB_CHANGED"|"BROWSER_SITE_PERMISSION"|"BROWSER_PAGE_PENDING"|"BROWSER_PAGE_OPEN"|"BROWSER_ARGUMENT"=>format!("{code}:"),_=>after_dispatch("BROWSER_MANAGED_FAILED:")})},
                Err(mpsc::RecvTimeoutError::Timeout)=>continue,
                Err(_)=>return Err(after_dispatch("BROWSER_RUNTIME:")),
            }
        }
    }
}
impl Drop for Worker{fn drop(&mut self){self._job.stop();let _=self.child.kill();let _=self.child.wait();}}
