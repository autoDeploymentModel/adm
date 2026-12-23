use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::bail;
use crate::common::error::AppError;
use crate::common::utils::download::download_with_resume;
use crate::pages::agent::api_debug_log;

const STORE_URL: &str = "https://adm.tuduoduo.top/skills.json";

const DOWNLOAD_TIMEOUT_SECS: u64 = 300;

#[derive(Serialize, Deserialize)]
pub struct SkillStoreItem {
    skill_name: String,
    skill_type: String,
    skill_url: String,
    skill_info: String,
}

#[derive(Serialize)]
pub struct InstallResult {
    ok: bool,
    dir: String,

    name: Option<String>,
}

#[derive(Serialize)]
pub struct InstalledSkill {
    name: String,
    path: String,

    source: String,

    description: String,

    user_invocable: bool,

    content_base64: String,
}

fn global_skills_dir() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        dirs::data_local_dir().map(|d| d.join("admAgent").join("skills"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let xdg = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty());
        if let Some(base) = xdg {
            return Some(PathBuf::from(base).join("admAgent").join("skills"));
        }
        dirs::home_dir().map(|d| d.join(".config").join("admAgent").join("skills"))
    }
}

fn global_skills_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(base) = global_skills_dir() {
        dirs.push(base);
    }
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".agents").join("skills"));
        dirs.push(home.join(".claude").join("skills"));
    }
    dirs
}

async fn project_skills_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let workdir = crate::pages::agent::fetch_default_workdir(app).await.ok()?;
    let workdir = workdir.trim();
    if workdir.is_empty() {
        return None;
    }
    Some(PathBuf::from(workdir).join(".agents").join("skills"))
}

fn skill_err(code: &str, msg: impl std::fmt::Display) -> AppError {
    AppError::msg(format!("[skill:{}] {}", code, msg))
}

fn is_valid_skill_name(s: &str) -> bool {
    if s.is_empty() {
        return false;
    }
    let bytes = s.as_bytes();

    let mut expect_alpha_num = true;
    for (i, &b) in bytes.iter().enumerate() {
        if expect_alpha_num {
            if !b.is_ascii_alphanumeric() {
                return false;
            }
            expect_alpha_num = false;
        } else if b == b'-' {
            if i + 1 >= bytes.len() {
                return false;
            }
            expect_alpha_num = true;
        } else if !b.is_ascii_alphanumeric() {
            return false;
        }
    }
    !expect_alpha_num
}

fn parse_frontmatter(content: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let lines: Vec<&str> = content.lines().collect();
    if lines.first().map(|l| l.trim()) != Some("---") {
        return map;
    }

    let mut key: Option<String> = None;
    let mut val = String::new();
    let flush = |map: &mut HashMap<String, String>, key: &mut Option<String>, val: &mut String| {
        if let Some(k) = key.take() {
            map.insert(k, clean_yaml_value(val));
        }
        val.clear();
    };

    for line in lines.iter().skip(1) {
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        if let Some(colon) = line.find(':') {
            let k = line[..colon].trim();

            if !k.is_empty()
                && k.chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
            {
                flush(&mut map, &mut key, &mut val);
                key = Some(k.to_string());
                val.push_str(line[colon + 1..].trim());
                continue;
            }
        }
        if key.is_some() {
            if !val.is_empty() {
                val.push(' ');
            }
            val.push_str(trimmed);
        }
    }
    flush(&mut map, &mut key, &mut val);
    map
}

fn clean_yaml_value(v: &str) -> String {
    let v = v.trim();
    if v.is_empty() || v.starts_with('#') {
        return String::new();
    }

    let v = match v.find(" #") {
        Some(i) => v[..i].trim(),
        None => v,
    };
    let bytes = v.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            return v[1..v.len() - 1].to_string();
        }
    }
    v.to_string()
}

struct ValidatedPack {
    name: String,

    needs_wrap: bool,
}

fn validate_skill_zip(zip_path: &Path) -> Result<ValidatedPack, AppError> {
    let file = std::fs::File::open(zip_path)
        .map_err(|e| AppError::msg(format!("规则 1 未通过 — 无法打开 zip 文件: {}", e)))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| AppError::msg(format!("规则 1 未通过 — 文件不是有效的 zip 包: {}", e)))?;

    let mut top_dirs: Vec<String> = Vec::new();
    let mut root_has_skill_md = false;
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| AppError::msg(format!("读取 zip 条目失败: {}", e)))?;
        let raw_name = entry.name().to_string();

        if raw_name.starts_with("__MACOSX") || raw_name.ends_with(".DS_Store") {
            continue;
        }

        let safe = entry
            .enclosed_name()
            .ok_or_else(|| AppError::msg("规则 6 未通过 — 包内存在非法路径（../ 或绝对路径）"))?;
        let comps: Vec<_> = safe.components().collect();
        if comps.len() == 1 {
            let top = comps[0].as_os_str().to_string_lossy().to_string();
            if top == "SKILL.md" {
                root_has_skill_md = true;
            } else if entry.is_dir() && !top_dirs.contains(&top) {
                top_dirs.push(top);
            }
        } else if let Some(first) = comps.first() {
            let top = first.as_os_str().to_string_lossy().to_string();
            if !top_dirs.contains(&top) {
                top_dirs.push(top);
            }
        }
    }

    let mut root_skill_content: Option<String> = None;
    let (name, needs_wrap) = if root_has_skill_md {
        let mut content = String::new();
        let mut skill_md = archive
            .by_name("SKILL.md")
            .map_err(|_| AppError::msg("规则 3 未通过 — 缺少 zip 根级的 SKILL.md"))?;
        std::io::Read::read_to_string(&mut skill_md, &mut content)
            .map_err(|e| AppError::msg(format!("规则 3 未通过 — 读取 SKILL.md 失败: {}", e)))?;
        let fm = parse_frontmatter(&content);
        let fm_name = fm
            .get("name")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::msg("规则 4 未通过 — SKILL.md frontmatter 缺少 name 字段"))?;
        root_skill_content = Some(content);
        (fm_name.to_string(), true)
    } else if top_dirs.len() == 1 {
        (top_dirs[0].clone(), false)
    } else {
        bail!(
            "规则 1 未通过 — zip 根目录必须唯一（当前 {} 个顶层目录）",
            top_dirs.len()
        );
    };

    if !is_valid_skill_name(&name) {
        bail!(
            "规则 2 未通过 — 目录名「{}」不符合命名规则（仅允许小写字母/数字/连字符）",
            name
        );
    }

    let fm = match root_skill_content {
        Some(c) => parse_frontmatter(&c),
        None => {
            let skill_md_name = format!("{}/SKILL.md", name);
            let mut skill_md = archive.by_name(&skill_md_name).map_err(|_| {
                AppError::msg(format!("规则 3 未通过 — 缺少 {}/SKILL.md", skill_md_name))
            })?;
            let mut content = String::new();
            std::io::Read::read_to_string(&mut skill_md, &mut content)
                .map_err(|e| AppError::msg(format!("规则 3 未通过 — 读取 SKILL.md 失败: {}", e)))?;
            parse_frontmatter(&content)
        }
    };

    let fm_name = fm
        .get("name")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::msg("规则 4 未通过 — SKILL.md frontmatter 缺少 name 字段"))?;
    let desc = fm
        .get("description")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AppError::msg("规则 4 未通过 — SKILL.md frontmatter 缺少 description 字段")
        })?;
    if !needs_wrap && fm_name != name {
        bail!(
            "规则 4 未通过 — frontmatter 的 name（{}）与目录名（{}）不一致",
            fm_name,
            name
        );
    }

    if fm_name.chars().count() > 64 {
        bail!("规则 5 未通过 — name 超过 64 字符");
    }
    if desc.chars().count() > 1024 {
        bail!("规则 5 未通过 — description 超过 1024 字符");
    }

    Ok(ValidatedPack { name, needs_wrap })
}

fn extract_zip_safe(zip_path: &Path, dest_root: &Path, wrap: Option<&str>) -> Result<(), AppError> {
    let file = std::fs::File::open(zip_path)
        .map_err(|e| AppError::msg(format!("打开 zip 文件失败: {}", e)))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| AppError::msg(format!("解析 zip 文件失败: {}", e)))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| AppError::msg(format!("读取 zip 条目失败: {}", e)))?;
        if entry.is_dir() {
            continue;
        }
        let raw_name = entry.name().to_string();

        if raw_name.starts_with("__MACOSX") || raw_name.ends_with(".DS_Store") {
            continue;
        }
        let outpath = entry
            .enclosed_name()
            .ok_or_else(|| AppError::msg("解压失败: 包内存在非法路径"))?;
        let dest = match wrap {
            Some(name) => dest_root.join(name).join(outpath),
            None => dest_root.join(outpath),
        };
        if !dest.starts_with(dest_root) {
            bail!("解压失败: 路径越界 {}", outpath.display());
        }
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::msg(format!("创建目录失败: {}", e)))?;
        }
        let mut outfile = std::fs::File::create(&dest)
            .map_err(|e| AppError::msg(format!("创建文件失败: {}", e)))?;
        std::io::copy(&mut entry, &mut outfile)
            .map_err(|e| AppError::msg(format!("写入文件失败: {}", e)))?;
    }
    Ok(())
}

async fn install_zip_common(
    app: &tauri::AppHandle,
    zip_path: &Path,
    target: &str,
    overwrite: bool,
    delete_zip: bool,
    expected_name: Option<&str>,
) -> Result<InstallResult, AppError> {
    let pack = validate_skill_zip(zip_path).map_err(|e| skill_err("invalid", e))?;
    let name = pack.name;

    if let Some(expect) = expected_name {
        if expect != name.as_str() {
            api_debug_log(|| format!("Skills ! 名称不一致: 商店名={} 包内目录名={}", expect, name));
            return Err(skill_err(
                "invalid",
                format!(
                    "规则 4 未通过 — 商店名「{}」与包内目录名「{}」不一致（SKILL.md 的 name 必须与两者相同）",
                    expect, name
                ),
            ));
        }
    }

    let skills_root = match target {
        "global" => global_skills_dir().ok_or_else(|| AppError::msg("无法确定全局技能目录"))?,
        "project" => project_skills_dir(app)
            .await
            .ok_or_else(|| AppError::msg("未配置项目工作目录，无法安装到当前项目"))?,
        other => bail!("无效的安装位置: {}", other),
    };

    let final_dir = skills_root.join(&name);
    if final_dir.exists() && !overwrite {
        api_debug_log(|| format!("Skills ! 安装冲突: 目录已存在 {}", final_dir.display()));
        return Err(skill_err("exists", "已存在，是否覆盖？"));
    }

    std::fs::create_dir_all(&skills_root)
        .map_err(|e| AppError::msg(format!("创建技能目录失败: {}", e)))?;
    let staging = skills_root.join(format!(".adm_skill_tmp_{}_{}", std::process::id(), name));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)
        .map_err(|e| AppError::msg(format!("创建暂存目录失败: {}", e)))?;
    if let Err(e) = extract_zip_safe(zip_path, &staging, pack.needs_wrap.then_some(name.as_str())) {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(e);
    }
    if overwrite && final_dir.exists() {
        std::fs::remove_dir_all(&final_dir)
            .map_err(|e| AppError::msg(format!("删除旧技能目录失败: {}", e)))?;
    }
    if final_dir.exists() {
        let _ = std::fs::remove_dir_all(&staging);
        api_debug_log(|| {
            format!(
                "Skills ! 安装冲突(并发): 目录已存在 {}",
                final_dir.display()
            )
        });
        return Err(skill_err("exists", "已存在，是否覆盖？"));
    }

    let content_dir = staging.join(&name);
    if !content_dir.is_dir() {
        let _ = std::fs::remove_dir_all(&staging);
        bail!("解压失败: 未找到技能目录「{}」", name);
    }
    std::fs::rename(&content_dir, &final_dir).map_err(|e| {
        let _ = std::fs::remove_dir_all(&staging);
        AppError::msg(format!("移动到目标目录失败: {}", e))
    })?;

    let _ = std::fs::remove_dir_all(&staging);
    crate::common::logging::emit(
        crate::common::logging::Level::Info,
        "skills",
        "skills.load",
        "Skill installed",
        serde_json::json!({"name": name, "source": "store", "bytes": 0, "overwrite": overwrite}),
        serde_json::Value::Null,
        "desktop",
    )
    .ok();
    api_debug_log(|| {
        format!(
            "Skills: 安装成功 name={} dir={} overwrite={}",
            name,
            final_dir.display(),
            overwrite
        )
    });

    if delete_zip {
        let _ = std::fs::remove_file(zip_path);
    }

    Ok(InstallResult {
        ok: true,
        dir: final_dir.to_string_lossy().to_string(),
        name: Some(name),
    })
}

#[tauri::command]
pub async fn fetch_skill_store() -> Result<Vec<SkillStoreItem>, AppError> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let response = client
        .get(STORE_URL)
        .send()
        .await
        .map_err(|e| format!("加载技能商店失败: {}", e))?;
    if !response.status().is_success() {
        bail!("加载技能商店失败，服务器返回: {}", response.status());
    }
    let items = response
        .json::<Vec<SkillStoreItem>>()
        .await
        .map_err(|e| AppError::msg(format!("解析技能商店数据失败: {}", e)))?;
    api_debug_log(|| format!("Skills: fetch_skill_store OK count={}", items.len()));
    Ok(items)
}

#[tauri::command]
pub async fn install_skill(
    app: tauri::AppHandle,
    skill_url: String,
    skill_name: String,
    target: String,
    overwrite: Option<bool>,
) -> Result<InstallResult, AppError> {
    let tmp_dir = std::env::temp_dir().join(format!("adm_skill_dl_{}", std::process::id()));
    std::fs::create_dir_all(&tmp_dir)
        .map_err(|e| AppError::msg(format!("创建临时目录失败: {}", e)))?;
    let zip_path = tmp_dir.join("skill.zip");
    let part_path = tmp_dir.join("skill.zip.part");

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(DOWNLOAD_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {}", e))?;

    let dl_result =
        download_with_resume(&client, &skill_url, &zip_path, &part_path, |_, _, _| {}).await;
    let result = match dl_result {
        Ok(()) => {
            let size = std::fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
            api_debug_log(|| {
                format!(
                    "Skills: install_skill 下载完成 url={} bytes={}",
                    skill_url, size
                )
            });

            install_zip_common(
                &app,
                &zip_path,
                &target,
                overwrite.unwrap_or(false),
                true,
                Some(&skill_name),
            )
            .await
        }
        Err(e) => {
            api_debug_log(|| {
                format!(
                    "Skills ! install_skill 下载失败 url={} err={}",
                    skill_url, e
                )
            });
            let _ = std::fs::remove_file(&zip_path);
            let _ = std::fs::remove_file(&part_path);
            Err(e)
        }
    };
    let _ = std::fs::remove_dir_all(&tmp_dir);
    result
}

#[tauri::command]
pub async fn install_skill_from_zip(
    app: tauri::AppHandle,
    zip_path: String,
    target: Option<String>,
    overwrite: Option<bool>,
) -> Result<InstallResult, AppError> {
    let src = PathBuf::from(&zip_path);
    if !src.exists() {
        bail!("技能包文件不存在: {}", zip_path);
    }

    let size = std::fs::metadata(&src).map(|m| m.len()).unwrap_or(0);
    if size > 50 * 1024 * 1024 {
        api_debug_log(|| {
            format!(
                "Skills ! install_skill_from_zip 过大 zip={} bytes={}",
                zip_path, size
            )
        });
        return Err(skill_err("invalid", "技能包过大（最大 50MB）"));
    }

    let pack = validate_skill_zip(&src).map_err(|e| skill_err("invalid", e))?;
    let Some(target) = target else {
        api_debug_log(|| {
            format!(
                "Skills: install_skill_from_zip 校验通过(仅校验) zip={} name={}",
                zip_path, pack.name
            )
        });
        return Ok(InstallResult {
            ok: true,
            dir: String::new(),
            name: Some(pack.name),
        });
    };
    api_debug_log(|| {
        format!(
            "Skills: install_skill_from_zip 校验通过 zip={} name={} target={}",
            zip_path, pack.name, target
        )
    });

    let tmp_dir = std::env::temp_dir().join(format!("adm_skill_upload_{}", std::process::id()));
    std::fs::create_dir_all(&tmp_dir)
        .map_err(|e| AppError::msg(format!("创建临时目录失败: {}", e)))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let tmp_zip = tmp_dir.join(format!("pack_{}.zip", stamp));
    std::fs::copy(&src, &tmp_zip).map_err(|e| AppError::msg(format!("复制技能包失败: {}", e)))?;

    let result = install_zip_common(
        &app,
        &tmp_zip,
        &target,
        overwrite.unwrap_or(false),
        true,
        None,
    )
    .await;
    let _ = std::fs::remove_dir_all(&tmp_dir);
    result
}

#[tauri::command]
pub async fn open_skill_dir(
    app: tauri::AppHandle,
    skill_name: String,
    target: String,
) -> Result<bool, AppError> {
    if !is_valid_skill_name(&skill_name) {
        bail!("无效的技能名称");
    }
    let dirs = match target.as_str() {
        "global" | "user" => global_skills_dirs(),
        "project" => match project_skills_dir(&app).await {
            Some(dir) => vec![dir],
            None => Vec::new(),
        },
        other => bail!("无效的安装位置: {}", other),
    };
    for dir in dirs {
        let p = dir.join(&skill_name);
        if p.is_dir() {
            use tauri_plugin_opener::OpenerExt;
            app.opener()
                .open_path(p.to_string_lossy().to_string(), None::<&str>)
                .map_err(|e| AppError::msg(format!("打开技能目录失败: {}", e)))?;
            api_debug_log(|| format!("Skills: open_skill_dir 已打开 dir={}", p.display()));
            return Ok(true);
        }
    }
    bail!("未找到技能目录「{}」", skill_name);
}

#[tauri::command]
pub async fn uninstall_skill(
    app: tauri::AppHandle,
    skill_name: String,
    target: String,
) -> Result<bool, AppError> {
    if !is_valid_skill_name(&skill_name) {
        bail!("无效的技能名称");
    }

    let mut removed = false;
    match target.as_str() {
        "global" => {
            for dir in global_skills_dirs() {
                let p = dir.join(&skill_name);
                if p.exists() {
                    std::fs::remove_dir_all(&p)
                        .map_err(|e| AppError::msg(format!("删除技能目录失败: {}", e)))?;
                    api_debug_log(|| format!("Skills: uninstall_skill 已删除 dir={}", p.display()));
                    removed = true;
                }
            }
        }
        "project" => {
            if let Some(dir) = project_skills_dir(&app).await {
                let p = dir.join(&skill_name);
                if p.exists() {
                    std::fs::remove_dir_all(&p)
                        .map_err(|e| AppError::msg(format!("删除技能目录失败: {}", e)))?;
                    api_debug_log(|| format!("Skills: uninstall_skill 已删除 dir={}", p.display()));
                    removed = true;
                }
            }
        }
        other => bail!("无效的安装位置: {}", other),
    }
    if !removed {
        api_debug_log(|| {
            format!(
                "Skills ! uninstall_skill 未找到技能 name={} target={}",
                skill_name, target
            )
        });
        bail!("未找到技能「{}」", skill_name);
    }
    Ok(true)
}

#[tauri::command]
pub async fn list_installed_skills(
    app: tauri::AppHandle,
    target: Option<String>,
) -> Result<Vec<InstalledSkill>, AppError> {
    let mut out: Vec<InstalledSkill> = Vec::new();

    let scan = |dirs: Vec<PathBuf>, source: &str, out: &mut Vec<InstalledSkill>| {
        for dir in dirs {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else {
                    continue;
                };
                if !is_valid_skill_name(&name) {
                    continue;
                }
                let skill_md = path.join("SKILL.md");
                if !skill_md.exists() {
                    continue;
                }

                let (description, user_invocable, content_base64) = match std::fs::read(&skill_md) {
                    Ok(bytes) => {
                        let text = String::from_utf8_lossy(&bytes);
                        let fm = parse_frontmatter(&text);
                        let desc = fm.get("description").cloned().unwrap_or_default();
                        let inv = fm
                            .get("user-invocable")
                            .map(|v| v.trim().eq_ignore_ascii_case("true"))
                            .unwrap_or(true);
                        use base64::Engine as _;
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
                        (desc, inv, b64)
                    }
                    Err(_) => (String::new(), true, String::new()),
                };
                out.push(InstalledSkill {
                    name,
                    path: path.to_string_lossy().to_string(),
                    source: source.to_string(),
                    description,
                    user_invocable,
                    content_base64,
                });
            }
        }
    };

    match target.as_deref() {
        Some("global") => scan(global_skills_dirs(), "user", &mut out),
        Some("project") => {
            if let Some(dir) = project_skills_dir(&app).await {
                scan(vec![dir], "project", &mut out);
            }
        }
        None => {
            scan(global_skills_dirs(), "user", &mut out);
            if let Some(dir) = project_skills_dir(&app).await {
                scan(vec![dir], "project", &mut out);
            }
        }
        Some(other) => bail!("无效的安装位置: {}", other),
    }
    api_debug_log(|| format!("Skills: list_installed_skills OK count={}", out.len()));
    Ok(out)
}
