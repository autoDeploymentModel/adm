use crate::common::error::AppError;
use futures_util::StreamExt;
use std::path::Path;
use tokio::io::AsyncWriteExt;

pub async fn download_with_resume(
    client: &reqwest::Client,
    url: &str,
    final_path: &Path,
    part_path: &Path,
    on_progress: impl Fn(u8, u64, u64),
) -> Result<(), AppError> {
    download_inner(client, url, final_path, part_path, on_progress, || false).await
}

pub async fn download_with_resume_cancellable(
    client: &reqwest::Client,
    url: &str,
    final_path: &Path,
    part_path: &Path,
    on_progress: impl Fn(u8, u64, u64),
    should_abort: impl Fn() -> bool,
) -> Result<(), AppError> {
    download_inner(
        client,
        url,
        final_path,
        part_path,
        on_progress,
        should_abort,
    )
    .await
}

async fn download_inner(
    client: &reqwest::Client,
    url: &str,
    final_path: &Path,
    part_path: &Path,
    on_progress: impl Fn(u8, u64, u64),
    should_abort: impl Fn() -> bool,
) -> Result<(), AppError> {
    if final_path.exists() {
        let _ = std::fs::remove_file(part_path);
        return Ok(());
    }

    let existing_size = if part_path.exists() {
        std::fs::metadata(part_path).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };

    let mut req = client
        .get(url)
        .header("Accept", "*/*")
        .header("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");

    if existing_size > 0 {
        req = req.header("Range", format!("bytes={}-", existing_size));
    }

    let response = req
        .send()
        .await
        .map_err(|e| AppError::msg(format!("下载请求失败: {}", e)))?;

    let status = response.status();
    let is_partial = status == reqwest::StatusCode::PARTIAL_CONTENT;

    if existing_size > 0 && !is_partial {
        let _ = std::fs::remove_file(part_path);
        return Err(AppError::msg(format!(
            "续传失败 (HTTP {}), 请重新下载",
            status.as_u16()
        )));
    }

    if !status.is_success() && !is_partial {
        return Err(AppError::msg(format!(
            "下载失败，HTTP 状态码: {}",
            status.as_u16()
        )));
    }

    let total_size = if existing_size > 0 {
        response
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split('/').nth(1))
            .and_then(|s| s.trim().parse::<u64>().ok())
            .unwrap_or(0)
    } else {
        response.content_length().unwrap_or(0)
    };

    let mut file = if existing_size > 0 {
        tokio::fs::OpenOptions::new()
            .append(true)
            .open(part_path)
            .await
            .map_err(|e| AppError::msg(format!("打开续传文件失败: {}", e)))?
    } else {
        tokio::fs::File::create(part_path)
            .await
            .map_err(|e| AppError::msg(format!("创建文件失败: {}", e)))?
    };

    let mut downloaded: u64 = existing_size;
    let mut stream = response.bytes_stream();

    while let Some(chunk_result) = stream.next().await {
        let chunk = chunk_result.map_err(|e| AppError::msg(format!("下载数据读取失败: {}", e)))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| AppError::msg(format!("写入文件失败: {}", e)))?;
        downloaded += chunk.len() as u64;

        if should_abort() {
            file.flush().await.ok();
            return Err(AppError::msg("已取消下载"));
        }

        let progress = if total_size > 0 {
            ((downloaded as f64 / total_size as f64) * 100.0).min(99.0) as u8
        } else {
            0
        };
        on_progress(progress, downloaded, total_size);
    }

    file.flush()
        .await
        .map_err(|e| AppError::msg(format!("刷新文件失败: {}", e)))?;
    drop(file);

    tokio::fs::rename(part_path, final_path)
        .await
        .map_err(|e| AppError::msg(format!("重命名文件失败: {}", e)))?;

    Ok(())
}
