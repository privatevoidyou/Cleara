// 正式版隐藏 Windows 控制台黑框
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// 入口：默认以普通用户权限启动，支持 --tray 开机静默驻留托盘（文件删除永不提权）
fn main() {
    cleaner_lib::run();
}
