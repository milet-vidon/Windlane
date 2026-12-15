//! A process-wide loopback server for the Android and iOS shells.
use std::ffi::{CStr, CString, c_char};
use std::path::Path;
use std::ptr;
use std::sync::{Mutex, OnceLock};

static SESSION: OnceLock<CString> = OnceLock::new();
static STARTING: Mutex<()> = Mutex::new(());

fn start(directory: &str) -> Option<*const c_char> {
    let _guard = STARTING.lock().ok()?;
    if let Some(value) = SESSION.get() {
        return Some(value.as_ptr());
    }
    let path = Path::new(directory);
    if !path.is_absolute() || !path.is_dir() {
        return None;
    }
    let address = windlane::web::start_embedded(path).ok()?;
    let session = CString::new(address).ok()?;
    Some(SESSION.get_or_init(|| session).as_ptr())
}

/// Returns an origin, newline and per-process access key, or null on error.
/// The result belongs to this library and remains valid for the lifetime of the app.
/// Never log the returned string or pass the key in a URL.
///
/// # Safety
/// The caller must supply a readable, NUL-terminated UTF-8 path for the duration of the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn windlane_start(data_dir: *const c_char) -> *const c_char {
    if data_dir.is_null() {
        return ptr::null();
    }
    std::panic::catch_unwind(|| {
        // SAFETY: the platform shell keeps the path allocated until this call returns.
        let path = unsafe { CStr::from_ptr(data_dir) };
        start(path.to_str().ok()?)
    })
    .ok()
    .flatten()
    .unwrap_or(ptr::null())
}
