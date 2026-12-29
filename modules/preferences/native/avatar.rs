//! A local profile image is separate from provider accounts and chat attachments.
use anyhow::{Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits, imageops::FilterType};
use serde_json::Value;
use std::{
  fs,
  io::{Cursor, ErrorKind, Read, Write},
  path::Path,
};

const NAME: &str = "profile-avatar.png";
const PREFIX: &str = "data:image/png;base64,";
const SIDE: u32 = 256;
const INPUT_MAX: u64 = 20 * 1024 * 1024;
const PNG_MAX: usize = 384 * 1024;

fn read_limited(path: &Path, limit: u64) -> Result<Vec<u8>> {
  let file = fs::File::open(path)?;
  let meta = file.metadata()?;
  ensure!(meta.is_file() && meta.len() <= limit, "Invalid avatar file");
  let mut data = Vec::new();
  file.take(limit + 1).read_to_end(&mut data)?;
  ensure!(data.len() as u64 <= limit, "Avatar is too large");
  Ok(data)
}

fn uri(bytes: &[u8]) -> String {
  format!("{PREFIX}{}", STANDARD.encode(bytes))
}

pub fn prepare(path: &Path) -> Result<String> {
  let bytes = read_limited(path, INPUT_MAX)?;
  let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
  ensure!(
    matches!(
      reader.format(),
      Some(ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Gif)
    ),
    "Unsupported avatar format"
  );
  let mut limits = Limits::default();
  limits.max_image_width = Some(16384);
  limits.max_image_height = Some(16384);
  limits.max_alloc = Some(256 * 1024 * 1024);
  reader.limits(limits);
  let mut decoder = reader.into_decoder()?;
  let (w, h) = decoder.dimensions();
  ensure!(w > 0 && h > 0 && u64::from(w) * u64::from(h) <= 36_000_000, "Invalid avatar dimensions");
  let orientation = decoder.orientation()?;
  let source = DynamicImage::from_decoder(decoder)?;
  let side = w.min(h);
  let mut square = source.crop_imm((w - side) / 2, (h - side) / 2, side, side);
  drop(source);
  square.apply_orientation(orientation);
  let thumbnail = square.resize_exact(SIDE, SIDE, FilterType::Lanczos3).to_rgba8();
  let mut png = Cursor::new(Vec::new());
  thumbnail.write_to(&mut png, ImageFormat::Png)?;
  ensure!(png.get_ref().len() <= PNG_MAX, "Invalid avatar");
  Ok(uri(png.get_ref()))
}

fn validate(bytes: &[u8]) -> Result<()> {
  ensure!(bytes.len() <= PNG_MAX, "Invalid avatar");
  let mut reader = ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png);
  let mut limits = Limits::default();
  limits.max_image_width = Some(SIDE);
  limits.max_image_height = Some(SIDE);
  limits.max_alloc = Some(4 * 1024 * 1024);
  reader.limits(limits);
  let image = reader.decode()?;
  ensure!(image.width() == SIDE && image.height() == SIDE, "Invalid avatar");
  Ok(())
}

pub fn read(root: &Path) -> Value {
  let path = root.join(NAME);
  if !fs::symlink_metadata(&path).is_ok_and(|stat| stat.is_file()) {
    return Value::Null;
  }
  match read_limited(&path, PNG_MAX as u64) {
    Ok(data) if validate(&data).is_ok() => Value::String(uri(&data)),
    _ => Value::Null,
  }
}

pub fn save(root: &Path, photo: &Value) -> Result<()> {
  let file = root.join(NAME);
  if photo.is_null() {
    return match fs::remove_file(file) {
      Err(err) if err.kind() != ErrorKind::NotFound => Err(err.into()),
      _ => Ok(()),
    };
  }
  let Some(encoded) = photo.as_str().and_then(|value| value.strip_prefix(PREFIX)) else {
    bail!("Invalid avatar");
  };
  ensure!(encoded.len() <= PNG_MAX * 4 / 3, "Invalid avatar");
  let data = STANDARD.decode(encoded)?;
  validate(&data)?;
  let mut tmp = tempfile::NamedTempFile::new_in(root)?;
  tmp.write_all(&data)?;
  tmp.as_file().sync_all()?;
  tmp.persist(file)?;
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;
  use image::{Rgba, RgbaImage};

  #[test]
  fn avatar_center_crop_keeps_alpha_and_survives_failed_replacements() -> Result<()> {
    let folder = tempfile::tempdir()?;
    let root = folder.path();
    let original = root.join("wide.png");
    let center = Rgba([34, 120, 200, 120]);
    let other = Rgba([223, 83, 67, 255]);
    RgbaImage::from_fn(384, 128, |x, _| if (128..256).contains(&x) { center } else { other })
      .save(&original)?;
    let url = Value::String(prepare(&original)?);
    save(root, &url)?;
    let pixels = image::open(root.join(NAME))?.into_rgba8();
    assert_eq!(pixels.dimensions(), (SIDE, SIDE));
    assert!(pixels.pixels().all(|pixel| *pixel == center));
    for invalid in ["https://example.invalid/avatar.png", "/etc/avatar.png", "data:image/png;base64,AAAA"]
    {
      assert!(save(root, &invalid.into()).is_err());
      assert_eq!(read(root), url);
    }
    let not_square = Value::String(uri(&fs::read(&original)?));
    assert!(save(root, &not_square).is_err());
    fs::write(&original, b"not a picture")?;
    assert!(prepare(&original).is_err());
    assert_eq!(read(root), url);
    fs::write(root.join(NAME), b"corrupt")?;
    assert!(read(root).is_null());
    save(root, &Value::Null)?;
    save(root, &Value::Null)?;
    assert_eq!(fs::read(original)?, b"not a picture");
    Ok(())
  }

  #[test]
  fn avatar_rejects_oversize_inputs_and_reads_the_first_frame_of_supported_formats() -> Result<()> {
    let folder = tempfile::tempdir()?;
    let path = folder.path().join("pick");
    fs::File::create(&path)?.set_len(INPUT_MAX + 1)?;
    assert!(prepare(&path).is_err());
    let pixels = image::RgbImage::from_pixel(48, 96, image::Rgb([13, 86, 184]));
    for format in [ImageFormat::Gif, ImageFormat::WebP, ImageFormat::Png, ImageFormat::Jpeg] {
      pixels.save_with_format(&path, format)?;
      let photo = Value::String(prepare(&path)?);
      save(folder.path(), &photo)?;
      assert_eq!(read(folder.path()), photo);
    }
    Ok(())
  }
}
