use super::*;
use anyhow::{Context as _, Result, ensure};
use std::{
  io::{Cursor, Read},
  sync::{Arc, LazyLock},
  time::Duration,
};

const MAX_BYTES: u64 = 2_000_000;
static SLOTS: async_lock::Semaphore = async_lock::Semaphore::new(4);

fn allowed(url: &url::Url) -> bool {
  url.scheme() == "https"
    && url.username().is_empty()
    && url.password().is_none()
    && url.port_or_known_default() == Some(443)
    && url.domain().is_some_and(|host| {
      host.contains('.') && !host.ends_with(".localhost") && !host.ends_with(".local")
    })
}

static HTTP: LazyLock<Option<reqwest::blocking::Client>> = LazyLock::new(|| {
  reqwest::blocking::Client::builder()
    .https_only(true)
    .timeout(Duration::from_secs(8))
    .redirect(reqwest::redirect::Policy::custom(|attempt| {
      if attempt.previous().len() < 4 && allowed(attempt.url()) {
        attempt.follow()
      } else {
        attempt.stop()
      }
    }))
    .build()
    .ok()
});

fn thumbnail(bytes: &[u8]) -> Result<Arc<RenderImage>> {
  let mut reader = ::image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
  let mut limits = ::image::Limits::default();
  limits.max_image_width = Some(4096);
  limits.max_image_height = Some(4096);
  limits.max_alloc = Some(48 * 1024 * 1024);
  reader.limits(limits);
  let pic = reader.decode()?;
  let pic = if pic.width().max(pic.height()) > 128 { pic.thumbnail(128, 128) } else { pic };
  let mut pixels = pic.into_rgba8();
  for pixel in pixels.as_chunks_mut::<4>().0 {
    pixel.swap(0, 2);
  }
  Ok(Arc::new(RenderImage::new(vec![::image::Frame::new(pixels)])))
}

fn download(value: &str) -> Result<Arc<RenderImage>> {
  let url = url::Url::parse(value)?;
  ensure!(allowed(&url), "Invalid image URL");
  let response = HTTP.as_ref().context("Icon client unavailable")?.get(url).send()?;
  ensure!(
    response.status().is_success() && response.content_length().unwrap_or_default() <= MAX_BYTES,
    "Icon unavailable"
  );
  let mut bytes = Vec::new();
  response.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
  ensure!(bytes.len() <= MAX_BYTES as usize, "Icon is too large");
  thumbnail(&bytes)
}

struct Logo;
impl Asset for Logo {
  type Source = String;
  type Output = Result<Arc<RenderImage>, ImageCacheError>;
  fn load(url: String, _: &mut App) -> impl Future<Output = Self::Output> + Send + 'static {
    // Keep GPUI's main-thread App reference outside the Send future.
    async fn fetch(url: String) -> <Logo as Asset>::Output {
      let _permit = SLOTS.acquire().await;
      blocking::unblock(move || download(&url)).await.map_err(Into::into)
    }
    fetch(url)
  }
}

pub(super) fn remote(value: &str) -> Option<ImageSource> {
  if !value.starts_with("https://") {
    return None;
  }
  let url = value.to_string();
  Some(ImageSource::Custom(Arc::new(move |win, cx| win.use_asset::<Logo>(&url, cx))))
}

#[cfg(test)]
mod tests {
  use super::{Result, allowed, thumbnail};
  #[test]
  fn brand_assets_are_small_and_never_use_local_or_credential_urls() -> Result<()> {
    for url in [
      "data:text/plain,text",
      "file:///test.png",
      "http://cdn.example/logo.png",
      "https://localhost/icon",
      "https://127.0.0.1/img",
      "https://a@cdn.example/icon",
    ] {
      assert!(!allowed(&url::Url::parse(url)?));
    }
    assert!(allowed(&url::Url::parse("https://cdn.example/icon")?));
    let logo = thumbnail(include_bytes!(concat!(env!("OUT_DIR"), "/kimi.png")))?;
    assert!(logo.size(0).width.0 <= 128);
    assert!(thumbnail(b"invalid").is_err());
    Ok(())
  }
}
