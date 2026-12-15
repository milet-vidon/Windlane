//! One visible desktop window per profile. A lock is released by the OS, even on crash.
//! The only cross-process message is a marker requesting foreground activation.

use fs2::FileExt;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tao::event_loop::EventLoopProxy;

use super::Action;

pub(super) struct Instance {
    _lock: File,
    signal: PathBuf,
}

impl Instance {
    pub(super) fn acquire(directory: &Path) -> io::Result<Option<Self>> {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(directory)?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .open(directory.join("window.lock"))?;
        let signal = directory.join("activate");
        match FileExt::try_lock_exclusive(&lock) {
            Ok(()) => Ok(Some(Self {
                _lock: lock,
                signal,
            })),
            Err(e)
                if e.kind() == io::ErrorKind::WouldBlock
                    || e.raw_os_error() == fs2::lock_contended_error().raw_os_error() =>
            {
                match File::create_new(signal) {
                    Ok(_) => (),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
                    Err(e) => return Err(e),
                }
                Ok(None)
            }
            Err(e) => Err(e),
        }
    }

    pub(super) fn listen(&self, proxy: EventLoopProxy<Action>) -> io::Result<()> {
        let signal = self.signal.clone();
        std::thread::Builder::new()
            .name("windlane-activate".into())
            .spawn(move || {
                loop {
                    if signal.exists()
                        && fs::remove_file(&signal).is_ok()
                        && proxy.send_event(Action::Show).is_err()
                    {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(350));
                }
            })?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lock_is_profile_scoped_and_recovers_after_exit() -> io::Result<()> {
        let dir =
            std::env::temp_dir().join(format!("windlane-instance-{:x}", rand::random::<u128>()));
        let first = Instance::acquire(&dir)?.ok_or_else(|| io::Error::other("lock failed"))?;
        assert!(Instance::acquire(&dir)?.is_none());
        assert!(first.signal.is_file());
        assert!(Instance::acquire(&dir.join("other"))?.is_some());
        drop(first);
        assert!(Instance::acquire(&dir)?.is_some());
        fs::remove_dir_all(dir)
    }
}
