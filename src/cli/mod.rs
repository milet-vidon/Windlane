//! 负责启动和命令路由。业务模块接收已解析的参数，不直接读取进程参数。

mod account;
mod activity;
mod args;
mod export;
mod offline;
mod records;
mod reports;
mod terminal;
mod workout;

use args::Command;

pub(super) fn run(mut raw: Vec<String>) -> Result<(), String> {
    let path = args::take_config_path(&mut raw)?;
    let config =
        windlane::config::load(path.as_deref()).map_err(|e| format!("配置加载失败：\n  - {e}"))?;
    windlane::config::store(config);
    dispatch(args::parse(&raw)?);
    Ok(())
}

fn serve(address: Option<&str>) {
    if let Some(line) = windlane::config::non_default_line() {
        println!("非默认开关: {line}");
    }
    let result = match address {
        Some(addr) => windlane::web::serve(addr),
        None => windlane::web::serve_desktop(),
    };
    if let Err(e) = result {
        eprintln!("启动失败: {e}");
        std::process::exit(terminal::exit_code_for(&e));
    }
}

fn dispatch(command: Command<'_>) {
    match command {
        Command::Desktop => serve(None),
        Command::Web(addr) => serve(Some(addr)),
        Command::Version => println!("windlane {}", windlane::VERSION),
        Command::Help => terminal::help(),
        Command::Devices => print!("{}", windlane::api::device_table::report()),
        Command::Login(username, password) => account::login(username, password),
        Command::Logout => account::logout(),
        Command::Relogin => account::relogin(),
        Command::Semester => records::semester(),
        Command::Status => records::status(),
        Command::Record(id) => records::detail(id),
        Command::Review(count) => records::review(count),
        Command::Export { count, path, force } => export::save(count, path, force),
        Command::Crosscheck(path) => reports::crosscheck(path),
        Command::Audit { path, suggest } => reports::audit(suggest, path),
        Command::Tracks { path, top } => reports::tracks(path.as_deref(), top),
        Command::Check(values) => offline::check(values.km, values.minutes),
        Command::Stadium { laps, lane } => offline::stadium(laps, lane),
        Command::Preview(values) => workout::preview(values.km, values.minutes),
        Command::Run {
            measures,
            outdoor,
            yes,
        } => workout::run_with_start(
            measures.km,
            measures.minutes,
            None,
            yes,
            outdoor.then_some(4),
        ),
        Command::At {
            time,
            days,
            measures,
            yes,
        } => workout::at(time, days, measures.km, measures.minutes, yes),
        Command::Ago {
            minutes,
            measures,
            yes,
        } => workout::ago(minutes, measures.km, measures.minutes, yes),
        Command::Random {
            days,
            measures,
            yes,
        } => workout::random(days, measures.km, measures.minutes, yes),
        Command::Activities => activity::list(),
        Command::Activity {
            sport,
            score,
            minutes,
            days,
            yes,
        } => activity::submit(sport, score, minutes, days, yes),
        Command::ActivityRecords { sport, count } => activity::records(sport, count),
    }
}
