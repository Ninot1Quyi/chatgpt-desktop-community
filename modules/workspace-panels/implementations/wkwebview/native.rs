use anyhow::{Context, Result, ensure};
use block2::RcBlock;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSDictionary, NSError};
use wry::{WebView, WebViewExtMacOS};

pub fn capture(view: &WebView, tx: async_channel::Sender<Result<Vec<u8>>>) -> Result<()> {
  // WebKit owns the completion handler and its image for the callback's
  // duration. Convert it to owned PNG bytes before leaving the main thread.
  let handler = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
    let result = (|| -> Result<Vec<u8>> {
      ensure!(error.is_null(), "WebKit snapshot failed");
      let image = unsafe { image.as_ref() }.context("WebKit returned no snapshot")?;
      let raw = image.TIFFRepresentation().context("Unable to read the browser snapshot")?;
      let bitmap = NSBitmapImageRep::imageRepWithData(&raw).context("Invalid snapshot")?;
      let bytes = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
      }
      .context("Unable to encode a PNG")?;
      ensure!((1..=32 * 1024 * 1024).contains(&bytes.length()), "Invalid browser capture length");
      Ok(bytes.to_vec())
    })();
    let _ = tx.try_send(result);
  });
  unsafe {
    view.webview().takeSnapshotWithConfiguration_completionHandler(None, &handler);
  }
  Ok(())
}
pub fn stop(view: &WebView) -> Result<()> {
  unsafe {
    view.webview().stopLoading();
  }
  Ok(())
}
