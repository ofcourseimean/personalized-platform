mod assignments;
mod assets;
mod attachment;
mod creator_activity;
pub(crate) mod forms;
mod job;
mod worker;
pub(crate) mod visual;
pub(crate) mod workflow;
mod policy;
pub(crate) mod recording;
#[cfg(test)]mod integration_tests;
use std::{sync::{Arc,Mutex,atomic::{AtomicU64,Ordering}}, time::Instant};
use serde_json::{Value,json};
use tauri::{AppHandle,State,WebviewWindow};
use crate::browser_protocol::{state::Request,result};
use worker::Worker;

#[derive(Default)]pub struct ManagedBrowserRuntime {inner:Arc<Runtime>}
#[derive(Default)]struct Runtime{config:Mutex<policy::Config>,worker:Mutex<Option<Worker>>,epoch:AtomicU64,attachments:Mutex<Vec<attachment::Receipt>>,visual:visual::Frames}
fn main_only(window:&WebviewWindow)->Result<(),String>{if window.label()=="main"{Ok(())}else{Err("BROWSER_WINDOW:".into())}}
pub fn cancel_all(runtime:&ManagedBrowserRuntime){
    runtime.inner.epoch.fetch_add(1,Ordering::SeqCst);
    runtime.inner.visual.clear();
    if let Ok(mut receipts) = runtime.inner.attachments.try_lock() { receipts.clear(); }
    if let Ok(mut worker)=runtime.inner.worker.try_lock(){*worker=None;}
}
fn status(runtime:&Runtime)->Result<Value,String>{
    let config=runtime.config.lock().map_err(|_|"BROWSER_STATE:")?;
    let mode=runtime.worker.try_lock().ok().and_then(|worker|worker.as_ref().map(|worker|if worker.recording{"recording"}else if worker.login{"login"}else{"background"})).unwrap_or("background");
    Ok(json!({"enabled":config.enabled,"paired":config.enabled,"online":config.enabled,"sites":config.sites,"browserSites":config.sites,"epoch":runtime.epoch.load(Ordering::SeqCst),"mode":mode,"backend":"managed"}))
}
#[tauri::command]
pub fn managed_browser_status(window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>)->Result<Value,String>{main_only(&window)?;status(&runtime.inner)}
#[tauri::command]
pub fn managed_browser_configure(window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>,enabled:bool,sites:Vec<String>,interaction_sites:Vec<String>,cached_login_sites:Option<Vec<String>>,identity_sites:Option<Vec<String>>)->Result<Value,String>{
    main_only(&window)?;
    let next=policy::Config::new(enabled,sites,interaction_sites)?.with_logins(cached_login_sites.unwrap_or_default())?
        .with_identities(identity_sites.unwrap_or_default())?;
    {let mut config=runtime.inner.config.lock().map_err(|_|"BROWSER_STATE:")?;if *config!=next{*config=next;cancel_all(&runtime);}}
    status(&runtime.inner)
}
#[tauri::command]
pub fn managed_browser_cancel(window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>)->Result<(),String>{main_only(&window)?;cancel_all(&runtime);Ok(())}
#[tauri::command]
pub async fn managed_browser_clear_session(app:AppHandle,window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>,confirmed:bool)->Result<(),String>{
    main_only(&window)?;if !confirmed{return Err("BROWSER_ARGUMENT:".into())}cancel_all(&runtime);let runtime=runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move||{
        let mut worker=runtime.worker.lock().map_err(|_|"BROWSER_STATE:")?;*worker=None;
        let path=assets::root(&app)?.join("profile");
        if let Ok(metadata)=std::fs::symlink_metadata(&path){
            if !metadata.is_dir()||metadata.file_type().is_symlink(){return Err("BROWSER_RUNTIME_INTEGRITY:".into())}
            std::fs::remove_dir_all(&path).map_err(|_|"BROWSER_STATE:".to_string())?;
        }Ok(())
    }).await.map_err(|_|"BROWSER_RUNTIME:".to_string())?
}
fn execute(app:&AppHandle,runtime:&Runtime,expected:u64,command:Value)->Result<Value,String>{
    let config=runtime.config.lock().map_err(|_|"BROWSER_STATE:")?.clone();
    if !config.enabled{return Err("BROWSER_DISABLED:".into())}
    if runtime.epoch.load(Ordering::SeqCst)!=expected{return Err("BROWSER_CANCELLED:".into())}
    let mut slot=runtime.worker.try_lock().map_err(|_|"BROWSER_BUSY:")?;
    let result=(||{
        if slot.is_none(){
            let root=assets::root(app)?;let directory=assets::prepare(&root)?;let profile=root.join("profile");
            std::fs::create_dir_all(&profile).map_err(|_|"BROWSER_STATE:")?;
            if std::fs::symlink_metadata(&profile).map_err(|_|"BROWSER_STATE:")?.file_type().is_symlink(){return Err("BROWSER_RUNTIME_INTEGRITY:".into())}
            let mut worker=Worker::start(&directory,&profile)?;
            worker.call(json!({"kind":"configure","sites":config.sites,"interactions":config.interactions,"logins":config.logins,"identities":config.identities}),&runtime.epoch,expected)?;
            *slot=Some(worker);
        }
        let worker=slot.as_mut().ok_or("BROWSER_STATE:")?;
        // Any new browser command supersedes the previous screenshot.
        runtime.visual.before(&command, expected)?;
        let output=worker.call(command.clone(),&runtime.epoch,expected)?;
        if command["kind"]=="workflow" && command["request"]["kind"]=="visual_capture" {
            runtime.visual.remember(&command["request"],&output,expected)?;
        }
        if command["kind"]=="login"{worker.login=true;}else if command["kind"]=="finish"||command["kind"]=="request"{worker.login=false;}
        if command["kind"]=="record"{worker.recording=!output.is_null();}
        if runtime.epoch.load(Ordering::SeqCst)!=expected{
            runtime.visual.clear();
            return Err(if command["kind"]=="form"&&command["request"]["kind"]=="commit"{"BROWSER_FORM_UNKNOWN:"}else{"BROWSER_CANCELLED:"}.into())
        }Ok(output)
    })();
    // Broken/cancelled workers cannot leave stale output or browser instances.
    if result.as_ref().is_err_and(|error:&String|!["BROWSER_BUSY:","BROWSER_LOGIN_ACTIVE:","BROWSER_STALE:","BROWSER_ACTION_BLOCKED:","BROWSER_ACTION_UNKNOWN:","BROWSER_FORM_UNAVAILABLE:","BROWSER_PAGE_PENDING:","BROWSER_TAB_CHANGED:","BROWSER_ARGUMENT:","BROWSER_SITE_PERMISSION:"].contains(&error.as_str())){*slot=None;}
    result
}
#[tauri::command]
pub async fn managed_browser_request(app:AppHandle,window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>,request:Request,expected_epoch:u64)->Result<Value,String>{
    main_only(&window)?;
    runtime.inner.config.lock().map_err(|_|"BROWSER_STATE:")?.check(&request)?;
    let runtime=runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move||{
        let data=execute(&app,&runtime,expected_epoch,json!({"kind":"request","request":request}))?;
        let mut result=result::validate(&request,data)?;
        if request.interaction.as_ref().is_some_and(|action|action.operation=="download"){
            if runtime.epoch.load(Ordering::SeqCst)!=expected_epoch{return Err("BROWSER_CANCELLED:".into())}
            let receipt = attachment::verify(&assets::root(&app)?, &mut result, expected_epoch)?;
            let mut receipts = runtime.attachments.lock().map_err(|_| "BROWSER_STATE:")?;
            receipts.retain(|item| item.epoch == expected_epoch && item.expires > Instant::now());
            if receipts.len() >= 6 { receipts.remove(0); }
            receipts.push(receipt);
        }
        Ok(result)
    }).await.map_err(|_|"BROWSER_RUNTIME:".to_string())?
}
#[tauri::command]
pub async fn managed_browser_deliver_attachment(window: WebviewWindow, runtime: State<'_,ManagedBrowserRuntime>, receipt_id: String, directory: String, computer_policy: crate::computer::ComputerPolicy) -> Result<Value,String> {
    main_only(&window)?;
    let runtime = runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let receipt = {
            let mut receipts = runtime.attachments.lock().map_err(|_| "BROWSER_STATE:")?;
            let position = receipts.iter().position(|item| item.id == receipt_id && item.expires > Instant::now()
                && item.epoch == runtime.epoch.load(Ordering::SeqCst)).ok_or("FILE_DELIVERY_RECEIPT_EXPIRED")?;
            receipts.swap_remove(position)
        };
        attachment::deliver(&receipt, &computer_policy, &directory, || {
            receipt.epoch == runtime.epoch.load(Ordering::SeqCst) && receipt.expires > Instant::now()
        })
    }).await.map_err(|_| "BROWSER_RUNTIME:".to_string())?
}
#[tauri::command]
pub async fn managed_browser_assignments(app:AppHandle,window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>,expected_epoch:u64)->Result<Value,String>{
    main_only(&window)?;
    {
        let config = runtime.inner.config.lock().map_err(|_|"BROWSER_STATE:")?;
        assignments::authorize(&config)?;
    }
    let runtime = runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = execute(&app, &runtime, expected_epoch, json!({"kind":"assignments"}))?;
        assignments::validate(data)
    }).await.map_err(|_|"BROWSER_RUNTIME:".to_string())?
}
#[tauri::command]
pub async fn managed_browser_creator_activity(app:AppHandle,window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>,name:Option<String>,uid:Option<String>,expected_epoch:u64)->Result<Value,String>{
    main_only(&window)?;
    {
        let config = runtime.inner.config.lock().map_err(|_|"BROWSER_STATE:")?;
        creator_activity::authorize(&config, name.as_deref(), uid.as_deref())?;
    }
    let runtime = runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = execute(&app, &runtime, expected_epoch, json!({"kind":"creatorActivity","name":name,"uid":uid}))?;
        creator_activity::validate(name.as_deref(), uid.as_deref(), data)
    }).await.map_err(|_|"BROWSER_RUNTIME:".to_string())?
}
#[tauri::command]
pub async fn managed_browser_login(app:AppHandle,window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>,origin:String,url:String,expected_epoch:u64)->Result<Value,String>{
    main_only(&window)?;
    {let config=runtime.inner.config.lock().map_err(|_|"BROWSER_STATE:")?;if !config.enabled||!config.sites.contains(&origin){return Err("BROWSER_SITE_PERMISSION:".into())}policy::entry(&url,&origin)?;}
    let runtime=runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move||execute(&app,&runtime,expected_epoch,json!({"kind":"login","origin":origin,"url":url}))).await.map_err(|_|"BROWSER_RUNTIME:".to_string())?
}
#[tauri::command]
pub async fn managed_browser_finish_login(app:AppHandle,window:WebviewWindow,runtime:State<'_,ManagedBrowserRuntime>,expected_epoch:u64)->Result<Value,String>{
    main_only(&window)?;let runtime=runtime.inner.clone();
    tauri::async_runtime::spawn_blocking(move||execute(&app,&runtime,expected_epoch,json!({"kind":"finish"}))).await.map_err(|_|"BROWSER_RUNTIME:".to_string())?
}
