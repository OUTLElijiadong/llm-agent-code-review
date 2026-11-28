//! A read-only snapshot of physical memory and the Prism main process.
//!
//! System usage follows each platform's available-memory definition. RSS
//! includes the current process's shared resident mappings, and excludes
//! other processes such as the WebView renderer.

use serde::Serialize;

#[derive(Debug, Serialize)]
pub(crate) struct LocalMemorySample {
    pub system_total_bytes: Option<u64>,
    pub system_used_bytes: Option<u64>,
    pub process_rss_bytes: Option<u64>,
    pub process_share_percent: Option<f64>,
}

pub(crate) fn sample_local_memory() -> LocalMemorySample {
    let (total, available) = platform::physical_memory();
    LocalMemorySample::from_counters(total, available, platform::process_rss())
}

impl LocalMemorySample {
    fn from_counters(total: Option<u64>, available: Option<u64>, rss: Option<u64>) -> Self {
        // A system cannot report meaningful physical usage with zero capacity.
        let system_total_bytes = total.filter(|value| *value > 0);
        let system_used_bytes = system_total_bytes
            .zip(available)
            .and_then(|(total, available)| total.checked_sub(available));
        let process_share_percent = rss
            .zip(system_total_bytes)
            .map(|(rss, total)| (rss as f64 / total as f64) * 100.0);
        Self {
            system_total_bytes,
            system_used_bytes,
            process_rss_bytes: rss,
            process_share_percent,
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::fs;

    pub(super) fn physical_memory() -> (Option<u64>, Option<u64>) {
        fs::read_to_string("/proc/meminfo")
            .ok()
            .map(|contents| memory_counters(&contents))
            .unwrap_or_default()
    }

    pub(super) fn process_rss() -> Option<u64> {
        let contents = fs::read_to_string("/proc/self/status").ok()?;
        kib_field(&contents, "VmRSS")
    }

    pub(super) fn memory_counters(contents: &str) -> (Option<u64>, Option<u64>) {
        (
            kib_field(contents, "MemTotal"),
            kib_field(contents, "MemAvailable"),
        )
    }

    pub(super) fn kib_field(contents: &str, name: &str) -> Option<u64> {
        let fields = contents.lines().find_map(|line| {
            let (field, value) = line.split_once(':')?;
            (field == name).then_some(value)
        })?;
        let mut parts = fields.split_ascii_whitespace();
        let value = parts.next()?.parse::<u64>().ok()?;
        if parts.next()? != "kB" || parts.next().is_some() {
            return None;
        }
        value.checked_mul(1024)
    }
}

#[cfg(target_os = "macos")]
#[allow(deprecated)] // Reuse the existing libc Mach bindings.
mod platform {
    use std::mem::{size_of, MaybeUninit};

    extern "C" {
        fn host_page_size(host: libc::host_t, page_size: *mut libc::vm_size_t) -> libc::kern_return_t;
        fn mach_port_deallocate(
            task: libc::mach_port_t,
            name: libc::mach_port_t,
        ) -> libc::kern_return_t;
    }

    struct HostPort(libc::mach_port_t);

    impl Drop for HostPort {
        fn drop(&mut self) {
            // SAFETY: mach_host_self gave this scope a send right in the
            // current task; deallocate releases that one reference.
            unsafe {
                mach_port_deallocate(libc::mach_task_self(), self.0);
            }
        }
    }

    pub(super) fn physical_memory() -> (Option<u64>, Option<u64>) {
        (total_memory(), available_memory())
    }

    fn total_memory() -> Option<u64> {
        let mut total = 0_u64;
        let mut length = size_of::<u64>();
        // SAFETY: the writable buffer is length bytes; no new sysctl value
        // is sent and the key is a constant NUL-terminated string.
        let status = unsafe {
            libc::sysctlbyname(
                c"hw.memsize".as_ptr(),
                (&mut total as *mut u64).cast(),
                &mut length,
                std::ptr::null_mut(),
                0,
            )
        };
        (status == 0 && length == size_of::<u64>()).then_some(total)
    }

    fn available_memory() -> Option<u64> {
        // SAFETY: no arguments; a successful call returns a send right.
        let port = unsafe { libc::mach_host_self() };
        if port == 0 {
            return None;
        }
        let host = HostPort(port);
        let mut page_size = 0;
        // SAFETY: host carries a live host send right and the size points to
        // a writable vm_size_t.
        if unsafe { host_page_size(host.0, &mut page_size) } != libc::KERN_SUCCESS || page_size == 0 {
            return None;
        }

        let mut stats = MaybeUninit::<libc::vm_statistics64>::zeroed();
        let mut count = libc::HOST_VM_INFO64_COUNT;
        // SAFETY: the buffer has space for count Mach integers. Its integer
        // fields are valid if the kernel returns an earlier struct revision.
        let result = unsafe {
            libc::host_statistics64(host.0, libc::HOST_VM_INFO64, stats.as_mut_ptr().cast(), &mut count)
        };
        if result != libc::KERN_SUCCESS || count < 4 {
            return None;
        }
        // SAFETY: a successful result includes the first four integer fields
        // and the remaining bytes were initialized to zero.
        let stats = unsafe { stats.assume_init() };
        // Treat free and inactive pages as available. XNU already includes
        // speculative pages in free_count. This is an estimate.
        (u64::from(stats.free_count) + u64::from(stats.inactive_count))
            .checked_mul(page_size as u64)
    }

    pub(super) fn process_rss() -> Option<u64> {
        let mut info = MaybeUninit::<libc::proc_taskinfo>::uninit();
        let size = size_of::<libc::proc_taskinfo>() as libc::c_int;
        // SAFETY: proc_pidinfo writes at most size bytes to the supplied
        // buffer, and queries only the current process.
        let written = unsafe {
            libc::proc_pidinfo(libc::getpid(), libc::PROC_PIDTASKINFO, 0, info.as_mut_ptr().cast(), size)
        };
        if written != size {
            return None;
        }
        // SAFETY: libproc confirmed a complete proc_taskinfo was written.
        Some(unsafe { info.assume_init() }.pti_resident_size)
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::c_void;
    use std::mem::size_of;

    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatusEx {
        length: u32,
        memory_load: u32,
        total_physical: u64,
        available_physical: u64,
        other_lengths: [u64; 5],
    }

    #[repr(C)]
    #[derive(Default)]
    struct ProcessMemoryCounters {
        length: u32,
        page_faults: u32,
        peak_working_set: usize,
        working_set: usize,
        other_counters: [usize; 6],
    }

    const _: () = {
        assert!(size_of::<MemoryStatusEx>() == 64);
        assert!(size_of::<ProcessMemoryCounters>() == 8 + 8 * size_of::<usize>());
    };

    #[link(name = "kernel32")]
    extern "system" {
        #[link_name = "GlobalMemoryStatusEx"]
        fn global_memory_status(buffer: *mut MemoryStatusEx) -> i32;
        #[link_name = "GetCurrentProcess"]
        fn get_current_process() -> *mut c_void;
        #[link_name = "K32GetProcessMemoryInfo"]
        fn get_process_memory(
            process: *mut c_void,
            counters: *mut ProcessMemoryCounters,
            size: u32,
        ) -> i32;
    }

    pub(super) fn physical_memory() -> (Option<u64>, Option<u64>) {
        let mut status = MemoryStatusEx {
            length: size_of::<MemoryStatusEx>() as u32,
            ..Default::default()
        };
        // SAFETY: status has the documented C layout and initialized length.
        if unsafe { global_memory_status(&mut status) } == 0 {
            return (None, None);
        }
        (Some(status.total_physical), Some(status.available_physical))
    }

    pub(super) fn process_rss() -> Option<u64> {
        let size = size_of::<ProcessMemoryCounters>() as u32;
        let mut counters = ProcessMemoryCounters {
            length: size,
            ..Default::default()
        };
        // SAFETY: the pseudo-handle refers to this process and does not need
        // closing. The buffer has the documented layout and byte count.
        let status = unsafe { get_process_memory(get_current_process(), &mut counters, size) };
        (status != 0).then_some(counters.working_set as u64)
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
mod platform {
    pub(super) fn physical_memory() -> (Option<u64>, Option<u64>) {
        (None, None)
    }

    pub(super) fn process_rss() -> Option<u64> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_usage_and_rss_share_from_physical_capacity() {
        let sample = LocalMemorySample::from_counters(Some(8192), Some(6144), Some(2048));
        assert_eq!(sample.system_total_bytes, Some(8192));
        assert_eq!(sample.system_used_bytes, Some(2048));
        assert_eq!(sample.process_rss_bytes, Some(2048));
        assert_eq!(sample.process_share_percent, Some(25.0));
    }

    #[test]
    fn retains_measured_zero_and_distinguishes_missing_counters() {
        let zero = LocalMemorySample::from_counters(Some(1024), Some(1024), Some(0));
        assert_eq!(zero.system_used_bytes, Some(0));
        assert_eq!(zero.process_rss_bytes, Some(0));
        assert_eq!(zero.process_share_percent, Some(0.0));

        let unknown = LocalMemorySample::from_counters(Some(1024), None, None);
        assert_eq!(unknown.system_total_bytes, Some(1024));
        assert_eq!(unknown.system_used_bytes, None);
        assert_eq!(unknown.process_rss_bytes, None);
        assert_eq!(unknown.process_share_percent, None);
    }

    #[test]
    fn invalid_physical_capacity_does_not_remove_independent_rss() {
        let sample = LocalMemorySample::from_counters(Some(0), Some(0), Some(512));
        assert_eq!(sample.system_total_bytes, None);
        assert_eq!(sample.system_used_bytes, None);
        assert_eq!(sample.process_rss_bytes, Some(512));
        assert_eq!(sample.process_share_percent, None);

        let overflow = LocalMemorySample::from_counters(Some(1024), Some(2048), Some(512));
        assert_eq!(overflow.system_total_bytes, Some(1024));
        assert_eq!(overflow.system_used_bytes, None);
        assert_eq!(overflow.process_share_percent, Some(50.0));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_converts_kernel_kib_to_bytes_without_approximating_missing_fields() {
        assert_eq!(
            platform::memory_counters("MemTotal: 8192 kB\nMemAvailable: 4096 kB\n"),
            (Some(8388608), Some(4194304)),
        );
        assert_eq!(
            platform::memory_counters("MemTotal: 8192 kB\nMemFree: 4096 kB\n"),
            (Some(8388608), None),
        );
        assert_eq!(platform::kib_field("VmRSS: 0 kB\n", "VmRSS"), Some(0));
        assert_eq!(platform::kib_field("VmHWM: 42 kB\n", "VmRSS"), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_rejects_malformed_and_overflowed_counters() {
        for value in ["42 MB", "-1 kB", "42", "42 kB extra", "18446744073709551615 kB"] {
            assert_eq!(platform::kib_field(&format!("VmRSS: {value}\n"), "VmRSS"), None);
        }
    }
}
