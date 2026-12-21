#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use crate::common::GpuInfo;

#[cfg(target_os = "windows")]
pub fn create_hidden_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    cmd.creation_flags(0x08000000);
    cmd
}

#[cfg(not(target_os = "windows"))]
pub fn create_hidden_command(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    std::process::Command::new(program)
}

#[cfg(not(target_os = "windows"))]
pub fn spawn_detached(cmd: &mut std::process::Command) -> std::io::Result<std::process::Child> {
    use std::os::unix::process::CommandExt;

    cmd.process_group(0);

    cmd.spawn()
}

#[cfg(target_os = "windows")]
pub fn kill_process_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .creation_flags(0x08000000)
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .spawn();
}

#[cfg(not(target_os = "windows"))]
pub fn kill_process_tree(pid: u32) {
    let _ = std::process::Command::new("kill")
        .args(["-9", &format!("-{}", pid)])
        .spawn();

    let _ = std::process::Command::new("kill")
        .args(["-9", &pid.to_string()])
        .spawn();
}

#[cfg(target_os = "windows")]
pub fn kill_process_by_name(name: &str) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .creation_flags(0x08000000)
        .args(["/IM", name, "/T", "/F"])
        .spawn();
}

#[cfg(not(target_os = "windows"))]
pub fn kill_process_by_name(name: &str) {
    let _ = std::process::Command::new("pkill")
        .args(["-9", "-f", name])
        .spawn();
}

#[cfg(target_os = "windows")]
pub fn assign_child_to_kill_job(pid: u32) {
    use std::sync::OnceLock;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    static JOB: OnceLock<isize> = OnceLock::new();

    unsafe {
        let raw = *JOB.get_or_init(|| {
            let job = match CreateJobObjectW(None, PCWSTR::null()) {
                Ok(h) => h,
                Err(_) => return 0,
            };
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let set = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if set.is_err() {
                let _ = CloseHandle(job);
                return 0;
            }
            job.0 as isize
        });
        if raw == 0 {
            return;
        }
        let job = HANDLE(raw as *mut std::ffi::c_void);
        if let Ok(proc) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid) {
            let _ = AssignProcessToJobObject(job, proc);
            let _ = CloseHandle(proc);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn assign_child_to_kill_job(_pid: u32) {}

pub fn get_gpu_info() -> (u64, u64, bool) {
    let mut total_vram: u64 = 0;
    #[allow(unused_mut)]
    let mut used_vram: u64 = 0;
    let mut has_gpu = false;

    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = create_hidden_command("powershell")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty AdapterRAM",
            ])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let trimmed = line.trim();
                if let Ok(ram) = trimmed.parse::<u64>() {
                    total_vram += ram;
                    has_gpu = true;
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(output) = create_hidden_command("nvidia-smi")
            .args([
                "--query-gpu=memory.total,memory.used",
                "--format=csv,noheader,nounits",
            ])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let parts: Vec<&str> = line.split(',').collect();
                if parts.len() == 2 {
                    if let Ok(total) = parts[0].trim().parse::<u64>() {
                        total_vram += total * 1024 * 1024;
                        has_gpu = true;
                    }
                    if let Ok(used) = parts[1].trim().parse::<u64>() {
                        used_vram += used * 1024 * 1024;
                    }
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = create_hidden_command("system_profiler")
            .args(["SPDisplaysDataType"])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if stdout.contains("VRAM") || stdout.contains("Metal") || stdout.contains("Chipset") {
                has_gpu = true;
                total_vram = sysinfo::System::new().total_memory();
            }
        }
    }

    (total_vram, used_vram, has_gpu)
}

pub fn get_gpu_devices() -> Vec<GpuInfo> {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    static CACHE: Mutex<Option<(Instant, Vec<GpuInfo>)>> = Mutex::new(None);

    let now = Instant::now();
    let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((ts, list)) = guard.as_ref() {
        if now.duration_since(*ts) < Duration::from_secs(60) {
            return list.clone();
        }
    }
    let list = detect_gpu_devices();
    *guard = Some((now, list.clone()));
    list
}

fn detect_gpu_devices() -> Vec<GpuInfo> {
    let mut devices: Vec<GpuInfo> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        let mut nv_info: Vec<(String, u64, u64)> = Vec::new();
        if let Ok(output) = create_hidden_command("nvidia-smi")
            .args([
                "--query-gpu=name,memory.total,memory.used",
                "--format=csv,noheader,nounits",
            ])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let parts: Vec<&str> = line.split(',').collect();
                if parts.len() >= 3 {
                    let name = parts[0].trim().to_string();
                    let total = parts[1].trim().parse::<u64>().unwrap_or(0) * 1024 * 1024;
                    let used = parts[2].trim().parse::<u64>().unwrap_or(0) * 1024 * 1024;
                    nv_info.push((name, total, used));
                }
            }
        }
        let mut nv_consumed = vec![false; nv_info.len()];

        if let Ok(output) = create_hidden_command("powershell")
            .args([
                "-NoProfile", "-NonInteractive", "-Command",
                "Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name + '|' + $_.AdapterRAM }",
            ])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Some(idx) = trimmed.rfind('|') {
                    let name = trimmed[..idx].trim().to_string();

                    let lower = name.to_lowercase();

                    if is_virtual_display_device(&name) {
                        continue;
                    }
                    let mut matched: Option<(u64, u64)> = None;
                    for (i, (nv_name, nv_total, nv_used)) in nv_info.iter().enumerate() {
                        if nv_consumed[i] || nv_name.to_lowercase() != lower {
                            continue;
                        }
                        nv_consumed[i] = true;
                        matched = Some((*nv_total, *nv_used));
                        break;
                    }
                    let (total_vram, used_vram) = matched.unwrap_or_else(|| {
                        (trimmed[idx + 1..].trim().parse::<u64>().unwrap_or(0), 0)
                    });
                    let integrated = is_integrated_gpu(&name);
                    devices.push(GpuInfo {
                        name,
                        total_vram,
                        used_vram,
                        is_integrated: integrated,
                    });
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(output) = create_hidden_command("system_profiler")
            .args(["SPDisplaysDataType"])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let mut cur_name: Option<String> = None;
            let mut cur_vram: u64 = 0;
            fn flush(devices: &mut Vec<GpuInfo>, name: &mut Option<String>, vram: &mut u64) {
                if let Some(n) = name.take() {
                    if let Some(existing) = devices.iter_mut().find(|d| d.name == n) {
                        if *vram > existing.total_vram {
                            existing.total_vram = *vram;
                        }
                    } else {
                        let integrated = is_integrated_gpu(&n);
                        devices.push(GpuInfo {
                            name: n,
                            total_vram: *vram,
                            used_vram: 0,
                            is_integrated: integrated,
                        });
                    }
                    *vram = 0;
                }
            }
            for line in stdout.lines() {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("Chipset Model:") {
                    flush(&mut devices, &mut cur_name, &mut cur_vram);
                    let name = rest.trim().to_string();
                    if !name.is_empty() {
                        cur_name = Some(name);
                    }
                } else if let Some(rest) = trimmed.strip_prefix("VRAM ") {
                    if let Some(pos) = rest.find(':') {
                        if let Some(bytes) = parse_mac_vram(rest[pos + 1..].trim()) {
                            cur_vram = bytes;
                        }
                    }
                }
            }
            flush(&mut devices, &mut cur_name, &mut cur_vram);
        }
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(output) = create_hidden_command("nvidia-smi")
            .args([
                "--query-gpu=name,memory.total,memory.used",
                "--format=csv,noheader,nounits",
            ])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let parts: Vec<&str> = line.split(',').collect();
                if parts.len() >= 3 {
                    let name = parts[0].trim().to_string();
                    let total = parts[1].trim().parse::<u64>().unwrap_or(0) * 1024 * 1024;
                    let used = parts[2].trim().parse::<u64>().unwrap_or(0) * 1024 * 1024;
                    let integrated = is_integrated_gpu(&name);
                    devices.push(GpuInfo {
                        name,
                        total_vram: total,
                        used_vram: used,
                        is_integrated: integrated,
                    });
                }
            }
        }
    }

    devices
}

pub fn is_integrated_gpu(name: &str) -> bool {
    let n = name.to_lowercase();

    if n.contains("arc") || n.contains("xe max") {
        return false;
    }
    if n.contains("intel") || n.contains("uhd") || n.contains("iris") {
        return true;
    }
    if n.contains("radeon") || n.contains("amd") {
        if n.contains("rx ") || n.contains("pro ") {
            return false;
        }
        return n.contains("graphics") || n.contains("vega");
    }
    false
}

pub fn discrete_device_list() -> Option<String> {
    let gpus = get_gpu_devices();
    if !gpus.iter().any(|g| g.is_integrated) {
        return None;
    }
    let names: Vec<String> = gpus
        .iter()
        .filter(|g| !g.is_integrated)
        .map(|g| g.name.clone())
        .collect();
    if names.is_empty() {
        return None;
    }
    Some(names.join(","))
}

const ARG_LIST_MAX_LEN: usize = 512;

pub fn sanitize_device_list(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > ARG_LIST_MAX_LEN {
        return None;
    }
    let all_valid = trimmed.split(',').all(|seg| {
        let seg = seg.trim();
        !seg.is_empty() && !seg.starts_with('-') && seg.chars().all(|c| !c.is_control())
    });
    if !all_valid {
        return None;
    }
    Some(trimmed.to_string())
}

pub fn sanitize_tensor_split(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > ARG_LIST_MAX_LEN {
        return None;
    }
    let all_valid = trimmed.split(',').all(|seg| {
        let seg = seg.trim();
        !seg.is_empty()
            && seg.chars().all(|c| c.is_ascii_digit() || c == '.')
            && seg.parse::<f64>().map(|f| f > 0.0).unwrap_or(false)
    });
    if !all_valid {
        return None;
    }
    Some(trimmed.to_string())
}

#[cfg(target_os = "macos")]
fn parse_mac_vram(s: &str) -> Option<u64> {
    let s = s.trim();
    let (num, mult) = if let Some(n) = s.strip_suffix("GB") {
        (n.trim(), 1024u64 * 1024 * 1024)
    } else if let Some(n) = s.strip_suffix("MB") {
        (n.trim(), 1024u64 * 1024)
    } else {
        return None;
    };
    let v: f64 = num.parse().ok()?;
    Some((v * mult as f64) as u64)
}

#[cfg(target_os = "windows")]
pub fn is_virtual_display_device(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.contains("microsoft basic")
        || lower.contains("remote display")
        || lower.contains("iddriver")
        || lower.contains("idddriver")
        || lower.contains("oray")
        || lower.contains("indirect display")
        || lower.contains("display link")
        || lower.contains("parsec")
        || lower.contains("hyper-v")
        || lower.contains("virtual")
        || lower.contains("vbox")
        || lower.contains("vmware")
}

#[cfg(test)]
mod tests {
    use super::{is_integrated_gpu, sanitize_device_list, sanitize_tensor_split};

    #[test]
    fn intel_uhd_is_integrated() {
        assert!(is_integrated_gpu("Intel(R) UHD Graphics 770"));
    }

    #[test]
    fn intel_iris_is_integrated() {
        assert!(is_integrated_gpu("Intel(R) Iris(R) Xe Graphics"));
    }

    #[test]
    fn intel_arc_is_discrete() {
        assert!(!is_integrated_gpu("Intel(R) Arc(TM) A770 Graphics"));
    }

    #[test]
    fn nvidia_is_discrete() {
        assert!(!is_integrated_gpu("NVIDIA GeForce RTX 4090"));
    }

    #[test]
    fn amd_apu_graphics_is_integrated() {
        assert!(is_integrated_gpu("AMD Radeon(TM) Graphics"));
        assert!(is_integrated_gpu("AMD Radeon 780M Graphics"));
    }

    #[test]
    fn amd_rx_is_discrete() {
        assert!(!is_integrated_gpu("AMD Radeon RX 7900 XTX"));
    }

    #[test]
    fn apple_silicon_is_not_marked_integrated() {
        assert!(!is_integrated_gpu("Apple M3 Pro"));
    }

    #[test]
    fn device_list_accepts_backend_names() {
        assert_eq!(
            sanitize_device_list("CUDA0,CUDA1").as_deref(),
            Some("CUDA0,CUDA1")
        );
        assert_eq!(
            sanitize_device_list("  NVIDIA GeForce RTX 4090 ").as_deref(),
            Some("NVIDIA GeForce RTX 4090")
        );
    }

    #[test]
    fn device_list_rejects_argv_injection() {
        assert_eq!(sanitize_device_list("-ngl 99"), None);
        assert_eq!(sanitize_device_list("CUDA0,--verbose"), None);
    }

    #[test]
    fn device_list_rejects_empty_and_control_chars() {
        assert_eq!(sanitize_device_list(""), None);
        assert_eq!(sanitize_device_list("   "), None);
        assert_eq!(sanitize_device_list("CUDA0,"), None);
        assert_eq!(sanitize_device_list("CUDA0\nCUDA1"), None);
    }

    #[test]
    fn device_list_rejects_oversized_value() {
        assert_eq!(sanitize_device_list(&"a".repeat(513)), None);
    }

    #[test]
    fn tensor_split_accepts_ratios_and_fractions() {
        assert_eq!(sanitize_tensor_split("3,1").as_deref(), Some("3,1"));
        assert_eq!(sanitize_tensor_split("0.5,0.5").as_deref(), Some("0.5,0.5"));
        assert_eq!(sanitize_tensor_split(" 3 , 1 ").as_deref(), Some("3 , 1"));
    }

    #[test]
    fn tensor_split_rejects_invalid_values() {
        assert_eq!(sanitize_tensor_split(""), None);
        assert_eq!(sanitize_tensor_split("3,"), None);
        assert_eq!(sanitize_tensor_split("0,0"), None);
        assert_eq!(sanitize_tensor_split("abc"), None);
        assert_eq!(sanitize_tensor_split("3;rm -rf"), None);
        assert_eq!(sanitize_tensor_split("-1,2"), None);
    }
}
