//! 逐风本机 Web 控制台。
//!
//! 监听层负责启动和请求名额，访问检查通过后才向业务处理器分发请求。
//! 同一控制台中的每个账号使用独立客户端，登录态由状态层统一恢复。
//! 记录详情保留原始字段，由前端适配不同版本的轨迹数据。

mod assets;
mod console_auth;
mod dispatch;
mod dto;
mod gateway;
mod http;
mod listener;
mod routes;
mod state;

use gateway::handle;
pub use listener::{serve, start_desktop, start_embedded};
