#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;

pub fn os_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        return windows::OS_NAME;
    }
    #[cfg(target_os = "linux")]
    {
        return linux::OS_NAME;
    }
    #[cfg(target_os = "macos")]
    {
        return macos::OS_NAME;
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        "unknown"
    }
}

pub fn keystore_backend_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        return windows::KEYSTORE_BACKEND;
    }
    #[cfg(target_os = "linux")]
    {
        return linux::KEYSTORE_BACKEND;
    }
    #[cfg(target_os = "macos")]
    {
        return macos::KEYSTORE_BACKEND;
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        "unsupported"
    }
}
