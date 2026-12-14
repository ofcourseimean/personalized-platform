use serde::{Deserialize, Serialize};
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request { pub kind: String, pub origin: String, pub tab_id: Option<u64>, #[serde(default)] pub cached_login: bool, pub target_url:Option<String>, pub interaction:Option<Interaction>, pub query_mode:Option<String> }
#[derive(Clone,Deserialize,Serialize)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct Interaction {pub observation_id:String,pub element_id:String,pub operation:String,pub query:Option<String>}
